/**
 * @failure extensions.osc22-pointer says Kitty didn't answer, although it did: the answer to the end marker follows
 *   the shape in the same read (run 9b85b93a, #44173). Or Kitty's library arm takes a wrong or cut-off answer.
 * @level l1
 * @consumer extensions.osc22-pointer
 * @testonly none
 */
import { expect, test } from "vitest"
import { extensionsProbes } from "./extensions.ts"
import { readSentinelReply } from "./helpers.ts"
import type { LibProbeSource, TermProbeSource } from "./types.ts"

const probe = extensionsProbes.find(({ id }) => id === "extensions.osc22-pointer")!

/** Kitty keeps the shape that was set last. `answer` turns it into the bytes that come back. */
function kitty(answer: (shape: string) => string) {
  const terminal = { shape: "0", raw: () => answer(terminal.shape) }
  const write = (bytes: string) => {
    terminal.shape = /^\x1b\]22;(.*)\x07$/u.exec(bytes)![1] || "0"
  }
  return { terminal, write }
}

async function live(answer: (shape: string) => string) {
  const { terminal, write } = kitty(answer)
  const result = await probe.term!({
    write,
    queryOutcome: async () => ({ raw: "\x1b[1;1R", match: ["\x1b[1;1R"], reason: "reply" }),
    // The collector's own rule for one read that ends with the answer to the end marker.
    queryWithSentinelOutcome: async (_: string, pattern: RegExp) => {
      const raw = terminal.raw() + "\x1b[?62;52;c"
      const { kind, match } = readSentinelReply(raw, pattern)
      return { raw, match, reason: kind === "reply" ? "reply" : "sentinel" }
    },
  } as unknown as TermProbeSource)
  return { result, shape: terminal.shape }
}

function library(answer: (shape: string) => string) {
  const { terminal, write } = kitty(answer)
  const result = probe.lib!({
    backendName: "kitty",
    feed: write,
    feedCapture: () => terminal.raw(),
    capabilities: { extensions: new Set() },
  } as unknown as LibProbeSource)
  return { result, shape: terminal.shape }
}

const whole = (shape: string) => `\x1b]22;${shape}\x1b\\`

test("Kitty's answer counts when the answer to the end marker follows it", async () => {
  const { result, shape } = await live(whole)
  expect(result.observation?.outcome).toBe("supported")
  expect(shape).toBe("0")
})

test.each([
  ["cut off", (shape: string) => `\x1b]22;${shape}`],
  ["wrong", (shape: string) => `\x1b]22;${shape};1\x1b\\`],
])("a %s answer is no answer", async (_, answer) => {
  expect((await live(answer)).result.notTested).toBeDefined()
  expect(library(answer).result.notTested).toBeDefined()
})

test("the library must send the answer and nothing else", () => {
  expect(library(whole).result.observation?.outcome).toBe("supported")
  expect(library((shape) => `${whole(shape)}\x1b[?62;52;c`).result.notTested).toBeDefined()
})
