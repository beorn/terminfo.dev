/**
 * @failure OSC 5522 recognition is graded without ever writing a text through OSC 5522 or reading it back
 *   through OSC 52 and OSC 5522 (#48560 slice c), or a foreign clipboard value is printed in the reason.
 * @level l1
 * @consumer extensions.osc5522-clipboard term callback, over a fake terminal that speaks OSC 5522 and OSC 52.
 * @testonly none
 */
import { expect, test } from "vitest"
import { ALL_PROBES } from "./index.ts"
import { decodeOsc5522Base64, encodeOsc5522Base64, scanOsc5522 } from "./osc5522.ts"
import type { LibProbeSource, TermProbeSource, TerminalQueryOutcome } from "./types.ts"

const probe = ALL_PROBES.find((entry) => entry.id === "extensions.osc5522-clipboard")
if (!probe?.term) throw new Error("missing extensions.osc5522-clipboard term arm")

const UUID_A = "11111111-1111-4111-8111-111111111111"
const UUID_B = "22222222-2222-4222-8222-222222222222"
const PICTURE = `sha256:${"c".repeat(64)}`

interface FakeOptions {
  readonly ps?: "0" | "1" | "2" | "4"
  readonly readProfile?: { readonly profile: string; readonly setting: string }
  readonly launchProfile?: "default" | "allow" | "deny-read"
  /** What the app's own documentation says a read does as shipped. */
  readonly readDefault?: "ask" | "deny"
  /** The read waits on a question nobody answers. */
  readonly readUnanswered?: boolean
  readonly lateReply?: boolean
  /** Takes every OSC 5522 command without a word. */
  readonly deaf?: true
  readonly writeError?: string
  readonly readError?: string
  readonly osc52Silent?: boolean
  readonly osc52Override?: string
  readonly uuids?: readonly string[]
  readonly withFixture?: boolean
  readonly onOsc52?: (clipboard: string, count: number) => string
  readonly onOsc5522Read?: (clipboard: string, count: number) => string
}

function outcome(raw: string, pattern: RegExp): TerminalQueryOutcome {
  const match = pattern.exec(raw)
  return { raw, rawBase64: atob(btoa(raw)) && btoa(raw), match, reason: match ? "reply" : "timeout" }
}

