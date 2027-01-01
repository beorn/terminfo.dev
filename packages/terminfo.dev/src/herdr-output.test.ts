import { appendFileSync, chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test, expect } from "vitest"
import { gradeAppSemanticState } from "../../probe-defs/src/app-semantic-state.ts"
import { readHerdrOutput } from "./herdr-output.ts"
import { readOwnedPaneMarks } from "./linux-clipboard.ts"
import { paneAnswersMark } from "./owned-terminal.ts"

// @failure The pane's text is parsed as JSON, so all four Herdr mark rows end in a parser error (#34529, trial 31).
// @level l2
// @consumer OSC 7, 133 C, 633 C and 633 P in a Herdr pane, through the program's own command line.
test("the visible text of a Herdr pane is read as Herdr 0.9.5 prints it: bare text, and exit 1 for an unknown pane", async () => {
  const dir = mkdtempSync(join(tmpdir(), "herdr-read-"))
  try {
    const [herdr, screen] = [join(dir, "herdr"), join(dir, "screen.txt")]
    writeFileSync(screen, "")
    writeFileSync(
      herdr,
      `#!/bin/sh
case "$*" in
  "--session one pane list") echo '{"result":{"panes":[{"pane_id":"p1","terminal_title":"","cwd":"/nix"}]}}' ;;
  "--session one pane read p1 --source visible --format text") cat "${screen}" ;;
  *) echo '{"error":{"code":"pane_not_found"}}' >&2; exit 1 ;;
esac
`,
    )
    chmodSync(herdr, 0o755)
    const read = readOwnedPaneMarks(
      { mux: "herdr", session: "one", launchRunId: "private", executable: { path: herdr, version: "0.9.5" } } as never,
      { assertOwned: async () => {} } as never,
      "extensions.osc133-c",
      (bytes) => appendFileSync(screen, bytes.replaceAll(/\x1b\][^\x07]*\x07|\r/g, "")),
      async () => {},
      {
        readSystemSize: async () => ({ rows: 24, cols: 80 }),
        input: {
          resizeWindow: async () => {
            throw new Error("the earlier line and the prompt were read")
          },
        },
      } as never,
    )
    await expect(read).rejects.toThrow("the earlier line and the prompt were read")
  } finally {
    rmSync(dir, { recursive: true })
  }
})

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
    version: "0.9.5",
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

test.each([
  ["sham", "The made-up mark affected the resize"],
  ["133;C", "OSC 133 C, the control, did not work on resize"],
])("%s breaking the comparison leaves it open and restores the pane", async (ignore, reason) => {
  const p = pane(ignore)
  const result = await readHerdrOutput({ ...p, featureId: "extensions.osc633-c" })
  expect(result).toMatchObject({ status: "unavailable", reason })
  expect(gradeAppSemanticState(result).observation).toBeUndefined()
  expect(p.sizes.at(-1)).toBe(1200)
})

test("only the reviewed build can give a No for two cleared 633 targets beside working 133 controls", async () => {
  for (const version of ["0.9.5", "unknown"]) {
    const p = pane("633;C")
    const result = await readHerdrOutput({ ...p, version, featureId: "extensions.osc633-c" })
    expect(gradeAppSemanticState(result).observation?.outcome).toBe(version === "0.9.5" ? "unsupported" : undefined)
    if (version === "0.9.5") expect(p.sizes).toHaveLength(16)
  }
})

test("one preserved and one cleared 633 target stay open", async () => {
  const p = pane("633;C")
  const result = await readHerdrOutput({
    ...p,
    featureId: "extensions.osc633-c",
    write(bytes) {
      p.write(bytes.includes("long-prompt") ? bytes.replace("633;C", "133;C") : bytes)
    },
  })
  expect(p.sizes).toHaveLength(16)
  expect(gradeAppSemanticState(result).observation).toBeUndefined()
})

