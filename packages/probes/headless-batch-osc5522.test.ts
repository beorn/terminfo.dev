/**
 * @failure A library that answers no mode question is asked only for mode 5522 and never fed the OSC 5522 command
 *   itself (#48560 slice c, @cto da06f1c1), or a library that answers nothing reads Supported.
 * @level l1
 * @consumer extensions.osc5522-clipboard library arm, through the audited unhandled-report routes.
 * @testonly none
 */
import { expect, test } from "vitest"
import { ALL_PROBES } from "../probe-defs/src/index.ts"
import { inertLibProbeSource } from "../probe-defs/src/testing/group-harness.ts"
import type { LibProbeSource, TerminalQueryOutcome, UnhandledSequence } from "../probe-defs/src/types.ts"

const definition = ALL_PROBES.find((entry) => entry.id === "extensions.osc5522-clipboard")
if (!definition?.lib) throw new Error("missing extensions.osc5522-clipboard library arm")
const lib = definition.lib

const OSC5522_WRITE = "\u001b]5522;type=write;dGVybWluZm8=\u001b\\"
const UNHANDLED_REASON = "library reported this sequence as unhandled"
const OSC5522_RECORD = /\x1b\]5522(?=;|\x07|\x1b)/

function reportingSource(backendName: "vt100" | "vt220", records: readonly RegExp[]) {
  const report: UnhandledSequence[] = []
  const fed: string[] = []
  let bold = false
  const base = inertLibProbeSource()
  const source: LibProbeSource = {
    ...base,
    backendName,
    getUnhandledSequences: () => report.slice(),
    getCell: () => ({ ...base.getCell(0, 0), bold }),
    feed: (text) => {
      fed.push(text)
      if (text.includes("\x1b[0m")) bold = false
      if (text.includes("\x1b[1m")) bold = true
      for (const record of records) if (record.test(text)) report.push({ kind: "osc", code: "5522" })
      if (text.startsWith("\x1b]1234567;")) report.push({ kind: "osc", code: "1234567" })
    },
    feedCapture: (text) => {
      fed.push(text)
      return ""
    },
  }
  return { source, fed }
}

test.each(["vt100", "vt220"] as const)(
  "%s is fed the OSC 5522 command itself, not only the mode question",
  (backendName) => {
    const { source, fed } = reportingSource(backendName, [OSC5522_RECORD])
    const result = lib(source)
    expect(result.observation?.outcome).toBe("unsupported")
    expect(JSON.stringify(result)).toContain(UNHANDLED_REASON)
    expect(fed).toContain(OSC5522_WRITE)
    expect(fed).toContain("\x1b[?5522$p")
  },
)

test.each(["vt100", "vt220"] as const)("%s with no report and no reply never reads Supported", (backendName) => {
  const { source } = reportingSource(backendName, [])
  const result = lib(source)
  expect(result.observation?.outcome).not.toBe("supported")
  expect(result.pass).not.toBe(true)
})

test("a do-nothing library never reads Supported", () => {
  const result = lib(inertLibProbeSource())
  expect(result.observation?.outcome).not.toBe("supported")
  expect(result.pass).not.toBe(true)
})

function decrpmSource(ps: "0" | "2") {
  const fed: string[] = []
  const base = reportingSource("vt100", [])
  const source: LibProbeSource = {
    ...base.source,
    feed: (text) => {
      fed.push(text)
      base.source.feed(text)
    },
    queryWithSentinelOutcome: (sequence, pattern) => {
      const raw = sequence === "\x1b[?5522$p" ? `\x1b[?5522;${ps}$y` : ""
      const match = pattern.exec(raw)
      const outcome: TerminalQueryOutcome = {
        raw,
        rawBase64: btoa(raw),
        match: match ? [...match] : null,
        reason: match ? "reply" : "timeout",
      }
      return outcome
    },
  }
  return { source, fed }
}

test("a library that answers Ps 2 grades recognition only and never runs the clipboard effect", () => {
  const { source, fed } = decrpmSource("2")
  const result = lib(source)
  expect(result.note).toMatch(/^Recognized; effect not tested: /u)
  expect(result.observation?.outcome).toBeUndefined()
  // The shared vt100/vt220 report route still sends its representative OSC 5522 write beside the SGR 1
  // control; the clipboard effect's own frames (nonce, wdata chunks, a read, an OSC 52 read) are absent.
  expect(fed).toEqual(["\x1b[0m\x1b[1mC", "\x1b[0m", OSC5522_WRITE])
})

test("a library that answers Ps 0 is an Unsupported recognition and writes no OSC 5522 text", () => {
  const { source, fed } = decrpmSource("0")
  const result = lib(source)
  expect(result.observation?.outcome).toBe("unsupported")
  expect(result.note).toContain("mode 5522 is not recognized")
  expect(fed.some((text) => text.includes("]5522;type="))).toBe(false)
})