function harness(options: FakeOptions = {}) {
  let clipboard = ""
  const writes: string[] = []
  let pending: string[] = []
  let uuidIndex = 0
  let clock = 0
  let osc52Reads = 0
  let osc5522Reads = 0
  const uuids = options.uuids ?? [UUID_A, UUID_B]
  let staged = ""

  const respond = (sequence: string): string => {
    const scan = scanOsc5522(sequence)
    if (options.deaf || scan.frames.length === 0) return ""
    let out = ""
    for (const frame of scan.frames) {
      const type = frame.metadata.get("type")
      if (type === "write") {
        staged = ""
      } else if (type === "wdata" && frame.metadata.get("mime") !== undefined) {
        const chunk = decodeOsc5522Base64(frame.payload ?? "")
        staged += Buffer.from(chunk ?? new Uint8Array(0)).toString("utf8")
      } else if (type === "wdata") {
        if (options.writeError) {
          out += `\x1b]5522;type=write:status=${options.writeError}\x1b\\`
        } else {
          clipboard = staged
          out += "\x1b]5522;type=write:status=DONE\x1b\\"
        }
      } else if (type === "read" && !options.readUnanswered) {
        const reply = options.readError
          ? `\x1b]5522;type=read:status=${options.readError}\x1b\\`
          : `${"\x1b]5522;type=read:status=OK\x1b\\"}${`\x1b]5522;type=read:status=DATA:mime=${encodeOsc5522Base64("text/plain")};${encodeOsc5522Base64(clipboard)}\x1b\\`}\x1b]5522;type=read:status=DONE\x1b\\`
        out += reply
        osc5522Reads += 1
      }
    }
    return out
  }

  const ctx = {
    rows: 24,
    cols: 80,
    now: () => clock,
    randomUUID: () => uuids[Math.min(uuidIndex++, uuids.length - 1)]!,
    write(sequence: string) {
      writes.push(sequence)
      pending.push(respond(sequence))
    },
    queryCursorPosition: async () => ({ row: 1, col: 1 }),
    capture: async ({ role, label }: { role: string; label: string }) => ({ role, label, ref: PICTURE, capturedAt: 1 }),
    queryWithSentinelOutcome: async (sequence: string, pattern: RegExp) => {
      if (sequence.startsWith("\x1b[?5522$p")) {
        const raw = `\x1b[?5522;${options.ps ?? "2"}$y`
        if (options.lateReply) {
          const late = `\x1b[?1;2c${raw}`
          return {
            raw: late,
            rawBase64: btoa(late),
            match: pattern.exec(late),
            reason: "reply",
            sentinel: { atMs: 1, graceMs: 250 },
          }
        }
        return outcome(raw, pattern)
      }
      if (sequence.startsWith("\x1b]52;c;?")) {
        osc52Reads += 1
        if (options.osc52Silent) {
          const raw = "\x1b[?62;c"
          return { raw, rawBase64: btoa(raw), match: null, reason: "sentinel" }
        }
        const text = options.osc52Override ?? (options.onOsc52 ? options.onOsc52(clipboard, osc52Reads) : clipboard)
        return outcome(`\x1b]52;c;${encodeOsc5522Base64(text)}\x07`, pattern)
      }
      return outcome("", pattern)
    },
    readInjected: async (pattern: RegExp, _timeout: number, inject: () => Promise<void>) => {
      pending = []
      await inject()
      const raw = pending.join("")
      pending = []
      return outcome(raw, pattern)
    },
    ...(options.withFixture === false
      ? {}
      : {
          withClipboardFixture: async (work: (fixture: unknown) => Promise<unknown>) =>
            work({
              readText: async () => clipboard,
              writeText: async (text: string) => {
                clipboard = text
              },
              ...(options.readProfile ? { readProfile: options.readProfile } : {}),
              ...(options.launchProfile ? { launchProfile: options.launchProfile } : {}),
              ...(options.readDefault
                ? { readDefault: { posture: options.readDefault, source: "documentation" } }
                : {}),
              writeDeadlineMs: 50,
              writePollMs: 1,
            }),
        }),
  } as unknown as TermProbeSource

  /** The same clipboard in a library: every question is answered at once. */
  const lib = {
    ...ctx,
    queryWithSentinelOutcome: (sequence: string, pattern: RegExp) => {
      if (sequence === "\x1b[?5522$p") return outcome(`\x1b[?5522;${options.ps ?? "2"}$y`, pattern)
      if (sequence !== "\x1b]52;c;?\x07") return outcome(respond(sequence), pattern)
      return outcome(`\x1b]52;c;${encodeOsc5522Base64(options.osc52Override ?? clipboard)}\x07`, pattern)
    },
  } as unknown as LibProbeSource

  return { ctx, lib, writes, uuids: () => [UUID_A, UUID_B], reads: () => ({ osc52Reads, osc5522Reads }) }
}

const allow = {
  readProfile: { profile: "allow", setting: "kitty -o clipboard_control=write-clipboard read-clipboard" },
}

test("a text written through OSC 5522 is read back equal through OSC 52 and OSC 5522, and so is a second text", async () => {
  const { ctx, writes } = harness({ ...allow })
  const result = await probe.term!(ctx)
  expect(result.pass).toBe(true)
  expect(result.observation).toMatchObject({ outcome: "supported", assertionType: "clipboard" })
  const observed = (result.assertions ?? []).map((assertion) => assertion.observed)
  expect(observed).toEqual([`terminfo-osc52-${UUID_A}`, `terminfo-osc52-${UUID_B}`])
  for (const nonce of observed) expect(writes.some((write) => write.includes(btoa(nonce)))).toBe(true)
})

test("a library is a Yes only when two texts come back through OSC 5522 and OSC 52", () => {
  const read = (options?: FakeOptions) => probe.lib!(harness(options).lib)
  const yes = read()
  expect(yes.observation).toMatchObject({ outcome: "supported", assertionType: "query_reply" })
  expect(yes.assertions?.map((one) => one.observed)).toEqual([
    `terminfo-osc5522-${UUID_A}`,
    `terminfo-osc5522-${UUID_B}`,
  ])
  for (const broken of [
    { osc52Override: "somebody else's text" },
    { readError: "EPERM" },
    { writeError: "EIO" },
    { uuids: [UUID_A] },
    { deaf: true as const },
  ])
    expect(read(broken).observation?.outcome, JSON.stringify(broken)).toBeUndefined()
  expect(read({ osc52Override: "somebody else's text" }).note).not.toContain("somebody else")
  expect(read({ writeError: "ENOSYS" }).observation?.outcome).toBe("unsupported")
})

