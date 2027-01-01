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

async function measure(mark: string, fault = "", featureId = "extensions.osc133-" + mark) {
  const owner = { runId: "0123456789abcdef", display: ":97", windowId: "712" }
  vi.stubEnv("DISPLAY", fault === "foreign" ? ":98" : owner.display)
  let key = "0123456789" + mark.toUpperCase()
  let selection = "old",
    count = 0,
    read = 0
  vi.mocked(command).mockImplementation(async (_, args) => {
    if (args[0] === "getwindowfocus") return Buffer.from(fault === "focus" ? "713" : "712")
    expect(args).toEqual(["click", "--window", "0", "--clearmodifiers", "--repeat", "3", "--delay", "60", "1"])
    if (count === 10) count = 0
    if (count === 0 && featureId === "extensions.semantic-prompts") {
      mark = "abcd"[read] ?? mark
      key = "0123456789" + mark.toUpperCase()
      if (fault !== "") fault = read === 3 ? "absent" : "later"
    }
    count++
    if (count === 10) read++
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
      const done = count % 10
      const col = done === 0 || done === 9 ? 3 : done < 5 ? 8 : 16
      const row = done === 9 ? 12 : 12 + done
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
    featureId,
    owner,
    source as unknown as TermProbeSource,
    (s) => writes.push(s),
    primary,
    async () => {},
  )
  return { outcome: gradeAppSemanticState(reading).observation?.outcome, reading, writes, count, primary }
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

// @failure D's missing effect reads as a No for its exit code, or D is read after a C that already did its work.
test("D ends the input after A and B alone, and a missing effect is no No", async () => {
  const { outcome, writes } = await measure("d")
  expect(outcome).toBe("supported")
  const samples = writes.filter((text) => text.includes("\x1b]133;A\x07\x1b]133;B\x07"))
  expect(samples).toHaveLength(8)
  // The same row without D, with a made-up mark, with C as the working control, and with D.
  const marks = ["", "\x1b]99991;D\x07", "\x1b]133;C\x07", "\x1b]133;D\x07"]
  samples.forEach((text, at) => {
    const col = at < 4 ? 6 : 14
    const row = "x".repeat(col - 1) + marks[at % 4] + "0123456789D " + col + "\x1b]133;C\x07 end"
    expect(text.endsWith("\x1b]133;A\x07\x1b]133;B\x07" + row), String(at)).toBe(true)
  })
  const absent = await measure("d", "absent")
  expect(absent.outcome).toBeUndefined()
  expect(absent.reading).toMatchObject({ status: "unavailable", reason: expect.stringContaining("exit code") })
  expect((await measure("d", "unknown")).outcome).toBeUndefined()
})
test("the cycle is Supported only when A, B, C and D each showed their effect", async () => {
  const cycle = await measure("a", "", "extensions.semantic-prompts")
  expect(cycle.outcome).toBe("supported")
  for (const mark of "ABCD") expect(cycle.writes.join("")).toContain("\x1b]99991;" + mark + "\x07")
  const withoutD = await measure("a", "later", "extensions.semantic-prompts")
  expect(withoutD.outcome).toBeUndefined()
  expect(withoutD.writes.join("")).toContain("\x1b]99991;D\x07")
})
test("refuses a mark it doesn't know, detects a changed window", async () => {
  expect((await measure("k")).count).toBe(0)
  await expect(measure("c", "focus")).rejects.toThrow("owned display or window")
})