test("unsettled text during either target read is not a cleared line", async () => {
  const p = pane("633;C")
  let changed = false
  const result = await readHerdrOutput({
    ...p,
    featureId: "extensions.osc633-c",
    async visible() {
      const text = await p.visible()
      if (p.sizes.length % 8 !== 7) return text
      changed = !changed
      return changed ? text + "still changing" : text
    },
  })
  expect(result.status).toBe("unavailable")
  expect(p.sizes.at(-1)).toBe(1200)
})

test("a cleared 133 C target cannot get a No from a second copy of itself", async () => {
  const p = pane()
  const result = await readHerdrOutput({
    ...p,
    featureId: "extensions.osc133-c",
    write(bytes) {
      p.write(p.sizes.length % 8 === 6 ? bytes.replace("133;B\x07\x1b]133;C", "133;B\x07\x1b]7999;C") : bytes)
    },
  })
  expect(result.status).toBe("unavailable")
  expect(p.sizes.at(-1)).toBe(1200)
})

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

// @failure Mark A or P gets a Yes although Herdr clears from another line, or a 633 mark gets a No without a 133 mark
//   that worked beside it (#34529).
// @level l1
// @consumer The owned pane's OSC 133 A, P and D and OSC 633 A and D checks, on a pane that clears as Herdr 0.9.5 does.
function promptPane(handles: (body: string) => boolean, from = (row: number) => row) {
  const grid: { text: string; prompt?: boolean }[] = [{ text: "" }]
  let [row, output, redraw, narrow] = [0, true, true, false]
  const line = () => (grid[row] ??= { text: "" })
  const sizes: number[] = []
  return {
    sizes,
    runId: "private",
    version: "0.9.5",
    write(bytes: string) {
      for (const [raw, body, csi] of bytes.matchAll(
        /\x1b\]([^\x07]*)\x07|\x1b\[([0-9;]*[HJ])|\x1bc|\r\n|[^\x1b\r\n]+/g,
      )) {
        if (raw === "\x1bc") {
          grid.splice(0, grid.length, { text: "" })
          row = 0
          output = redraw = true
        } else if (raw === "\r\n") (line(), row++, line())
        else if (csi === "H") row = 0
        else if (csi === "3;1H") ((row = 2), line())
        else if (csi === "2J" || csi === "J") (grid.splice(csi === "J" ? row : 0, grid.length), line())
        else if (body === undefined) line().text += raw
        else if (/^[16]33;/.test(body) && handles(body)) {
          if (body.includes("redraw=")) redraw = body.endsWith("1")
          if (/;B/.test(body)) output = false
          if (/;[AP]/.test(body)) ((output = false), (line().prompt = true))
          if (/;[CD]/.test(body)) output = true
        }
      }
    },
    visible: async () => Array.from(grid, (entry) => entry?.text ?? "").join("\n"),
    size: async () => (narrow ? { cols: 44, rows: 17 } : { cols: 100, rows: 30 }),
    async resize(width: number) {
      sizes.push(width)
      narrow = width === 600
      if (narrow && !output && redraw) {
        const start = grid.slice(0, row + 1).findLastIndex((entry) => entry?.prompt)
        if (start >= 0) for (const entry of grid.slice(from(start))) entry.text = ""
      }
      return { width: 1200, height: 900 }
    },
  }
}
const outcome = async (id: string, pane: ReturnType<typeof promptPane>) => {
  const result = await readHerdrOutput({ ...pane, featureId: `extensions.${id}` })
  expect(pane.sizes.at(-1)).toBe(1200)
  return gradeAppSemanticState(result).observation?.outcome
}
const only133 = (body: string) => body.startsWith("133;")
const NO_EFFECT = "The target did not have the expected effect on resize"

test.each([
  ["osc133-a", "supported"],
  ["osc133-p", "supported"],
  ["osc133-b", "supported"],
  ["osc633-b", "unsupported"],
  ["semantic-prompts", "supported"],
  ["osc-633-vscode", "unsupported"],
  ["osc133-d", "supported"],
  ["osc633-a", "unsupported"],
  ["osc633-d", "unsupported"],
])("a Herdr that handles 133 and not 633 reads %s as %s", async (id, expected) => {
  expect(await outcome(id, promptPane(only133))).toBe(expected)
})