test("a library that asks a person before a read is a Yes from its own clipboard, and nothing is read", () => {
  const read = (stored: (text: string) => string[]) => {
    const { lib, reads } = harness()
    const asked: string[] = []
    const result = probe.lib!({
      ...lib,
      queryWithSentinelOutcome: (sequence, pattern) => {
        asked.push(sequence)
        return lib.queryWithSentinelOutcome!(sequence, pattern)
      },
      getClipboardState: () => ({
        control: ["write-clipboard"],
        writes: [UUID_A, UUID_B]
          .map((uuid) => `terminfo-osc5522-${uuid}`)
          .filter((text) => asked.some((sequence) => sequence.includes(btoa(text))))
          .flatMap(stored)
          .map((text) => ({ selector: "c", payload: btoa(text), text })),
      }),
    })
    expect(asked.some((sequence) => sequence.includes("]52;") || sequence.includes("type=read"))).toBe(false)
    expect(reads()).toEqual({ osc52Reads: 0, osc5522Reads: 0 })
    return result.observation?.outcome
  }
  expect(read((text) => [text])).toBe("supported")
  expect(read(() => [])).toBeUndefined()
  expect(read(() => ["somebody else's text"])).toBeUndefined()
  expect(read((text) => [text, text])).toBeUndefined()
})

test("without a clipboard fixture the probe still reports recognition only", async () => {
  const { ctx } = harness({ withFixture: false })
  const result = await probe.term!(ctx)
  expect(result.note).toMatch(/^Recognized; effect not tested: /u)
  expect(result.observation).toBeUndefined()
})

test("a default-profile run says a read grant is missing", async () => {
  const { ctx } = harness()
  const result = await probe.term!(ctx)
  expect(result.tests?.[0]).toMatchObject({ status: "probe-todo" })
  expect(result.tests?.[0]?.reason).toContain("default profile")
})

// #34529: as shipped, an app documented to ask first is asked once. The question stays unanswered, its picture is kept.
test("where the documentation says the app asks first, the read is sent and the picture of the question is kept", async () => {
  const { ctx, writes } = harness({ readDefault: "ask", readUnanswered: true })
  const result = await probe.term!(ctx)
  expect(writes.filter((write) => write.includes("type=read"))).toHaveLength(1)
  expect(result.tests?.[0]).toMatchObject({ status: "probe-todo" })
  expect(result.observation).toMatchObject({ outcome: "inconclusive", screenshotRef: PICTURE })
  expect(result.assertions).toBeUndefined()
})

test("an app documented to ask first that answers by itself stays open and is no Yes", async () => {
  const result = await probe.term!(harness({ readDefault: "ask" }).ctx)
  expect(result.pass).toBe(false)
  expect(result.tests?.[0]).toMatchObject({ status: "probe-todo" })
  expect(result.tests?.[0]?.reason).toContain("answered the OSC 5522 read itself")
})

test("an app documented to refuse reading isn't asked", async () => {
  const { ctx, writes } = harness({ readDefault: "deny" })
  const result = await probe.term!(ctx)
  expect(writes.some((write) => write.includes("type=read"))).toBe(false)
  expect(result.tests?.[0]?.reason).toContain("default profile")
})

test("a deny-read run says its own profile refused the read", async () => {
  const { ctx } = harness({
    readProfile: { profile: "deny-read", setting: "kitty -o clipboard_control=write-clipboard" },
  })
  const result = await probe.term!(ctx)
  expect(result.tests?.[0]).toMatchObject({ status: "probe-todo" })
  expect(result.tests?.[0]?.reason).toContain("deny-read")
})

test("an invalid write is probe-invalid, a refused write is no result, and ENOSYS stays unsupported", async () => {
  const invalid = await probe.term!(harness({ ...allow, writeError: "EINVAL" }).ctx)
  expect(invalid.tests?.[0]).toMatchObject({ status: "probe-invalid" })
  expect(invalid.tests?.[0]?.reason).toContain("status=EINVAL")
  const refused = await probe.term!(harness({ ...allow, writeError: "EPERM" }).ctx)
  expect(refused.tests?.[0]).toMatchObject({ status: "probe-todo" })
  expect(refused.tests?.[0]?.reason).toContain("status=EPERM")
  expect(refused.tests?.[0]?.reason).toContain("refused by permission")
  expect(refused.observation).toBeUndefined()
  const unsupported = await probe.term!(harness({ ...allow, writeError: "ENOSYS" }).ctx)
  expect(unsupported.observation).toMatchObject({ outcome: "unsupported", assertionType: "clipboard" })
})

