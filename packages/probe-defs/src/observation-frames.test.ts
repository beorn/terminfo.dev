/**
 * @failure A probe callback attaches `frames` to an observation whose `assertionType` is not `"screenshot"` or
 *   `"buffer_state"`, which compiles cleanly and then causes the run-end check to refuse the whole run.
 * @level l1
 * @consumer MeasuredProbeCallbackResult.observation in packages/probe-defs/src/types.ts.
 * @testonly none
 */
import { expect, test } from "vitest"
import type { MeasuredProbeCallbackResult, ObservationFrame } from "./types.ts"

const sampleFrame: ObservationFrame = {
  role: "control",
  ref: `sha256:${"a".repeat(64)}`,
  capturedAt: 1,
  label: "sample",
}

test("observation.frames is accepted only on screenshot and buffer_state observations", () => {
  const frames: ObservationFrame[] = [sampleFrame]

  const screenshotOk: MeasuredProbeCallbackResult["observation"] = {
    outcome: "supported",
    assertionType: "screenshot",
    frames,
  }
  const bufferStateOk: MeasuredProbeCallbackResult["observation"] = {
    outcome: "supported",
    assertionType: "buffer_state",
    frames,
  }
  const queryReplyPlain: MeasuredProbeCallbackResult["observation"] = {
    outcome: "supported",
    assertionType: "query_reply",
  }

  // @ts-expect-error parseObservationFrames refuses frames on query_reply observations.
  const badQueryReply: MeasuredProbeCallbackResult["observation"] = {
    outcome: "supported",
    assertionType: "query_reply",
    frames,
  }
  // @ts-expect-error parseObservationFrames refuses frames even through a conditional spread on query_reply.
  const badConditionalSpread: MeasuredProbeCallbackResult["observation"] = {
    outcome: "supported",
    assertionType: "query_reply",
    ...(frames.length > 0 ? { frames } : {}),
  }
  // @ts-expect-error parseObservationFrames refuses frames on input_bytes observations.
  const badInputBytes: MeasuredProbeCallbackResult["observation"] = {
    outcome: "supported",
    assertionType: "input_bytes",
    frames,
  }
  // @ts-expect-error parseObservationFrames refuses frames on clipboard observations.
  const badClipboard: MeasuredProbeCallbackResult["observation"] = {
    outcome: "supported",
    assertionType: "clipboard",
    frames,
  }
  // @ts-expect-error parseObservationFrames refuses frames on process_environment observations.
  const badProcessEnv: MeasuredProbeCallbackResult["observation"] = {
    outcome: "supported",
    assertionType: "process_environment",
    frames,
  }
  // @ts-expect-error parseObservationFrames refuses frames on notification observations.
  const badNotification: MeasuredProbeCallbackResult["observation"] = {
    outcome: "supported",
    assertionType: "notification",
    frames,
  }

  expect(screenshotOk.frames).toHaveLength(1)
  expect(bufferStateOk.frames).toHaveLength(1)
  expect(queryReplyPlain.assertionType).toBe("query_reply")
  void [badQueryReply, badConditionalSpread, badInputBytes, badClipboard, badProcessEnv, badNotification]
})
