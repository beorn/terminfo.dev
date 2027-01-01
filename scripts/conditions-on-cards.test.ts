/**
 * @failure A page says less than the run: xterm's clipboard card says "no reply" although the clipboard text came
 *   back, mixed with the answer to the device check; a green card or a comparison leaves out the setting or the
 *   terminal its result depends on (page review of Dec 28, #45888).
 * @level l1
 * @consumer the result cards, the terminal pages' rows and the comparison pages
 * @testonly none
 */
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { runTraceFacts } from "@terminfo/run-parser"
import { publicCommand } from "../docs/data/public-features.ts"
import { resultNote, supportNote } from "../docs/data/row-note.ts"
import { currentTrace } from "../docs/data/run-trace.ts"
import type { CurrentSelectedVersion } from "../docs/data/selected-results.ts"
import { readStoredRunText } from "../packages/admin/corpus-placement.ts"
import { storedRuns } from "../packages/admin/stored-files.ts"

const ROOT = join(import.meta.dirname, "..")
const CONTENT = join(ROOT, "content")
const RUNS = storedRuns(CONTENT)
const XTERM_CLIPBOARD = "62a02801ed7b039880ec4827f5cc57c2"

function clipboardQuery(edit?: (query: Record<string, unknown>) => void) {
  const runPath = RUNS.find(
    (file) => file.startsWith(join(CONTENT, "probes-apps")) && file.endsWith(`-${XTERM_CLIPBOARD}.json`),
  )
  if (!runPath) throw new Error(`no stored run ${XTERM_CLIPBOARD}`)
  const raw = JSON.parse(readStoredRunText(runPath, CONTENT))
  const exchange = JSON.parse(raw.rawReplies["extensions.osc52-read"])
  for (const one of [...exchange.queries, ...(exchange.events ?? [])])
    if (one.sequence?.includes("]52;c;?")) edit?.(one)
  raw.rawReplies["extensions.osc52-read"] = JSON.stringify(exchange)
  const trace = currentTrace({
    ...raw,
    sha256: "0".repeat(64),
    readRaw: () => runTraceFacts(raw),
  } as CurrentSelectedVersion)
  const cell = trace!.document.featureResults["extensions.osc52-read"]!
  const queries = cell.queries ?? cell.events?.filter((event) => event.kind === "query") ?? []
  return { evidence: cell.evidence!.join(" "), query: queries.find((one) => one.sequence?.includes("]52;c;?")) }
}

describe("a reply with the device check's answer in the middle", () => {
  it("is shown as the reply it is", () => {
    const { evidence, query } = clipboardQuery()
    expect(query?.reason).toBe("reply")
    expect(query?.match?.[0]).toMatch(/^\x1b\]52;c;[A-Za-z0-9+/=]+\x07$/)
    expect(evidence).not.toMatch(/no reply/i)
  })

  it("stays without a reply when the rest isn't one whole reply to this question", () => {
    for (const raw of ["\x1b[?64;1;2c", "\x1b]52;c;\x1b[?64;1;2cabc", "\x1b]11;\x1b[?64;1;2crgb:0/0/0\x07"])
      expect(clipboardQuery((query) => (query.raw = raw)).query?.reason, JSON.stringify(raw)).toBe("sentinel")
  })
})

describe("a program that says it knows blinking text but doesn't blink", () => {
  const note = (featureId: string, status: string, reason: string) =>
    resultNote(featureId, undefined, { status, reason } as Parameters<typeof resultNote>[2])
  it("says so beside the No, and only there", () => {
    const seen = `sgr.blink: DECRQSS {"sgr":"0;5"}; the status answer names this command, and a key reached the window`
    expect(note("sgr.blink", "unsupported", seen)).toBe("answers that it knows this command")
    expect(note("sgr.blink", "unsupported", 'DECRQSS {"sgr":"0"}')).toBeUndefined()
    expect(note("sgr.blink", "supported", seen)).toBeUndefined()
    expect(note("modes.synchronized-output", "unsupported", seen)).toBeUndefined()
  })
})

