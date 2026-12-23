/**
 * @failure A Kitty frame-two-only animation negative publishes as Unsupported when no subject under the same suite
 *   read the same bytes Supported, so a probe whose own frames never animate anywhere grades every terminal Unsupported.
 * @level l1
 * @consumer composeContextSummaries and publicResults, through applyHeld and publicHeldReason (33034).
 * @testonly none
 */
import { dirname, join } from "node:path"
import { readStoredRunText } from "../packages/admin/corpus-placement.ts"
import { fileURLToPath } from "node:url"
import { expect, test } from "vitest"
import type { LoadedRun, ProbeDigest } from "@terminfo/run-parser"
import { KITTY_FRAME_TWO_ONLY_BRANCH } from "../packages/probe-defs/src/kitty-capture.ts"
import { applyHeld, HELD_NEGATIVES, publicHeldReason, supportedSuites } from "../docs/data/held-negatives.ts"
import type { SelectedContextCell } from "../docs/data/selected-results.ts"

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..")
const CONTENT_DIR = join(REPO_ROOT, "content")

const ANIMATION = "extensions.kitty-graphics.animation"

function loaded(
  runId: string,
  suiteId: string,
  status: string,
  options: { criterionBranch?: string; assertionType?: string; assertionKind?: "positive" | "negative" | null } = {},
): LoadedRun {
  // A Supported reading defaults to the painted shape the probe records: screenshot type, positive assertion.
  const assertionType = options.assertionType ?? "screenshot"
  const kind =
    options.assertionKind === undefined ? (status === "supported" ? "positive" : "negative") : options.assertionKind
  return {
    runId,
    suiteId,
    results: [
      {
        featureId: ANIMATION,
        status,
        assertionType,
        ...(options.criterionBranch && { criterionBranch: options.criterionBranch }),
      },
    ],
    assertions: kind === null ? [] : [{ featureId: ANIMATION, kind, assertionType }],
  } as unknown as LoadedRun
}

function cell(run: LoadedRun, status = "unsupported"): SelectedContextCell {
  const result = run.results![0]!
  return {
    origin: { runId: run.runId, resultId: ANIMATION },
    run,
    result,
    featureResult: { featureId: ANIMATION, status, strength: 3, probeId: ANIMATION, conflictingProbes: [] },
  } as unknown as SelectedContextCell
}

test("the gate keys on the branch the animation probe records", () => {
  expect(HELD_NEGATIVES.map((row) => [row.featureId, row.criterionBranch])).toEqual([
    [ANIMATION, KITTY_FRAME_TWO_ONLY_BRANCH],
  ])
})

test("a frame-two-only negative publishes only beside a Supported reading in its own suite", () => {
  const wezterm = loaded("wez", "suite-b", "unsupported", { criterionBranch: KITTY_FRAME_TWO_ONLY_BRANCH })
  // Supported only under another suite: those were other bytes, so the negative is held.
  const unwitnessed = { [ANIMATION]: cell(wezterm) }
  const heldIds = applyHeld(
    unwitnessed,
    HELD_NEGATIVES,
    supportedSuites([wezterm, loaded("kitty", "suite-a", "supported")], HELD_NEGATIVES),
  )
  expect(heldIds).toEqual([ANIMATION])
  expect(unwitnessed[ANIMATION]).toMatchObject({
    featureResult: { status: "probe-invalid", strength: null },
    result: { status: "unsupported" },
    held: { criterionBranch: KITTY_FRAME_TWO_ONLY_BRANCH, suiteId: "suite-b" },
  })
  expect(publicHeldReason(unwitnessed[ANIMATION]!.held!)).toBe(
    "Unsupported not published: no subject measured under suite suite-b reads Supported with the same bytes, and a terminal that plays these exact frames shows the probe's bytes can animate.",
  )
  // The same suite reads Supported on another subject: the negative publishes.
  const witnessed = { [ANIMATION]: cell(wezterm) }
  expect(
    applyHeld(
      witnessed,
      HELD_NEGATIVES,
      supportedSuites([wezterm, loaded("kitty", "suite-b", "supported")], HELD_NEGATIVES),
    ),
  ).toEqual([])
  expect(witnessed[ANIMATION]).toMatchObject({ featureResult: { status: "unsupported" } })
  expect(witnessed[ANIMATION]!.held).toBeUndefined()
})