test.each([
  ["osc133-a", "the prompt starts one line further down", promptPane(only133, (row) => row + 1), NO_EFFECT],
  [
    "osc133-a",
    "P, its control, does nothing",
    promptPane((body) => only133(body) && !body.startsWith("133;P")),
    "OSC 133 P, the control, did not work on resize",
  ],
  [
    "semantic-prompts",
    "one of its four marks does nothing",
    promptPane((body) => only133(body) && body !== "133;D"),
    NO_EFFECT,
  ],
  [
    "osc-633-vscode",
    "one of its marks works",
    promptPane((body) => only133(body) || body === "633;C"),
    "The cycle stays open: mark C showed its effect",
  ],
  [
    "osc633-a",
    "133 A does nothing either",
    promptPane((body) => body.includes("redraw") || body === "133;C"),
    "OSC 133 A, the control, did not work on resize",
  ],
  [
    "osc133-d",
    "nothing is cleared at a resize",
    promptPane(() => false),
    "Without the mark the resize did not leave the pane as expected",
  ],
  [
    "osc133-d",
    "D does nothing, which says nothing about its exit code",
    promptPane((body) => only133(body) && body !== "133;D"),
    NO_EFFECT,
  ],
  [
    "osc633-d",
    "133 D does nothing either",
    promptPane((body) => only133(body) && body !== "133;D"),
    "OSC 133 D, the control, did not work on resize",
  ],
])("%s stays open when %s", async (id, _why, pane, reason) => {
  const result = await readHerdrOutput({ ...pane, featureId: `extensions.${id}` })
  expect(result).toMatchObject({ status: "unavailable", reason })
  expect(pane.sizes.at(-1)).toBe(1200)
})

test("mark P is measured at both positions before the run sends its first A", async () => {
  const pane = promptPane(only133)
  const writes: string[] = []
  const write = (bytes: string) => (writes.push(bytes), pane.write(bytes))
  await readHerdrOutput({ ...pane, write, featureId: "extensions.osc133-p" })
  const steps = writes.join("").split("\x1bc")[1]!
  expect(steps.slice(0, steps.indexOf("133;A")).match(/133;P/g)).toHaveLength(2)
})

test("the text of a command has no reading in Herdr", async () => {
  expect(await readHerdrOutput({ ...promptPane(only133), featureId: "extensions.osc633-e" })).toMatchObject({
    status: "unavailable",
    reason: "A resize does not show what this mark does in Herdr",
  })
})

test("a line that lost only its prompt is neither kept nor cleared, so the row stays open", async () => {
  const pane = promptPane((body) => only133(body) || body === "633;D")
  const visible = async () => {
    const text = await pane.visible()
    // The step with OSC 633 D at both places, narrow and wide again. Read as cleared, it would be a No.
    const prompt = { 7: "$ ", 8: "$ ", 15: "long-prompt$ ", 16: "long-prompt$ " }[pane.sizes.length]
    return prompt ? text.replaceAll("\n" + prompt + "out-", "\nout-") : text
  }
  const result = await readHerdrOutput({ ...pane, visible, featureId: "extensions.osc633-d" })
  expect(result.status).toBe("unavailable")
  expect(pane.sizes).toHaveLength(8)
})

// @failure The reader knew these rows, but its caller let only 133 C and 633 C through: the others stayed open in every run.
test("every mark row Herdr can decide reaches its reader", () => {
  const letters = { "133": ["a", "b", "c", "d", "p"], "633": ["a", "b", "c", "d"] }
  const rows = Object.entries(letters).flatMap(([code, marks]) => marks.map((mark) => `osc${code}-${mark}`))
  for (const row of [...rows, "semantic-prompts", "osc-633-vscode", "osc633-p", "osc7-cwd"]) {
    expect(paneAnswersMark("herdr", "extensions." + row), row).toBe(true)
  }
  expect(paneAnswersMark("herdr", "extensions.osc633-e")).toBe(false)
  expect(paneAnswersMark("tmux", "extensions.osc133-c")).toBe(false)
  expect(paneAnswersMark("zellij", "extensions.osc133-c")).toBe(true)
})
