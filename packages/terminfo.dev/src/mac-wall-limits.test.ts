/**
 * @failure A hosted macOS probe's declared wallMs drops below the time its own fixed waits, helper calls, and captures
 *          add up to, cutting off a valid row before it can finish.
 * @consumer runProbeBatch's wall timer for the hosted macOS probe rows, importing exported timing constants directly so
 *           raising a wait or reread budget later turns this test red.
 */
import { describe, expect, it } from "vitest"
import { ALL_PROBES } from "@terminfo/probe-defs"
import { SYNC_OUTPUT_PAINT_WAIT_MS } from "../../probe-defs/src/helpers.ts"
import { TITLE_SETTLE_REREADS } from "../../probe-defs/src/title-settle.ts"
import { CMUX_SHELL_MARK_FEATURES } from "./ghostty-shell-marks.ts"
import { CHROME_MAX_SETTLE_MS } from "./mac-titles.ts"
import { DEFAULT_PROBE_WALL_MS, REFERENCE_CAPTURE_MS } from "./probes/unified.ts"

describe("hosted macOS probe wallMs budgets", () => {
  it("each audited hosted macOS row's wallMs covers its fixed waits, helper calls, and captures", () => {
    const byId = new Map(ALL_PROBES.map((probe) => [probe.id, probe]))
    const wallOf = (id: string): number => {
      const probe = byId.get(id)
      expect(probe, `probe ${id} exists in ALL_PROBES`).toBeDefined()
      return probe!.wallMs ?? DEFAULT_PROBE_WALL_MS
    }

    // Hosted macOS p90 capture and window-census baselines (ms) and helper settle timings.
    const slowAnchoredCaptureMs = Math.round(REFERENCE_CAPTURE_MS * 1.408) // Cursor p90 served capture
    const cmuxP90CaptureMs = Math.round(REFERENCE_CAPTURE_MS * 1.297)
    const cmuxP90CensusMs = 212
    const titleSettlePollMs = 50
    const exhaustedTitleSettleMs =
      TITLE_SETTLE_REREADS * titleSettlePollMs + (TITLE_SETTLE_REREADS + 1) * cmuxP90CensusMs

    // One cmux shell-mark selection: front (300) + move (600) + click (300) + witness settle (550)
    // + triple-click (460) + key cmd+c (300) = 2510 ms hard sleeps + ~940 ms across 9 subprocess spawns.
    const cmuxSelectMs = 2_510 + 940
    const cmuxSingleMarkMs = cmuxP90CaptureMs + 10 * cmuxSelectMs + 200

    const requiredFloorMs: Array<readonly [string, number]> = [
      // Links: 60 s Safari warm-up + 10 s self-test + 5 x 30 s max 3x-selfTest waits + 10 before/hover proof pictures + ~19.8 s re-fronts/hovers/clicks/settles.
      ["extensions.osc8", 60_000 + 10_000 + 5 * 30_000 + 10 * slowAnchoredCaptureMs + 19_800],
      // Light/dark: 4 x 2 s report waits + 4 x 1 s 996n waits + 4 x 250 ms switches + 4 captures + DECRPM.
      ["modes.color-scheme-reporting", 4 * (2_000 + 1_000 + 250 + cmuxP90CaptureMs) + 1_000],
      // Titles OSC 0: made-up OSC 7999 + No target both exhaust TITLE_SETTLE_REREADS, plus controls and restore.
      ["extensions.osc0-icon-title", 2 * exhaustedTitleSettleMs + 4_000],
      // Titles OSC 1: max of non-chrome (2 exhausted title settles) and chrome (4 quiet settles up to CHROME_MAX_SETTLE_MS + 1 raw shot) + 2 minimize trips + controls.
      [
        "extensions.osc1-icon",
        Math.max(
          2 * exhaustedTitleSettleMs + 2 * 5_750 + 2_000,
          4 * (CHROME_MAX_SETTLE_MS + 1_050) + 2 * 5_750 + 2_000,
        ),
      ],
      // Ligatures: 67 phase captures + 5 0gQ1& fingerprint captures at Cursor p90 + OSC 50 + font-control.
      ["extensions.font-ligatures", 72 * slowAnchoredCaptureMs + 1_500],
      // Blinking: 7.5 s series + 5 anchored captures + 16 PNG converts + 2 focus round-trips + key + DECRQSS.
      ["sgr.blink", 7_500 + 5 * slowAnchoredCaptureMs + 1_067 + 2_000 + 2 * 4_800 + 1_700 + 1_000],
      // Flags: 13 captures at Cursor p90 + cursor queries.
      ["text.wide.emoji-flags", 13 * slowAnchoredCaptureMs + 500],
      // Mode 2026: four paint-wait bounds + unanchored reads + restore/key checks.
      ["modes.synchronized-output", 4 * SYNC_OUTPUT_PAINT_WAIT_MS + 10_000],
      // OSC 555: up to 19 unanchored whole-window captures (editor parser log runs before runProbeBatch).
      ["extensions.osc555-flash", 19 * 800],
      // OSC 7: 4 x 1 s delays + 9-10 fences (each bounded by 5 s; slow realistic JXA <= 40 s).
      ["extensions.osc7-cwd", 4 * 1_000 + 9 * 4_000],
    ]

    for (const id of CMUX_SHELL_MARK_FEATURES) {
      const marks = id === "extensions.semantic-prompts" ? 4 : id === "extensions.osc-633-vscode" ? 3 : 1
      requiredFloorMs.push([id, marks * cmuxSingleMarkMs])
    }

    const underBudget = requiredFloorMs
      .map(([id, neededMs]) => ({ id, wallMs: wallOf(id), neededMs }))
      .filter(({ wallMs, neededMs }) => wallMs < neededMs)

    expect(underBudget, "all audited hosted macOS rows cover their worst-case duration").toEqual([])
  })
})
