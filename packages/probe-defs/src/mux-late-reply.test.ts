/**
 * @failure A multiplexer that hands a question on to the terminal around it read Supported for that terminal's
 *   answer: GNU Screen 5.0.3 for OSC 11 and Zellij 0.46.0 for OSC 99 (#44175 row 3). Both replies came after the
 *   multiplexer's own answer to the end marker. A colour reset test would read Supported the same way inside a
 *   multiplexer that hands the question, the set and the reset all on (@dev/36's review of row 3). The Kitty graphics
 *   question, OSC 21, the Sixel size and the colour stack took such a reply as well (@dev/37, 6d84153a point 4).
 * @level l1
 * @consumer the app arms of the OSC colour questions, the plain OSC questions, OSC 99, the colour reset tests, the
 *   graphics question, OSC 21, the Sixel size and the colour stack, which a multiplexer run uses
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
  /** A colour that was set stays after its reset, as inside GNU Screen, which hands the set on and not the reset. */
  dropsReset?: true
  /** Saving and restoring the colours does nothing: the multiplexer hands on the colours and not the stack. */
  dropsStack?: true
}

// What each question is answered with: the two stored replies of row 3, and one reply per other kind of question.
// A colour question is answered with the colour set last, until its reset.
const REPLIES: Record<string, string> = {
  "\x1b]10;?\x07": "\x1b]10;rgb:ffff/ffff/ffff\x1b\\",
  "\x1b]21;foreground=?\x1b\\": "\x1b]21;foreground=rgb:ff/ff/ff\x1b\\",
  "\x1b_Gi=31,s=1,v=1,a=q,t=d,f=24;AAAA\x1b\\": "\x1b_Gi=31;OK\x1b\\",
  "\x1b[?2;1;0S": "\x1b[?2;0;1000;1000S",
  "\x1b]11;?\x07": "\x1b]11;rgb:0000/0000/0000\x1b\\",
  "\x1b]12;?\x07": "\x1b]12;rgb:ffff/ffff/ffff\x1b\\",
  "\x1b]17;?\x07": "\x1b]17;rgb:1111/2222/3333\x1b\\",
  "\x1b]5;0;?\x07": "\x1b]5;0;rgb:ffff/ffff/ffff\x1b\\",
  "\x1b]1337;Capabilities\x07": "\x1b]1337;Capabilities=\x1b\\",
  [`\x1b]99;i=${ID}:p=?;\x1b\\`]: `\x1b]99;i=${ID}:p=?;a=focus,report:o=always,unfocused,invisible:u=0,1,2:p=title,body,?,close,icon,alive\x1b\\`,
}

function terminal(kind: Terminal) {
  // The colour set last, by the number of its OSC: "11" for the background, whose reset is OSC 111.
  const set = new Map<string, string>()
  const saved: (string | undefined)[] = []
  const source = {
    ...(kind.insideMultiplexer && { insideMultiplexer: true }),
    ...(kind.cursorColourOnceSet && { disposableTerminal: true as const }),
    randomUUID: () => ID,
    write: (bytes: string) => {
      const colour = /^\x1b\](\d+);(rgb:[^\x07]+)\x07$/.exec(bytes)
      if (colour) set.set(colour[1]!, colour[2]!)
      const reset = /^\x1b\]1(\d\d)\x07$/.exec(bytes)
      if (reset && !kind.dropsReset) set.delete(reset[1]!)
      if (kind.dropsStack) return
      if (bytes === "\x1b]30001\x1b\\") saved.push(set.get("10"))
      if (bytes === "\x1b]30101\x1b\\" && saved.length > 0) set.set("10", saved.pop()!)
    },
    queryWithSentinelOutcome: async (question: string, pattern: RegExp): Promise<TerminalQueryOutcome> => {
      const code = /^\x1b\](\d+);\?\x07$/.exec(question)?.[1]
      const colour = code === undefined ? undefined : set.get(code)
      const reply =
        code !== undefined && colour !== undefined
          ? `\x1b]${code};${colour}\x1b\\`
          : code === "12" && kind.cursorColourOnceSet
            ? undefined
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
  "extensions.osc21-kitty-color",
  "extensions.kitty-graphics",
  "extensions.sixel-geometry-report",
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

// Each puts a colour back, so its Yes rests on the last reply.
const PUTS_BACK = [
  "extensions.osc111-reset-bg",
  "extensions.osc117-reset-highlight-bg",
  "extensions.osc30001-color-stack-push",
  "extensions.osc30101-color-stack-pop",
]

test.each(PUTS_BACK)("%s: an earlier colour that returns in a passed-on reply decides nothing", async (id) => {
  const result = await run(id, { insideMultiplexer: true, late: true })
  expect(result).toMatchObject({ pass: false, notTested: { noObservable: PASSED_ON } })
  expect(result.observation).toBeUndefined()
})

test.each(PUTS_BACK)("%s: in the multiplexer's own reply, or outside one, it stays Supported", async (id) => {
  for (const kind of [{ insideMultiplexer: true }, { late: true }] as const) {
    const result = await run(id, kind)
    expect(result.observation).toMatchObject({ outcome: "supported" })
    expect(result.notTested).toBeUndefined()
  }
})

test.each(PUTS_BACK)("%s: a sequence the multiplexer does not hand on stays Unsupported", async (id) => {
  const result = await run(id, { insideMultiplexer: true, late: true, dropsReset: true, dropsStack: true })
  expect(result.observation).toMatchObject({ outcome: "unsupported" })
  expect(result.notTested).toBeUndefined()
})

test("the marker's answer with no reply inside a multiplexer reads as before", async () => {
  const result = await run("extensions.osc7770-font-size", { insideMultiplexer: true, late: true })
  expect(result.notTested).toBeUndefined()
  expect(result.observation).toMatchObject({ outcome: "inconclusive", reason: "fenced-silence" })
})
