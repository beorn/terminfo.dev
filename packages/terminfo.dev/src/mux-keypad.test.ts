import { expect, test } from "vitest"
import type { ProbeCallbackResult } from "@terminfo/probe-defs"
import { qualifyMuxKeypad } from "./mux-keypad.ts"

// @failure A constant KP_Add from the outer terminal is blamed on a multiplexer.
// @level l1
// @consumer The Linux mux application keypad result after replay.
const app = { id: "xterm", version: "414", os: "linux" }
const subject = { outerTerminal: "xterm", osVersion: "7.0.0-48-generic" }
const outer = {
  outerApp: app,
  record: {
    ...app,
    recordPath: "direct",
    recordRunId: "direct-pair",
    statuses: { "modes.application-keypad": "supported" },
  },
}
const harnessProfile =
  "nice -n 10 /nix/store/8s5yrwa8vavmzyqhk630if51wn7x1kk9-xterm-414/bin/xterm -name terminfo-xterm-container-daemon -u8 -fa DejaVu\\ Sans\\ Mono -fs 16 -geometry 100x30 -xrm Xft.antialias:\\ false -xrm XTerm\\*VT100.Translations:\\ #override\\ \\\\n\\ Shift\\<Key\\>Home:\\ scroll-back\\(9999\\,line\\)\\ \\\\n\\ Shift\\<Key\\>End:\\ scroll-forw\\(9999\\,line\\)" +
  " -e tmux"
const negative: ProbeCallbackResult = {
  pass: false,
  response: JSON.stringify({ mode: "application-keypad", restored: { raw: "+a" } }),
  observation: { outcome: "unsupported", assertionType: "input_bytes" },
  assertions: [
    {
      assertionType: "input_bytes",
      kind: "negative",
      expected: "switches",
      observed: "constant",
      action: "application-keypad:KP_Add",
    },
  ],
}
test("qualify a constant result only with a matching direct three-mode run", () => {
  const result = qualifyMuxKeypad(negative, subject, { outer, harnessProfile })
  expect(result.observation?.outcome).toBe("unsupported")
  expect(JSON.parse(result.response!).directControl.runId).toBe("d1b7f1482e3cd56ecc20573468c787be")
  expect(result.assertions?.[0]?.observed).toBe(result.response)
})
test("missing binding, mismatched program, system, version, settings or direct status leave the row open", () => {
  for (const result of [
    qualifyMuxKeypad(negative, subject),
    qualifyMuxKeypad(negative, subject, { outer: { missing: "none" }, harnessProfile }),
    qualifyMuxKeypad(negative, { ...subject, osVersion: "another" }, { outer, harnessProfile }),
    qualifyMuxKeypad(negative, { ...subject, outerTerminal: "kitty" }, { outer, harnessProfile }),
    qualifyMuxKeypad(negative, subject, { outer: { ...outer, outerApp: { ...app, version: "413" } }, harnessProfile }),
    qualifyMuxKeypad(negative, subject, {
      outer: { ...outer, record: { ...outer.record, statuses: {} } },
      harnessProfile,
    }),
    qualifyMuxKeypad(negative, subject, { outer, harnessProfile: harnessProfile.replace("-u8", "-k8") }),
  ]) {
    expect(result.notTested?.reason).toBe("no-semantic-observable")
    expect(result.observation).toBeUndefined()
    expect(result.assertions).toBeUndefined()
    expect(result.response).toBe(negative.response)
  }
})
test("a witnessed switch does not need an outer control", () => {
  const yes: ProbeCallbackResult = { pass: true, observation: { outcome: "supported", assertionType: "input_bytes" } }
  expect(qualifyMuxKeypad(yes, subject)).toBe(yes)
})