describe("the condition of a Supported result", () => {
  const keyboard = {
    setting: "enable_kitty_keyboard",
    value: "true",
    default: "off" as const,
    features: ["extensions.kitty-keyboard"],
  }
  const note = (kind: string, id: string, featureId: string, status = "supported") =>
    supportNote({ run: { subject: { kind, id } }, featureId, status, result: { status } })

  it("says beside a green result what the run left out, in the run's own words (#34529)", () => {
    const said = (status: string, reason: string) =>
      supportNote({
        run: { subject: { kind: "term", id: "vs-code" } },
        featureId: "extensions.osc133-a",
        status,
        result: { status, reason },
      })
    expect(said("supported", "The column wasn't tested.")).toBe("the column wasn't tested")
    expect(said("supported", "iTerm2 marks whole lines; the column wasn't tested.")).toBe(
      "iTerm2 marks whole lines; the column wasn't tested",
    )
    expect(
      said("supported", "Mode 47 empties the second screen too, so we can't tell which command did it here."),
    ).toBe("mode 47 empties the second screen too, so we can't tell which command did it here")
    expect(said("supported", "cmux shows it when it has a title and a body; with a title alone nothing arrived.")).toBe(
      "cmux shows it when it has a title and a body; with a title alone nothing arrived",
    )
    // A red result, and any other reason, says nothing here.
    expect(said("unsupported", "The column wasn't tested.")).toBeUndefined()
    expect(said("supported", "The mark is stored. The column wasn't tested.")).toBeUndefined()
  })

  it("names the setting the run turned on", () => {
    const run = { subject: { kind: "term", id: "wezterm" }, nonDefaultSetting: keyboard }
    const featureId = "extensions.kitty-keyboard"
    expect(supportNote({ run, featureId, status: "supported", result: { status: "supported" } })).toContain(
      "enable_kitty_keyboard = true",
    )
    expect(supportNote({ run, featureId: "sgr.bold", status: "supported", result: { status: "supported" } })).toBe(
      undefined,
    )
  })

  it("names the setting that puts a title or the progress on the editors' tab", () => {
    for (const id of ["com.microsoft.VSCode", "cursor"]) {
      expect(note("term", id, "extensions.osc9-progress")).toBe(
        "seen in the tab, with ${progress} in the setting terminal.integrated.tabs.title",
      )
      expect(note("term", id, "extensions.osc2-title")).toContain("${sequence}")
    }
    expect(note("term", "iterm2", "extensions.osc9-progress")).toBeUndefined()
  })

  it("says when a multiplexer needs the terminal around it", () => {
    expect(note("mux", "zellij", "extensions.kitty-graphics.display")).toContain("only in a terminal")
    expect(note("mux", "herdr", "extensions.kitty-graphics")).toContain("only in a terminal")
    expect(note("mux", "zellij", "extensions.kitty-keyboard.disambiguate")).toContain("only in a terminal")
    expect(note("mux", "zellij", "input.csi-u")).toContain("only in a terminal")
    expect(note("mux", "herdr", "extensions.kitty-keyboard")).toBeUndefined()
    expect(note("mux", "zellij", "extensions.kitty-graphics.animation", "unsupported")).toBeUndefined()
    expect(note("term", "kitty", "extensions.kitty-graphics")).toBeUndefined()
  })

  it("stands on the card, the terminal page and the comparison from the same function", () => {
    const read = (file: string) => readFileSync(join(ROOT, "docs", file), "utf8")
    expect(read(".vitepress/theme/ResultEvidenceCell.vue")).toContain("supportNote({")
    for (const file of [".vitepress/theme/row-facts.ts", "terminals/[id].md"])
      expect(read(file), file).toContain("resultNote(")
    for (const file of ["compare/[id].md", ".vitepress/theme/AppComparison.vue"]) {
      const cells = read(file).match(/<ResultEvidenceCell[^>]*/g) ?? []
      expect(cells.length, file).toBeGreaterThan(0)
      for (const cell of cells) {
        expect(cell, file).toContain("note-below")
        // A cell with words would say the condition twice: in the label and under it.
        if (cell.includes('display="')) expect(cell, file).toContain("plain-pill")
      }
    }
  })

  it("gives each heading of a comparison an address of its own: Markdown makes one from the words, before they're filled in", () => {
    const page = readFileSync(join(ROOT, "docs/compare/[id].md"), "utf8")
    expect(page.match(/^#+ .*\{\{.*$/gm)).toBeNull()
  })
})

describe("the command at the top of a feature page", () => {
  const catalog = JSON.parse(readFileSync(join(ROOT, "content/features.json"), "utf8")) as Record<
    string,
    { sequence?: string }
  >

  it("can be copied: one backslash after ESC, and the separators the command needs", () => {
    for (const [id, entry] of Object.entries(catalog))
      expect(publicCommand(id, entry?.sequence), id).not.toContain("\\\\")
    expect(publicCommand("extensions.osc776-cell-size", catalog["extensions.osc776-cell-size"]!.sequence)).toContain(
      "776 ; ?",
    )
    expect(publicCommand("sgr.bold", catalog["sgr.bold"]!.sequence)).toBe("ESC [ 1 m")
  })

  it("is the one the feature page prints", () => {
    expect(readFileSync(join(ROOT, "docs/[category]/[id].paths.ts"), "utf8")).toContain(
      "sequence: publicCommand(f.id, meta?.sequence)",
    )
  })
})
