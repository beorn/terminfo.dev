// @failure A library that ships with images off keeps an open row, or one whose replies we never saw gets a no (#48916).
// @level l1
import { expect, test } from "vitest"
import { ALL_PROBES, isDeclaredUntestable } from "./index.ts"
import type { LibProbeSource } from "./types.ts"

// wezterm-term's own answer to both image commands in the run of 2026-12-27 (Termless 3dcc6dce, asShipped).
const raw = "\x1b[?65;4;6;18;22;52c"
const silent = { match: null, raw, rawBase64: btoa(raw), reason: "sentinel", sentinel: { atMs: 0, graceMs: 250 } }

function library(backendName: string, outcome: object = silent): LibProbeSource {
  return {
    backendName,
    randomUUID: () => "206917ae-0000-4000-8000-000000000000",
    capabilities: { kittyGraphics: true, extensions: new Set<string>() },
    feed() {},
    queryWithSentinelOutcome: () => outcome,
  } as unknown as LibProbeSource
}

const read = (id: string, ctx: LibProbeSource) => ALL_PROBES.find((probe) => probe.id === id)!.lib!(ctx)

test("WezTerm's library as it ships: the transfer is a no, and there's nothing to place", () => {
  const transmit = read("extensions.kitty-graphics.transmit", library("wezterm"))
  // The collector turns two fenced silences into the no (recordExecutedProbe).
  expect(transmit.observation).toMatchObject({ reason: "fenced-silence", assertionType: "query_reply" })
  expect(transmit.assertions).toHaveLength(2)
  expect(isDeclaredUntestable(read("extensions.kitty-graphics.display", library("wezterm")))).toBe(true)
})

test("without a DA1 answer in the run, or without a proven reply route, silence stays open", () => {
  const timeout = { match: null, raw: "", rawBase64: "", reason: "timeout" }
  for (const id of ["extensions.kitty-graphics.transmit", "extensions.kitty-graphics.display"]) {
    for (const ctx of [library("wezterm", timeout), library("unknown-library")]) {
      const result = read(id, ctx)
      expect(result.observation?.reason).not.toBe("fenced-silence")
      expect(isDeclaredUntestable(result)).toBe(false)
    }
  }
})
