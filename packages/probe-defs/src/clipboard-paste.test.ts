/**
 * @failure A bracketed paste whose frame is split across PTY chunks is matched on the bare nonce before
 *   ESC[201~ arrives, so the prefix is lost and a working paste is published Unsupported (FIXLIST A1);
 *   or a partial frame is decided as a negative instead of an invalid measurement.
 * @level l1
 * @consumer extensions.clipboard-paste term callback (also modes.bracketed-paste), fed a split-frame
 *   byte stream with the real readInput arm-then-inject semantics.
 * @testonly none
 */
import { expect, test } from "vitest"
import { ALL_PROBES } from "./index.ts"
import type { TermProbeSource } from "./types.ts"

const paste = ALL_PROBES.find((entry) => entry.id === "extensions.clipboard-paste")?.term
if (!paste) throw new Error("extensions.clipboard-paste has no term arm")

const uuid = "00000000-0000-4000-8000-000000000000"
const nonce = `terminfo-paste-${uuid}`

type Delivery = "framed" | "partial-frame" | "unframed"

/**
 * A hand-run App: `readInput` mirrors the PTY reader — the listener is attached, the key is injected,
 * then each arriving chunk is matched against the whole accumulated buffer. Bytes stop at the first
 * match, exactly the race in A1. Mode 2004 drives framing, as the real App does.
 */
function harness(delivery: Delivery) {
  let mode: "set" | "reset" = "reset"
  let clipboard = ""
  let chunks: string[] = []
  const write = (sequence: string) => {
    if (sequence === "\x1b[?2004h") mode = "set"
    if (sequence === "\x1b[?2004l") mode = "reset"
  }
  const injectKey = async (keys: string) => {
    if (keys === "a") {
      chunks.push("a")
      return
    }
    if (keys !== "ctrl-v") throw new Error(`unexpected key ${keys}`)
    if (mode === "reset") {
      chunks.push(clipboard)
      return
    }
    if (delivery === "framed") chunks.push(`\x1b[200~${clipboard}`, `\x1b[201~`)
    else if (delivery === "partial-frame") chunks.push(`\x1b[200~${clipboard}`)
    else chunks.push(clipboard)
  }
  const readInput = async (pattern: RegExp, _timeoutMs = 1000, inject?: () => Promise<void>) => {
    chunks = []
    await inject?.()
    let buffer = ""
    for (const chunk of chunks) {
      buffer += chunk
      const match = buffer.match(pattern)
      if (match) return [...match]
    }
    return null
  }
  const route = {
    selection: "clipboard" as const,
    label: "ctrl-v",
    binding: "test fixture, bound at the tested version",
    press: () => injectKey("ctrl-v"),
  }
  const ctx = {
    kind: "live",
    now: () => Date.now(),
    randomUUID: () => uuid,
    cols: 80,
    rows: 24,
    write,
    input: { injectKey },
    readInput,
    queryMode: async () => mode,
    withClipboardFixture: async (
      work: (fixture: {
        paste: typeof route
        readText: () => Promise<string>
        writeText: (text: string) => Promise<void>
      }) => Promise<unknown>,
    ) =>
      work({
        paste: route,
        readText: async () => clipboard,
        writeText: async (text: string) => {
          clipboard = text
        },
      }),
  } as unknown as TermProbeSource
  return ctx
}

test("A1: a frame split before ESC[201~ is graded from the whole frame, not the bare nonce", async () => {
  const result = await paste(harness("framed"))
  expect(result.observation).toMatchObject({ outcome: "supported" })
  const observed = JSON.parse(result.response ?? "{}") as { reset: string; report: string; resetAgain: string }
  expect(observed.reset).toBe(nonce)
  expect(observed.report).toBe(`\x1b[200~${nonce}\x1b[201~`)
  expect(observed.resetAgain).toBe(nonce)
})

test("A1: a partial frame with no end marker is invalid, never Unsupported", async () => {
  const result = await paste(harness("partial-frame"))
  expect(result.observation).toBeUndefined()
  expect(result.tests).toEqual([
    expect.objectContaining({ id: "criterion", status: "probe-todo", reason: expect.stringContaining("frame") }),
  ])
})

test("A1: an unframed paste with 2004 on stays a measured negative", async () => {
  const result = await paste(harness("unframed"))
  expect(result.observation).toMatchObject({ outcome: "unsupported" })
  const observed = JSON.parse(result.response ?? "{}") as { report: string }
  expect(observed.report).toBe(nonce)
})
