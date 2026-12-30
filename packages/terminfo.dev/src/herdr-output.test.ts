import { appendFileSync, chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test, expect } from "vitest"
import { gradeAppSemanticState } from "../../probe-defs/src/app-semantic-state.ts"
import { readHerdrOutput } from "./herdr-output.ts"
import { readOwnedPaneMarks } from "./linux-clipboard.ts"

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

test.each(["sham", "133;C"])("%s breaking the comparison leaves it open and restores the pane", async (ignore) => {
  const p = pane(ignore)
  const result = await readHerdrOutput({ ...p, featureId: "extensions.osc633-c" })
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