test("an ENOSYS OSC 5522 read is unsupported, a refused read is no result, and a foreign clipboard value is never printed", async () => {
  const unsupported = await probe.term!(harness({ ...allow, readError: "ENOSYS" }).ctx)
  expect(unsupported.observation).toMatchObject({ outcome: "unsupported", assertionType: "clipboard" })
  expect(unsupported.note).toContain("status=ENOSYS")
  const refused = await probe.term!(harness({ ...allow, readError: "EPERM" }).ctx)
  expect(refused.tests?.[0]).toMatchObject({ status: "probe-todo" })
  expect(refused.tests?.[0]?.reason).toContain("status=EPERM")
  expect(refused.tests?.[0]?.reason).toContain("refused by permission")
  expect(refused.observation).toBeUndefined()

  const foreign = "the user's own clipboard text"
  const mismatch = await probe.term!(harness({ ...allow, osc52Override: foreign }).ctx)
  expect(mismatch.tests?.[0]).toMatchObject({ status: "probe-todo" })
  expect(mismatch.tests?.[0]?.reason).toContain("length=")
  expect(mismatch.tests?.[0]?.reason).not.toContain(foreign)
})

test("an OSC 52 silence after the OSC 5522 read returned the text is no result, not a No", async () => {
  const { ctx } = harness({ ...allow, osc52Silent: true })
  const result = await probe.term!(ctx)
  expect(result.tests?.[0]).toMatchObject({ status: "probe-todo" })
  expect(result.tests?.[0]?.reason).toContain("came back through OSC 5522")
  expect(result.tests?.[0]?.reason).toContain("OSC 52 gave no second look")
  expect(result.observation).toBeUndefined()
})

test("the control text must be different from the first", async () => {
  const { ctx } = harness({ ...allow, uuids: [UUID_A, UUID_A] })
  const result = await probe.term!(ctx)
  expect(result.tests?.[0]).toMatchObject({ status: "probe-invalid" })
  expect(result.tests?.[0]?.reason).toContain("control text is not different")
})

test("a reply still carrying the earlier nonce is re-queried before it decides", async () => {
  const { ctx } = harness({
    ...allow,
    onOsc52: (clipboard, count) => (count === 3 ? `terminfo-osc52-${UUID_A}` : clipboard),
  })
  const result = await probe.term!(ctx)
  expect(result.pass).toBe(true)
  expect(result.observation).toMatchObject({ outcome: "supported" })
})

test("a late Ps 2 reply is graded by the recognition rule and never writes through OSC 5522", async () => {
  const { ctx, writes } = harness({ ...allow, lateReply: true })
  const result = await probe.term!(ctx)
  expect(result.note).toMatch(/^Recognized; effect not tested: /u)
  expect(result.observation).toBeUndefined()
  expect(writes.some((write) => write.includes("]5522;"))).toBe(false)
})

// iTerm2 3.6.11 answers "always off" for every mode it has no line for, so that answer alone says nothing (#45888).
test.each([
  ["the text comes back", { ...allow }, "supported", undefined, true],
  ["the write gets no answer", { deaf: true }, "unsupported", undefined, true],
  ["the write is answered, but nothing may read", {}, undefined, "needs a clipboard read grant", true],
  ["no clipboard to try it with", { withFixture: false }, undefined, "always off, and nothing tried it", false],
  ["it says so too late", { ...allow, lateReply: true }, undefined, "always off, and nothing tried it", false],
] as const)("mode 5522 is always off and %s", async (_name, options, expected, note, written) => {
  const { ctx, writes, reads } = harness({ ...options, ps: "4" })
  const result = await probe.term!(ctx)
  expect(result.observation?.outcome).toBe(expected)
  if (note) expect(result.note ?? result.tests?.[0]?.reason).toContain(note)
  expect(writes.some((write) => write.includes("]5522;"))).toBe(written)
  if (expected !== "supported") expect(reads()).toEqual({ osc52Reads: 0, osc5522Reads: 0 })
})

test("an allow launch that applies no read setting says so rather than naming the default profile", async () => {
  const { ctx } = harness({ launchProfile: "allow" })
  const result = await probe.term!(ctx)
  expect(result.tests?.[0]).toMatchObject({ status: "probe-todo" })
  expect(result.tests?.[0]?.reason).toContain("allow profile sets no clipboard read setting")
  expect(result.tests?.[0]?.reason).not.toContain("default profile")
})

test("a default launch with no read setting still names the default profile", async () => {
  const { ctx } = harness({ launchProfile: "default" })
  const result = await probe.term!(ctx)
  expect(result.tests?.[0]).toMatchObject({ status: "probe-todo" })
  expect(result.tests?.[0]?.reason).toContain("default profile")
})
