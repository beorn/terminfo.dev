import { readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { foldMarks } from "../docs/.vitepress/theme/shell-marks.ts"

describe("the shell marks inside their line (#48209 A)", () => {
  const all = [
    "extensions.semantic-prompts",
    "extensions.osc133-a",
    "extensions.osc133-b",
    "extensions.osc133-c",
    "extensions.osc133-d",
    "extensions.osc133-p",
    "extensions.osc-633-vscode",
    "extensions.osc633-a",
    "extensions.osc633-b",
    "extensions.osc633-c",
    "extensions.osc633-d",
    "extensions.osc633-e",
    "extensions.osc633-p",
  ].map((id) => ({ id, name: id }))

  it("carries OSC 133's A to D and OSC 633's A to E inside their lines, in order, each with its status", () => {
    const said: Record<string, string> = { "extensions.semantic-prompts": "supported", "extensions.osc-633-vscode": "supported" }
    for (const id of all) said[id.id] ??= "supported"
    const { inside, alone } = foldMarks(all, (one) => said[one.id])
    expect(inside.get("extensions.semantic-prompts")?.map((one) => one.mark.id)).toEqual([
      "extensions.osc133-a",
      "extensions.osc133-b",
      "extensions.osc133-c",
      "extensions.osc133-d",
    ])
    expect(inside.get("extensions.osc-633-vscode")?.map((one) => one.mark.id)).toEqual([
      "extensions.osc633-a",
      "extensions.osc633-b",
      "extensions.osc633-c",
      "extensions.osc633-d",
      "extensions.osc633-e",
    ])
    expect([...alone], "P stays a line of its own, and no mark is hidden").toEqual([])
  })

  it("keeps a mark that says the opposite of its line, and only that one", () => {
    const said: Record<string, string> = { "extensions.semantic-prompts": "supported", "extensions.osc133-b": "unsupported" }
    for (const id of all) said[id.id] ??= "supported"
    const { inside, alone } = foldMarks(all, (one) => said[one.id])
    expect([...alone]).toEqual(["extensions.osc133-b"])
    expect(inside.get("extensions.semantic-prompts")?.map((one) => one.mark.id)).not.toContain("extensions.osc133-b")
  })

  it("stands a mark with no result inside as such, and never hides one behind a line with no result", () => {
    const noResult = foldMarks(all, () => undefined)
    expect([...noResult.alone].sort()).toEqual([
      "extensions.osc133-a",
      "extensions.osc133-b",
      "extensions.osc133-c",
      "extensions.osc133-d",
      "extensions.osc633-a",
      "extensions.osc633-b",
      "extensions.osc633-c",
      "extensions.osc633-d",
      "extensions.osc633-e",
    ])
    const mostly = foldMarks(all, (one) => (one.id === "extensions.osc133-c" ? undefined : "supported"))
    expect(
      mostly.inside.get("extensions.semantic-prompts")?.find((one) => one.mark.id === "extensions.osc133-c")?.status,
    ).toBeUndefined()
  })

  it("gives the row a real basis at every width, so its name wraps on its own line instead of breaking inside a word", () => {
    const css = readFileSync(join(import.meta.dirname, "..", "docs/.vitepress/theme/bar-rows.css"), "utf8")
    expect(
      css,
      "with the marks still beside it, the name comes out 1px wide at 390 and breaks inside a word",
    ).toContain(".backend-page .result-with-after > .result-marks {\n  flex: 0 0 auto;")
    // #45920 (@cpo/term 2026-12-25): not only on a phone — the marks sit under the name at every width, beside the
    // pill never, so the rule must not be inside a max-width query.
    expect(css).not.toContain("@media (max-width: 600px) {\n  .backend-page .result-with-after > .result-marks")
  })
})