test("other negatives and other readings pass through untouched", () => {
  const none = supportedSuites([], HELD_NEGATIVES)
  // A refusal-decided negative carries no frame-two-only branch.
  const refused = { [ANIMATION]: cell(loaded("kitty-old", "suite-b", "unsupported")) }
  // A probe-invalid reading with the branch is not a negative.
  const invalid = {
    [ANIMATION]: cell(
      loaded("wez", "suite-b", "probe-invalid", { criterionBranch: KITTY_FRAME_TWO_ONLY_BRANCH }),
      "probe-invalid",
    ),
  }
  for (const cells of [refused, invalid]) {
    const before = cells[ANIMATION]
    expect(applyHeld(cells, HELD_NEGATIVES, none)).toEqual([])
    expect(cells[ANIMATION]).toBe(before)
  }
})

// @cto 413dbac4: only a Supported reading that painted the frames witnesses the bytes.
test("a witness is a Supported reading decided by a positive screenshot on the probe", () => {
  const wezterm = loaded("wez", "suite-b", "unsupported", { criterionBranch: KITTY_FRAME_TWO_ONLY_BRANCH })
  for (const [label, witness, counts] of [
    ["painted", loaded("kitty", "suite-b", "supported"), true],
    ["query reply", loaded("kitty", "suite-b", "supported", { assertionType: "query_reply" }), false],
    ["no positive assertion", loaded("kitty", "suite-b", "supported", { assertionKind: null }), false],
    ["negative assertion", loaded("kitty", "suite-b", "supported", { assertionKind: "negative" }), false],
  ] as const) {
    const cells = { [ANIMATION]: cell(wezterm) }
    const held = applyHeld(cells, HELD_NEGATIVES, supportedSuites([wezterm, witness], HELD_NEGATIVES))
    expect([label, held]).toEqual([label, counts ? [] : [ANIMATION]])
  }
})

/**
 * @failure WezTerm macOS run c167a106 (suite a9fe4087ad83) records extensions.kitty-graphics.animation as
 *   unsupported (kitty-frame-two-only), yet placement grades it probe-invalid because no Kitty/Ghostty run
 *   shared whole-suite SHA a9fe4087ad83 even though Kitty 0.51.1 (539844bd, suite 3a29b67b1bda) read
 *   supported by positive screenshot with the exact same Kitty animation protocol bytes (#39372).
 * @level l1
 * @consumer docs/data/held-negatives.ts supportedSuites + applyHeld on retained corpus records
 * @testonly none
 */
test("retained WezTerm c167a106 grades unsupported beside retained Kitty 539844bd across different whole-suite SHAs (#39372)", () => {
  const weztermPath = join(
    CONTENT_DIR,
    "probes-apps/wezterm-20240203-110809-5046fc22-macos-c167a1063784ca074bc719d3b7842101.json",
  )
  const kittyPath = join(CONTENT_DIR, "probes-apps/kitty-0.51.1-linux-539844bd99c5080400e866d488ea4923.json")
  const wezterm = JSON.parse(readStoredRunText(weztermPath, CONTENT_DIR)) as LoadedRun
  const kitty = JSON.parse(readStoredRunText(kittyPath, CONTENT_DIR)) as LoadedRun
  expect(wezterm.suiteId).toBe("a9fe4087ad83")
  expect(kitty.suiteId).toBe("3a29b67b1bda")
  const wezResult = wezterm.results?.find((entry) => entry.featureId === ANIMATION)
  expect(wezResult).toMatchObject({ status: "unsupported", criterionBranch: KITTY_FRAME_TWO_ONLY_BRANCH })

  const cells: Record<string, SelectedContextCell> = {
    [ANIMATION]: {
      origin: { runId: wezterm.runId, resultId: ANIMATION },
      run: wezterm,
      result: wezResult!,
      featureResult: {
        featureId: ANIMATION,
        status: "unsupported",
        strength: 3,
        probeId: ANIMATION,
        conflictingProbes: [],
      },
    } as unknown as SelectedContextCell,
  }
  const held = applyHeld(cells, HELD_NEGATIVES, supportedSuites([wezterm, kitty], HELD_NEGATIVES))
  expect(held).toEqual([])
  expect(cells[ANIMATION]?.featureResult?.status).toBe("unsupported")
  expect(cells[ANIMATION]?.held).toBeUndefined()
})

