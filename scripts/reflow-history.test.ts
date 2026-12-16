/**
 * @failure A page reads a reflow history the run did not measure, or words it differently from the probe's own note;
 *   or an older result, a reply for another feature, a missing reply or a malformed one is read as a history.
 * @level l1
 * @consumer docs/data/reflow-history.ts, read by selected-results.ts, public-results.ts, probes.data.ts and
 *   docs/terminals/[id].md (#45557)
 * @testonly none
 */
import { describe, expect, it } from "vitest"
import { reflowHistoryWords as probeWords, type ReflowHistory } from "../packages/probe-defs/src/extensions.ts"
import { reflowHistoryOf, reflowHistoryWords } from "../docs/data/reflow-history.ts"

const WORDS: readonly ReflowHistory[] = ["re-wrapped", "not-re-wrapped", "left-to-the-host", "not-measured"]
const reply = (history: unknown) => JSON.stringify({ phases: [], history })

describe("the history a stored reflow result measured", () => {
  it("reads each of the four measured words", () => {
    for (const word of WORDS) {
      const run = { rawReplies: { "extensions.reflow": reply(word) } }
      expect(reflowHistoryOf(run, { featureId: "extensions.reflow", rawReplyRef: "extensions.reflow" })).toBe(word)
    }
  })

  it("says the same words as the probe's own note", () => {
    for (const word of WORDS) expect(reflowHistoryWords(word)).toBe(probeWords(word))
  })

  it("reads nothing from an older result, another feature, a missing reply or a malformed one", () => {
    const reflow = { featureId: "extensions.reflow", rawReplyRef: "extensions.reflow" }
    // An older result's reply carries no history: the probe did not record one then.
    expect(
      reflowHistoryOf({ rawReplies: { "extensions.reflow": JSON.stringify({ phases: [] }) } }, reflow),
    ).toBeUndefined()
    expect(reflowHistoryOf({ rawReplies: {} }, reflow)).toBeUndefined()
    expect(reflowHistoryOf({}, reflow)).toBeUndefined()
    expect(reflowHistoryOf({ rawReplies: { "extensions.reflow": "{not json" } }, reflow)).toBeUndefined()
    expect(reflowHistoryOf({ rawReplies: { "extensions.reflow": reply("re-wrapped-ish") } }, reflow)).toBeUndefined()
    expect(reflowHistoryOf({ rawReplies: { "extensions.reflow": reply(undefined) } }, reflow)).toBeUndefined()
    // Another feature's reply is never read as reflow history, even with a history field.
    expect(
      reflowHistoryOf(
        { rawReplies: { "extensions.reflow": reply("re-wrapped") } },
        { featureId: "extensions.osc52-write", rawReplyRef: "extensions.reflow" },
      ),
    ).toBeUndefined()
    expect(
      reflowHistoryOf({ rawReplies: { "extensions.reflow": reply("re-wrapped") } }, { featureId: "extensions.reflow" }),
    ).toBeUndefined()
  })
})
