import { createHash } from "node:crypto"
import type { OuterColourControl, ProbeCallbackResult } from "@terminfo/probe-defs"

// The regular outer record has only two keypad samples. The separate bare Xterm
// control used the same XTEST KP_Add and boundary key in all three modes.
// Hash only the launcher and settings: the child after -e is different by design.
const controlRun = "d1b7f1482e3cd56ecc20573468c787be"
const profileHash = "b083e49509ee3d3761c3924bb98ca9682811e51da86ecb699265dca733e1824e"

export function qualifyMuxKeypad(
  result: ProbeCallbackResult,
  subject: { outerTerminal?: string | null; osVersion?: string | null },
  binding?: { outer: OuterColourControl; harnessProfile: string },
): ProbeCallbackResult {
  if (result.observation?.outcome !== "unsupported") return result
  const outer = binding?.outer
  const launch = binding?.harnessProfile.split(" -e ")[0]
  if (
    subject.outerTerminal !== "xterm" ||
    subject.osVersion !== "7.0.0-48-generic" ||
    !result.response ||
    !result.assertions?.some((item) => item.action === "application-keypad:KP_Add") ||
    !outer ||
    "missing" in outer ||
    ![outer.outerApp, outer.record].every((t) => t.id === "xterm" && t.version === "414" && t.os === "linux") ||
    outer.record.statuses["modes.application-keypad"] !== "supported" ||
    !launch ||
    createHash("sha256").update(launch).digest("hex") !== profileHash
  ) {
    const reason = "Constant keypad bytes need a direct three-mode control on the same outer terminal and settings"
    return {
      pass: false,
      response: result.response,
      note: reason,
      notTested: { reason: "no-semantic-observable", noObservable: reason },
    }
  }
  const response = JSON.stringify({
    ...JSON.parse(result.response),
    directControl: {
      runId: controlRun,
      outer: "Xterm 414",
      profileHash,
      numeric: "+a",
      application: "\x1bOka",
      restored: "+a",
    },
  })
  return { ...result, response, assertions: result.assertions.map((item) => ({ ...item, observed: response })) }
}