test("a per-probe own digest witnesses across different suites, and altered protocol bytes stay held (#39372)", () => {
  const withOwn = (run: LoadedRun, own: string): LoadedRun & { probeDigests: ReadonlyMap<string, ProbeDigest> } => ({
    ...run,
    probeDigests: new Map([[ANIMATION, { own, closure: "0".repeat(64) }]]),
  })
  const sameOwnNeg = withOwn(
    loaded("wez-own", "suite-b", "unsupported", { criterionBranch: KITTY_FRAME_TWO_ONLY_BRANCH }),
    "0123456789abcdef",
  )
  const sameOwnPos = withOwn(loaded("kitty-own", "suite-a", "supported"), "0123456789abcdef")
  const diffOwnPos = withOwn(loaded("kitty-diff", "suite-a", "supported"), "fedcba9876543210")

  const witnessedCells = { [ANIMATION]: cell(sameOwnNeg) }
  expect(applyHeld(witnessedCells, HELD_NEGATIVES, supportedSuites([sameOwnNeg, sameOwnPos], HELD_NEGATIVES))).toEqual(
    [],
  )
  expect(witnessedCells[ANIMATION]?.featureResult?.status).toBe("unsupported")

  const unwitnessedCells = { [ANIMATION]: cell(sameOwnNeg) }
  expect(
    applyHeld(unwitnessedCells, HELD_NEGATIVES, supportedSuites([sameOwnNeg, diffOwnPos], HELD_NEGATIVES)),
  ).toEqual([ANIMATION])
  expect(unwitnessedCells[ANIMATION]?.featureResult?.status).toBe("probe-invalid")

  // Mutating an animation protocol parameter (z=250 -> z=500) must NOT match Kitty 539844bd's bytes.
  const weztermPath = join(
    CONTENT_DIR,
    "probes-apps/wezterm-20240203-110809-5046fc22-macos-c167a1063784ca074bc719d3b7842101.json",
  )
  const kittyPath = join(CONTENT_DIR, "probes-apps/kitty-0.51.1-linux-539844bd99c5080400e866d488ea4923.json")
  const wezterm = JSON.parse(readStoredRunText(weztermPath, CONTENT_DIR)) as LoadedRun
  const kitty = JSON.parse(readStoredRunText(kittyPath, CONTENT_DIR)) as LoadedRun
  const alteredTrace = (wezterm.rawReplies[ANIMATION] ?? "").replace("z=250", "z=500")
  const alteredWezterm: LoadedRun = {
    ...wezterm,
    rawReplies: { ...wezterm.rawReplies, [ANIMATION]: alteredTrace },
  }
  const wezResult = alteredWezterm.results?.find((entry) => entry.featureId === ANIMATION)
  const alteredCells: Record<string, SelectedContextCell> = {
    [ANIMATION]: {
      origin: { runId: alteredWezterm.runId, resultId: ANIMATION },
      run: alteredWezterm,
      result: wezResult!,
      featureResult: {
        featureId: ANIMATION,
        status: "unsupported",
        strength: 3,
        probeId: ANIMATION,
        conflictingProbes: [],
      },
    } as unknown as SelectedContextCell,
  }
  expect(applyHeld(alteredCells, HELD_NEGATIVES, supportedSuites([alteredWezterm, kitty], HELD_NEGATIVES))).toEqual([
    ANIMATION,
  ])
  expect(alteredCells[ANIMATION]?.featureResult?.status).toBe("probe-invalid")
})
