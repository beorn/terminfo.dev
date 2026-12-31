import { readFile } from "node:fs/promises"
import type { TermProbeSource } from "@terminfo/probe-defs"
import { afterEach, expect, test, vi } from "vitest"
import { gradeAppSemanticState } from "../../probe-defs/src/app-semantic-state.ts"
import { command } from "./capture-core.ts"
import { readHerdrLinks } from "./herdr-links.ts"

// @failure A click that opened nothing, or something else, passes for an answer about OSC 8.
// @level l1
// @consumer Herdr's Linux OSC 8 reader.
vi.mock("./capture-core.ts", () => ({ command: vi.fn() }))
vi.mock("node:fs/promises", () => ({ readFile: vi.fn() }))
vi.mock("node:timers/promises", () => ({ setTimeout: async () => {} }))
afterEach(() => vi.resetAllMocks())

/** A small Herdr: it keeps one line, and Ctrl-click opens the address under the pointer. */
async function measure(fault = "", at = { col: 40, row: 12 }) {
  let line: { char: string; link: string }[] = []
  let col = 1
  let link = ""
  let ctrl = false
  let clicks = 0
  let record = ""
  const calls: string[][] = []
  vi.mocked(readFile).mockImplementation(async () => record)
  const write = (bytes: string) => {
    for (const [, params, final, code, uri, char] of bytes.matchAll(
      /\x1b\[([?\d;]*)([A-Za-z])|\x1b\](\d+);;([^\x07]*)\x07|([^\x1b])/g,
    )) {
      if (final === "K") line = []
      else if (final === "H") col = Number(params?.split(";")[1] ?? 1)
      else if (code) {
        if (code === "8" ? fault !== "absent" : fault === "any code") link = uri ?? ""
      } else if (char) line[col++] = { char, link }
    }
  }
  vi.mocked(command).mockImplementation(async (_, args) => {
    calls.push(args)
    if (args[0] === "getwindowfocus") return Buffer.from(fault === "focus" && calls.length > 1 ? "713" : "712")
    if (args[0] === "keydown") {
      // The real xdotool drops the held Ctrl from a click with "--window 0".
      expect(args).toEqual(["keydown", "ctrl", "click", "1"])
      ctrl = true
      clicks++
      const text = Array.from({ length: 100 }, (_, index) => line[index]?.char ?? " ").join("")
      const visible = [...text.matchAll(/https:\/\/\S+/g)].find(
        (match) => match.index <= at.col && at.col < match.index + match[0].length,
      )?.[0]
      const uri = line[at.col]?.link || visible
      if (uri && fault !== "no opener" && !(fault === "stops" && clicks > 4)) record += uri + "\n"
    }
    if (args[0] === "keyup") ctrl = false
    return Buffer.alloc(0)
  })
  const source = {
    input: { injectClick: vi.fn() },
    readInjected: async (_: RegExp, _ms: number, inject: () => Promise<void>) => {
      await inject()
      const cell = `\x1b[<0;${at.col};${at.row}`
      return { reason: "reply", raw: fault === "no report" ? "" : `${cell}M${cell}m` }
    },
    queryCursorPosition: async () => ({ row: at.row, col }),
  } as unknown as TermProbeSource
  const reading = await readHerdrLinks("extensions.osc8", "0123456789abcdef", "/links", source, write, async () => {})
  const graded = gradeAppSemanticState(reading)
  return { result: graded.observation?.outcome ?? graded.tests?.[0]?.status, clicks, ctrl, calls }
}

test.each([
  { col: 40, row: 12 },
  { col: 2, row: 3 },
])("Yes when only the word inside OSC 8 opens its address (cell $col,$row)", async (at) => {
  expect(await measure("", at)).toMatchObject({ result: "supported", clicks: 6, ctrl: false })
})

test("No when a visible address opens and the linked word does not", async () => {
  expect((await measure("absent")).result).toBe("unsupported")
})

test.each(["no opener", "any code", "stops", "no report"])("stays open: %s", async (fault) => {
  expect((await measure(fault)).result).toBe("probe-invalid")
})

test("never clicks into a window that isn't the run's own", async () => {
  await expect(measure("focus")).rejects.toThrow("lost the focus")
  expect(vi.mocked(command).mock.calls.some(([, args]) => args[0] === "keydown")).toBe(false)
})
