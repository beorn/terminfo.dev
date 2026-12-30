import type { TermProbeSource } from "@terminfo/probe-defs"
import { afterEach, expect, test, vi } from "vitest"
import { gradeAppSemanticState } from "../../probe-defs/src/app-semantic-state.ts"
import { command } from "./capture-core.ts"
import { readGhosttyMarks } from "./ghostty-shell-marks.ts"

// @failure A stale selection, off-cell click or failed phase control masquerades as a shell mark.
// @level l1
// @consumer Ghostty Linux OSC 133 reader.
vi.mock("./capture-core.ts", () => ({ command: vi.fn() }))
vi.mock("node:timers/promises", () => ({ setTimeout: async (ms: number) => expect(ms).toBeGreaterThan(500) }))
afterEach(() => {
  vi.unstubAllEnvs()
  vi.resetAllMocks()
})

async function measure(mark: string, fault = "") {
  const owner = { runId: "0123456789abcdef", display: ":97", windowId: "712" }
  vi.stubEnv("DISPLAY", fault === "foreign" ? ":98" : owner.display)
  const key = "0123456789" + mark.toUpperCase()
  let selection = "old",
    count = 0
  vi.mocked(command).mockImplementation(async (_, args) => {
    if (args[0] === "getwindowfocus") return Buffer.from(fault === "focus" ? "713" : "712")
    expect(args).toEqual(["click", "--window", "0", "--clearmodifiers", "--repeat", "3", "--delay", "60", "1"])
    count++
    if (count === 1 || count === 10) {
      selection = count === 10 && fault === "history" ? "lost" : "prior " + key
    } else {
      const col = count < 6 ? 6 : 14
      const nonce = key + " " + col
      const cut =
        (count % 4 === 0 && !(count === 8 && fault === "control")) ||
        (count % 4 === 1 && fault !== "absent" && !(count === 9 && fault === "mixed")) ||
        (count === 7 && fault === "unknown")
      selection = cut ? nonce + " end" : "x".repeat(col - 1) + nonce
      if (count === 9 && fault === "phase") selection = nonce
      if (count === 5 && fault === "nonce") selection = "another run"
    }
    return Buffer.alloc(0)
  })
  const writes: string[] = []
  const source = {
    captureGeometry: { geometry: { textWidth: 600, textHeight: 400, cellWidth: 10, cellHeight: 20 } },
    capture: async () => ({ cellCrop: { origin: { x: 2, y: 4 } } }),
    readInjected: async (_: RegExp, _ms: number, inject: () => Promise<void>) => {
      await inject()
      const col = count === 0 || count === 9 ? 3 : count < 5 ? 8 : 16
      const row = count === 9 ? 12 : 12 + count
      expect(source.input.injectClick).toHaveBeenLastCalledWith(1, { x: col * 10 - 3, y: row * 20 - 6 })
      const cell = "\x1b[<0;" + (fault === "cell" ? col + 1 : col) + ";" + row
      return { reason: "reply", raw: cell + "M" + cell + "m" }
    },
    input: { injectClick: vi.fn() },
    queryCursorPosition: async () => ({ row: 12, col: 1 }),
  }
  const primary = {
    baseline: "terminfo-owned-primary-" + owner.runId,
    writeText: vi.fn(async (value: string) => {
      if (fault !== "stale") selection = value
    }),
    readText: async () => selection,
  }
  const reading = await readGhosttyMarks(
    "extensions.osc133-" + mark,
    owner,
    source as unknown as TermProbeSource,
    (s) => writes.push(s),
    primary,
    async () => {},
  )
  return { outcome: gradeAppSemanticState(reading).observation?.outcome, writes, count, primary }
}

test.each(["a", "p", "b", "c"])("needs both positions and a matching phase for %s", async (mark) => {
  const { outcome, writes, primary } = await measure(mark)
  expect(outcome).toBe("supported")
  expect(primary.writeText.mock.calls).toEqual(Array(10).fill([""]))
  expect(writes.join("")).toContain("\x1b]133;" + mark.toUpperCase() + "\x07")
  expect(writes.join("")).toContain("\x1b]99991;" + mark.toUpperCase() + "\x07")
  expect(writes.join("")).not.toMatch(/\x1bc|\x1b\[[23]J/)
  expect((await measure(mark, "absent")).outcome).toBe("unsupported")
})
test.each(["unknown", "control", "mixed", "phase", "history", "nonce"])("leaves %s unresolved", async (fault) => {
  expect((await measure("c", fault)).outcome).toBeUndefined()
})
test.each(["foreign", "cell", "stale"])("refuses selection for %s", async (fault) => {
  expect(await measure("b", fault)).toMatchObject({ count: 0, outcome: undefined })
  expect(command).not.toHaveBeenCalled()
})
test("refuses exit, detects a changed window", async () => {
  expect((await measure("d")).count).toBe(0)
  await expect(measure("c", "focus")).rejects.toThrow("owned display or window")
})
