/**
 * @failure A stored check points at a step nobody recorded, or at a reading made before its command was sent, and the
 *   site builds a card that marks the wrong step; or a run without the field stops loading.
 * @level l1
 * @consumer Every site build and corpus reader, through parseRun (#48558, @cto 59fc1651 and 914b422d).
 * @testonly none
 */
import { expect, test } from "vitest"
import { initializeRunDraft, type ProbeSuiteManifest } from "@terminfo/probe-defs"
import { parseRun } from "./index.ts"

const id = "sgr.bold"
const sourceRevision = "2".repeat(40)
const suite: ProbeSuiteManifest & { schemaVersion: 4 } = {
  schemaVersion: 4,
  catalogIds: [id],
  probeHash: "deciding-suite",
  sourceRevision,
  generatedAt: "2026-12-30T00:00:00.000Z",
  adapterVersion: "3.3.2",
  probes: { term: [id], lib: [id], mux: [id] },
}
const log = (length: number) =>
  JSON.stringify({ format: "viprobe.call-log", version: 1, calls: Array.from({ length }, (_, call) => ({ id: call })) })
const rawReplies = {
  [id]: "{}",
  [`${id}.callbackResponse`]: "{}",
  [`${id}.callLog`]: log(4),
  [`collector.repeatResponse.${id}`]: "{}",
  [`collector.repeatCallLog.${id}`]: log(2),
}

/** One stored run whose only check carries `change`, read as every build reads it. */
function load(change: object, replies: Record<string, string> = rawReplies) {
  const draft = initializeRunDraft({
    runId: "deciding-run",
    sourceRevision,
    source: { kind: "live" },
    manifest: suite,
    intendedSubject: { kind: "term", id: "wezterm" },
  })
  const subject = { kind: "term", id: "wezterm", version: "1", os: null, osVersion: null }
  const run = {
    ...draft,
    subject: { ...subject, outerTerminal: null, mux: null, config: null, permissions: null },
    identity: "unverified",
    measuredAt: suite.generatedAt,
    origin: { kind: "collector" },
    rawReplies: replies,
    assertions: [
      {
        featureId: id,
        assertionType: "buffer_state",
        kind: "positive",
        expected: "bold",
        observed: '{"bold":true}',
        ...change,
      },
    ],
  }
  return parseRun("stored.json", JSON.stringify(run), [id], new Map([[suite.probeHash, suite]])).assertions[0]
}

test.each([
  ["no field, as every run before this one", { rawReplyRef: id }],
  ["a command and a later reading", { rawReplyRef: id, decidingCalls: { sent: 1, read: 3 } }],
  ["one call that did both", { rawReplyRef: id, decidingCalls: { sent: 2, read: 2 } }],
  [
    "the same log under its callback's reply",
    { rawReplyRef: `${id}.callbackResponse`, decidingCalls: { sent: 0, read: 3 } },
  ],
  ["a repeat's own log", { rawReplyRef: `collector.repeatResponse.${id}`, decidingCalls: { sent: 0, read: 1 } }],
])("reads %s", (_case, change) => {
  expect(load(change)).toMatchObject(change)
})

test.each([
  ["a reading nobody recorded", id, { sent: 1, read: 4 }, "name call 4, which sgr.bold.callLog does not have"],
  // Call 3 exists in the first run's log. The repeat's log holds only two calls.
  [
    "a first-run number under a repeat's reply",
    `collector.repeatResponse.${id}`,
    { sent: 1, read: 3 },
    `name call 3, which collector.repeatCallLog.${id} does not have`,
  ],
  ["a reading before its command", id, { sent: 3, read: 1 }, "read in call 1, before call 3 sent the command"],
  ["a check without a reply", undefined, { sent: 1, read: 2 }, "stand without a reply that names their call log"],
  ["a missing number", id, { read: 2 }, "need exactly sent and read"],
  ["a third number", id, { sent: 1, read: 2, step: 3 }, "need exactly sent and read"],
  ["an empty value", id, null, "need exactly sent and read"],
])("stops the build on %s", (_case, rawReplyRef, decidingCalls, message) => {
  expect(() => load({ ...(rawReplyRef && { rawReplyRef }), decidingCalls })).toThrow(
    `stored.json: ${id}: the deciding calls ${message}`,
  )
})

test.each([
  ["without a list of calls", "{}", "sgr.bold.callLog holds no list of calls"],
  ["that is no object", "null", "sgr.bold.callLog holds no list of calls"],
  ["with an empty call", '{"calls":[null]}', "name call 0, which sgr.bold.callLog does not have"],
])("names the file when it stops the build on a log %s", (_case, callLog, message) => {
  const decided = { rawReplyRef: id, decidingCalls: { sent: 0, read: 0 } }
  expect(() => load(decided, { [id]: "{}", [`${id}.callLog`]: callLog })).toThrow(/^stored\.json: /)
  expect(() => load(decided, { [id]: "{}", [`${id}.callLog`]: callLog })).toThrow(message)
})

test("stops the build when the run keeps no log for the named calls", () => {
  expect(() => load({ rawReplyRef: id, decidingCalls: { sent: 0, read: 1 } }, { [id]: "{}" })).toThrow(
    "point into sgr.bold.callLog, which this run does not keep",
  )
})
