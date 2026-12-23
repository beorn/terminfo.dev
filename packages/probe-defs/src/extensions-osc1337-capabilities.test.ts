/**
 * @failure extensions.osc1337-capabilities read Supported for vterm.js 0.17.0, whose reply is always "Capabilities="
 *   with nothing after the equals sign: any complete frame passed, an empty list included
 *   (run e6771684-29b3-414a-833e-179062dfbe96; #44175).
 * @level l1
 * @consumer extensions.osc1337-capabilities, library and app arms
 * @testonly none
 */
import { expect, test } from "vitest"
import { extensionsProbes } from "./extensions.ts"
import { isFencedSilence } from "./helpers.ts"
import { inertLibProbeSource, libProbeSource } from "./testing/group-harness.ts"
import { createSemanticSurface } from "./testing/semantic-surface.ts"
import type { TermProbeSource, TerminalQueryOutcome } from "./types.ts"

const END_MARKER_ANSWER = "\x1b[?62;52c"
const ITERM2_REPLY = "\x1b]1337;Capabilities=T3LrMSc7UUw9Ts3BFGsSyHNoSxFP\x07"
const VTERM_REPLY = "\x1b]1337;Capabilities=\x1b\\"

const probe = extensionsProbes.find((definition) => definition.id === "extensions.osc1337-capabilities")!

/** A terminal that sends `reply` (or nothing) to the capability question and always answers the end marker. */
function answering(reply: string) {
  return (_query: string, pattern: RegExp): TerminalQueryOutcome => {
    const raw = reply + END_MARKER_ANSWER
    const match = pattern.exec(raw)
    return match
      ? { match: [...match], reason: "reply", raw, rawBase64: "" }
      : { match: null, reason: "sentinel", raw, rawBase64: "", sentinel: { atMs: 1, graceMs: 250 } }
  }
}

async function bothArms(reply: string) {
  const answer = answering(reply)
  const app = await probe.term!({
    queryWithSentinelOutcome: async (query: string, pattern: RegExp) => answer(query, pattern),
  } as unknown as TermProbeSource)
  const library = probe.lib!({ ...inertLibProbeSource(), queryWithSentinelOutcome: answer })
  return [app, library]
}

test("a reply that lists capabilities reads Supported", async () => {
  for (const result of await bothArms(ITERM2_REPLY)) {
    expect(result.observation?.outcome).toBe("supported")
    expect(result.assertions?.[0]).toMatchObject({ kind: "positive", observed: ITERM2_REPLY })
  }
})

test("a complete reply with an empty list reads Unsupported and says why", async () => {
  for (const result of await bothArms(VTERM_REPLY)) {
    expect(result.observation).toMatchObject({ outcome: "unsupported", note: "The reply lists no capability" })
    expect(result.assertions?.[0]).toMatchObject({ kind: "negative", observed: VTERM_REPLY })
    expect(result.response).toBe(VTERM_REPLY + END_MARKER_ANSWER)
  }
})

test("no reply before the end marker's answer stays the fenced silence", async () => {
  for (const result of await bothArms("")) expect(isFencedSilence(result.observation)).toBe(true)
})

test("the shared working terminal lists a capability and reads Supported; with its answer switched off it does not", () => {
  const shared = (mutations: string[]) => probe.lib!(libProbeSource(createSemanticSurface({ mutations })))
  expect(shared([]).observation?.outcome).toBe("supported")
  expect(shared(["osc1337-capabilities-noop"]).observation?.outcome).not.toBe("supported")
})
