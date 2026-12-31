/**
 * @failure A run claims a non-default setting its launch never applied, or qualifies rows the setting cannot affect.
 * @level l1
 * @consumer run-parser admission of nonDefaultSetting (#44175, @cto bad6bc50)
 * @reach parses a current schema 4 run with and without the field
 * @testonly none
 */
import { describe, expect, it } from "vitest"
import { initializeRunDraft, type ProbeSuiteManifest } from "@terminfo/probe-defs"
import { parseRun } from "./index.ts"

const catalog = ["extensions.kitty-keyboard", "input.csi-u", "sgr.bold"]
const suite: ProbeSuiteManifest & { schemaVersion: 4 } = {
  schemaVersion: 4,
  catalogIds: catalog,
  probeHash: "nds-suite",
  sourceRevision: "2".repeat(40),
  generatedAt: "2026-12-14T00:00:00.000Z",
  adapterVersion: "3.3.2",
  probes: { term: catalog, lib: catalog, mux: catalog },
}

const setting = {
  setting: "enable_kitty_keyboard",
  value: "true",
  default: "off",
  features: ["extensions.kitty-keyboard", "input.csi-u"],
  launchEvidence: "return { enable_kitty_keyboard = true }\n",
}

function stored(nonDefaultSetting?: unknown): string {
  const draft = initializeRunDraft({
    runId: "nds-run",
    sourceRevision: "2".repeat(40),
    source: { kind: "live" },
    manifest: suite,
    intendedSubject: { kind: "term", id: "wezterm" },
  })
  const subject = {
    kind: "term" as const,
    id: "wezterm",
    version: "20240203-110809-5046fc22",
    os: null,
    osVersion: null,
    outerTerminal: null,
    mux: null,
    config: null,
    permissions: null,
  }
  const raw = {
    ...draft,
    subject,
    identity: "unverified",
    measuredAt: "2026-12-14T00:00:00.000Z",
    origin: { kind: "collector" },
    results: draft.results.map((result) => ({ ...result, status: "test-todo" })),
    ...(nonDefaultSetting !== undefined && { nonDefaultSetting }),
  }
  return JSON.stringify(raw, null, 2) + "\n"
}

const load = (nonDefaultSetting?: unknown) =>
  parseRun("stored.json", stored(nonDefaultSetting), catalog, new Map([[suite.probeHash, suite]]))

describe("nonDefaultSetting", () => {
  it("is absent from a run that does not carry it", () => {
    expect(load().nonDefaultSetting).toBeUndefined()
  })

  it.each([
    ["Lua config text", "return { enable_kitty_keyboard = true }\n"],
    ["--config argv", "wezterm --config front_end=WebGpu --config enable_kitty_keyboard=true start --"],
    ["editor's settings file", '{"update.mode":"none","enable_kitty_keyboard":true}'],
  ])("carries a setting whose %s applies it", (_kind, launchEvidence) => {
    expect(load({ ...setting, launchEvidence }).nonDefaultSetting).toEqual({ ...setting, launchEvidence })
  })

  it.each([
    ["launch text that never applied it", { launchEvidence: "return {}\n" }, "does not apply enable_kitty_keyboard = true"],
    ["launch text with another value", { launchEvidence: "return { enable_kitty_keyboard = false }\n" }, "does not apply"],
    ["a settings file with another value", { launchEvidence: '{"enable_kitty_keyboard":false}' }, "does not apply"],
    ["a settings file with a longer name", { launchEvidence: '{"x.enable_kitty_keyboard":true}' }, "does not apply"],
    ["a glob feature entry", { features: ["extensions.kitty-keyboard*"] }, "is a glob; name each feature id"],
    ["a feature outside the suite", { features: ["extensions.kitty-keyboard.flags"] }, "names extensions.kitty-keyboard.flags, which is not in suite nds-suite"],
    ["an empty feature list", { features: [] }, "features must be a non-empty list"],
    ["an unknown default", { default: "on" }, 'default must be "off" or "asks-first"'],
    ["an unknown field", { note: "x" }, "note"],
  ])("refuses %s, naming it", (_case, change, message) => {
    expect(() => load({ ...setting, ...change })).toThrow(message)
  })
})
