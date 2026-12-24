/**
 * @failure A terminal that stays silent on the OSC 99 capability question while answering the device attributes
 *   question reads as no result instead of Unsupported, or a capability list on the other side of the second
 *   semicolon is read as no reply at all (#44175 rows 1 and 2).
 * @level l1
 * @consumer the app and library arms of extensions.osc99-kitty-notify
 * @testonly none
 */
import { expect, test } from "vitest"
import { extensionsProbes } from "./extensions.ts"
import type { ProbeCallbackResult, TerminalQueryOutcome, TermProbeSource } from "./types.ts"

const MARKER_ANSWER = "\x1b[?1;2c"
const ID = "0b19ea09-b224-4e1e-9f0b-9fa33ba5f848"

/** One run's answer to the OSC 99 question, and whether the device attributes request was answered at all. */
type Answer = {
  backendName?: string
  /** Bytes the run answers with, or undefined for total silence. */
  reply?: string
  /** The device attributes answer arrived, so the run was listening. */
  marker?: true
}

function terminal(kind: Answer) {
  const source = {
    backendName: kind.backendName ?? "ghostty",
    randomUUID: () => ID,
    write: () => {},
    queryWithSentinelOutcome: async (_question: string, pattern: RegExp): Promise<TerminalQueryOutcome> => {
      const reply = kind.reply
      const match = reply === undefined ? null : pattern.exec(reply)
      const raw = `${match ? reply : (reply ?? "")}${kind.marker ? MARKER_ANSWER : ""}`
      return {
        match: match && [...match],
        reason: match ? "reply" : "sentinel",
        raw,
        rawBase64: Buffer.from(raw).toString("base64"),
        ...(kind.marker && { sentinel: { atMs: 0, graceMs: 250 } }),
      }
    },
  }
  return source as unknown as TermProbeSource
}

const run = (kind: Answer): Promise<ProbeCallbackResult> =>
  extensionsProbes.find((definition) => definition.id === "extensions.osc99-kitty-notify")!.term!(terminal(kind))

// Row 1: Kitty's page says a terminal that answers the device attributes question and not this one does not
// support the protocol, so that silence is Unsupported — except cmux, which keeps its own list.
test("an answered device attributes question with no OSC 99 reply is a fenced silence the row grades Unsupported", async () => {
  // The probe returns the measured silence; the row's rule turns a fenced silence into Unsupported.
  const result = await run({ marker: true })
  expect(result.observation).toMatchObject({ outcome: "inconclusive", reason: "fenced-silence" })
})

test("the same silence from cmux is no result, and says why", async () => {
  const result = await run({ backendName: "cmux", marker: true })
  expect(result.observation).toBeUndefined()
  expect(result.notTested?.noObservable).toContain("its own list")
})

test("bytes that start like a reply and do not match leave the question open", async () => {
  const result = await run({ reply: `\x1b]99;i=${ID}:p=?;a=b\x1b\\`, marker: true })
  expect(result.observation).toMatchObject({ outcome: "inconclusive" })
})

test("a run that answers nothing at all leaves the question open", async () => {
  const result = await run({})
  expect(result.observation).toBeUndefined()
  expect(result.tests?.[0]).toMatchObject({ status: "probe-invalid" })
})

// Row 2: the capability list may sit on either side of the second semicolon; both forms are the same answer.
const KITTY_FORM = `\x1b]99;i=${ID}:p=?;a=focus,report:o=always,unfocused,invisible:u=0,1,2:p=title,body,?,close,icon,alive\x1b\\`
const VSCODE_FORM = `\x1b]99;i=${ID}:p=?:a=report,focus:c=1:o=always,unfocused,invisible:p=title,body,buttons,close,alive,?:u=0,1,2:w=1;\x1b\\`

test.each([
  ["Kitty's", KITTY_FORM],
  ["VS Code's", VSCODE_FORM],
])("%s form, with an advertised title payload, is Supported", async (_name, reply) => {
  const result = await run({ backendName: "kitty", reply })
  expect(result.observation).toMatchObject({ outcome: "supported" })
  expect(result.pass).toBe(true)
})

test.each([
  ["our own question echoed back with no list", `\x1b]99;i=${ID}:p=?;\x1b\\`],
  ["a list that advertises a body but not a title", `\x1b]99;i=${ID}:p=?;p=body\x1b\\`],
  ["a reply to another question's id", `\x1b]99;i=${"e".repeat(36)}:p=?;p=title\x1b\\`],
])("%s decides nothing", async (_name, reply) => {
  const result = await run({ backendName: "kitty", reply, marker: true })
  expect(result.pass).toBe(false)
  expect(result.observation).toMatchObject({ outcome: "inconclusive" })
})
