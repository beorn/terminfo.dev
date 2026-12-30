/**
 * @failure A passed card repeats the same sentence under "Expected" and "Actual" instead of saying it once in one box
 *   titled "As expected", or a failed card, or a card whose Expected side carries a note of its own, loses a side it
 *   needs (#45920 item 3, @cpo/term's build sheet).
 * @level l1
 * @consumer ResultEvidenceCell.vue's comparison box on every terminal and library page
 * @testonly none
 */
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { oneBoxAsExpected } from "../docs/.vitepress/theme/card-explain.ts"

describe("a passed card says it once, in one box (#45920 item 3)", () => {
  const rows = (over: Record<string, unknown> = {}) => ({
    verdict: { tone: "ok" as const, text: "Worked" },
    expected: { words: "The cursor is in row 4, column 6" },
    received: { words: "The cursor is in row 4, column 6" },
    ...over,
  })

  it("folds a passed card whose two sides read the same, and keeps the received side's note", () => {
    expect(oneBoxAsExpected(rows())).toBe(true)
    expect(
      oneBoxAsExpected(
        rows({ received: { words: "The cursor is in row 4, column 6", codeNote: "Cursor in row 4, column 6" } }),
      ),
    ).toBe(true)
  })

  it("keeps both sides for a failed card, however alike they read", () => {
    expect(oneBoxAsExpected(rows({ verdict: { tone: "no", text: "Didn't work" } }))).toBe(false)
  })

  it("keeps both sides where the two sentences differ, even by spacing", () => {
    expect(oneBoxAsExpected(rows({ received: { words: "The cursor is in row 5, column 6" } }))).toBe(false)
    expect(oneBoxAsExpected(rows({ received: { words: " The cursor is in row 4, column 6" } }))).toBe(true)
    expect(oneBoxAsExpected(rows({ received: { words: "the cursor is in row 4, column 6" } }))).toBe(false)
  })

  it("keeps both sides where only the Expected side holds a note the fold would lose", () => {
    expect(
      oneBoxAsExpected(rows({ expected: { words: "The cursor is in row 4, column 6", codeNote: "Row 4, column 6" } })),
    ).toBe(false)
  })

  it("draws no box where a side is missing", () => {
    expect(oneBoxAsExpected(rows({ expected: undefined }))).toBe(false)
    expect(oneBoxAsExpected(rows({ received: undefined }))).toBe(false)
    expect(oneBoxAsExpected(rows({ verdict: undefined }))).toBe(false)
  })
})

describe("the card draws the folded box (#45920 item 3)", () => {
  const vue = readFileSync(join(import.meta.dirname, "..", "docs/.vitepress/theme/ResultEvidenceCell.vue"), "utf8")

  it("asks the one helper, marks the box, hides the Expected half and titles the kept one", () => {
    expect(vue).toContain("oneBoxAsExpected({")
    expect(vue).toContain("verdict: cardModel.value.verdict,")
    expect(vue).toContain("expected: cardModel.value.expected,")
    expect(vue).toContain("received: cardModel.value.received,")
    expect(vue).toContain("'rc-cmp--one': oneBox")
    expect(vue).toContain('<div v-if="!oneBox" class="rc-half">')
    expect(vue).toContain('{{ oneBox ? "As expected" : "Actual" }}')
  })

  it("puts a ✕ on the step that failed, and no ✓ on any step of a run", () => {
    // The run doesn't store which step decided a pass, so a ✓ there was a guess (#45888). A list of parts keeps its marks.
    const runSteps = vue.slice(vue.indexOf('<ol v-if="stepLines.length > 0"'))
    expect(runSteps).toContain("v-if=\"step.result === 'fail'\"")
    expect(runSteps).not.toContain('"✓"')
    expect(runSteps).not.toContain("rc-run-mark--${step.result}")
  })

  it("prints a bare answer only for a question that is itself under test", () => {
    // After "Tab" the cursor question shows where the B landed: the box says so, "It answered ESC [ 1;10 R" doesn't.
    expect(vue).toContain('if (!judgedStep.value?.underTest) return ""')
  })

  it("does not draw a second comparison box beside it", () => {
    expect(vue.match(/class="rc-cmp"/g)?.length).toBe(1)
  })
})
