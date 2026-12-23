/**
 * @failure A multiplexer that hands a question on to the terminal around it read Supported for that terminal's
 *   answer: GNU Screen 5.0.3 for OSC 11 and Zellij 0.46.0 for OSC 99 (#44175 row 3). Both replies came after the
 *   multiplexer's own answer to the end marker.
 * @level l1
 * @consumer the app arms of the OSC colour questions, the plain OSC questions and OSC 99, which a multiplexer run uses
 * @testonly none
 */
import { expect, test } from "vitest"
import { extensionsProbes } from "./extensions.ts"
import type { ProbeCallbackResult, TerminalQueryOutcome, TermProbeSource } from "./types.ts"

const MARKER_ANSWER = "\x1b[?1;2c"
const ID = "0b19ea09-b224-4e1e-9f0b-9fa33ba5f848"
const PASSED_ON =
  "The answer came after the multiplexer's own answer to the end marker, so it came from the terminal around it"

type Terminal = {
  /** The test runs in a pane of a multiplexer. */
  insideMultiplexer?: true
  /** The reply comes after the answer to the end marker instead of before it. */
  late?: true
  /** Answers the cursor colour question only once a colour was set, as Alacritty does. */
  cursorColourOnceSet?: true
}

// What each question is answered with: the two stored replies of row 3, and one reply per other kind of question.
const REPLIES: Record<string, string> = {
  "\x1b]11;?\x07": "\x1b]11;rgb:0000/0000/0000\x1b\\",
  "\x1b]12;?\x07": "\x1b]12;rgb:ffff/ffff/ffff\x1b\\",
  "\x1b]5;0;?\x07": "\x1b]5;0;rgb:ffff/ffff/ffff\x1b\\",
  "\x1b]1337;Capabilities\x07": "\x1b]1337;Capabilities=\x1b\\",
  [`\x1b]99;i=${ID}:p=?;\x1b\\`]: `\x1b]99;i=${ID}:p=?;a=focus,report:o=always,unfocused,invisible:u=0,1,2:p=title,body,?,close,icon,alive\x1b\\`,
}

function terminal(kind: Terminal) {
  let cursorColour: string | undefined
  const source = {
    ...(kind.insideMultiplexer && { insideMultiplexer: true }),
    randomUUID: () => ID,
    write: (bytes: string) => {
      const set = /^\x1b\]12;(rgb:[^\x07]+)\x07$/.exec(bytes)
      if (set) cursorColour = set[1]
      if (bytes === "\x1b]112\x07") cursorColour = undefined
    },
    queryWithSentinelOutcome: async (question: string, pattern: RegExp): Promise<TerminalQueryOutcome> => {
      const reply =
        question === "\x1b]12;?\x07" && kind.cursorColourOnceSet
          ? cursorColour && `\x1b]12;${cursorColour}\x1b\\`
          : REPLIES[question]
      const match = reply === undefined ? null : pattern.exec(reply)
      const raw = match && !kind.late ? `${reply}${MARKER_ANSWER}` : `${MARKER_ANSWER}${reply ?? ""}`
      return {
        match: match && [...match],
        reason: match ? "reply" : "sentinel",
        raw,
        rawBase64: Buffer.from(raw).toString("base64"),
        // The collector keeps the marker's timing exactly when its answer came before the reply, or alone.
        ...((kind.late || !match) && { sentinel: { atMs: 0, graceMs: 250 } }),
      }
    },
  }
  return source as unknown as TermProbeSource
}

const run = (id: string, kind: Terminal): Promise<ProbeCallbackResult> =>
  extensionsProbes.find((definition) => definition.id === id)!.term!(terminal(kind))

const QUESTIONS = [
  "extensions.osc11-bg-color",
  "extensions.osc12-cursor-color",
  "extensions.osc5-special-color",
  "extensions.osc99-kitty-notify",
]

test.each(QUESTIONS)("%s: a reply after the multiplexer's own marker answer decides nothing", async (id) => {
  const result = await run(id, { insideMultiplexer: true, late: true })
  expect(result).toMatchObject({ pass: false, notTested: { noObservable: PASSED_ON } })
  expect(result.observation).toBeUndefined()
})

test.each(QUESTIONS)("%s: a reply before the multiplexer's marker answer stays Supported", async (id) => {
  const result = await run(id, { insideMultiplexer: true })
  expect(result.observation).toMatchObject({ outcome: "supported" })
  expect(result.notTested).toBeUndefined()
})

test.each(QUESTIONS)("%s: the same late reply outside a multiplexer reads as before", async (id) => {
  const result = await run(id, { late: true })
  expect(result.observation).toMatchObject({ outcome: "supported" })
  expect(result.notTested).toBeUndefined()
})

test("a cursor colour that only answers once set is passed on in the same way", async () => {
  const once = { cursorColourOnceSet: true } as const
  const inside = await run("extensions.osc12-cursor-color", { ...once, insideMultiplexer: true, late: true })
  expect(inside).toMatchObject({ pass: false, notTested: { noObservable: PASSED_ON } })
  for (const kind of [
    { ...once, insideMultiplexer: true },
    { ...once, late: true },
  ] as const) {
    expect((await run("extensions.osc12-cursor-color", kind)).observation).toMatchObject({ outcome: "supported" })
  }
})

test("an empty capability list from the terminal around a multiplexer is no result either", async () => {
  const id = "extensions.osc1337-capabilities"
  expect(await run(id, { insideMultiplexer: true, late: true })).toMatchObject({
    notTested: { noObservable: PASSED_ON },
  })
  expect((await run(id, { insideMultiplexer: true })).observation).toMatchObject({ outcome: "unsupported" })
  expect((await run(id, { late: true })).observation).toMatchObject({ outcome: "unsupported" })
})

test("the marker's answer with no reply inside a multiplexer reads as before", async () => {
  const result = await run("extensions.osc7770-font-size", { insideMultiplexer: true, late: true })
  expect(result.notTested).toBeUndefined()
  expect(result.observation).toMatchObject({ outcome: "inconclusive", reason: "fenced-silence" })
})
