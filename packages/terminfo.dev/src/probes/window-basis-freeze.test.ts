/**
 * @failure A re-freeze keeps a trace the probes stopped writing (the old sentinel paint's ESC 7/ESC 8),
 *   so its window cell is refused forever; or a newer run that broke mid-cell displaces the last
 *   complete trace, and the table is derived from a half-written cell (#39207, @cto 313ea37a).
 * @level l0
 * @consumer scripts/generate-window-basis-table.ts --freeze
 * @testonly none
 */
import { describe, expect, it } from "vitest"
import { selectWindowTraces, type FreezeRun } from "./window-basis-freeze.ts"

const CELL = "extensions.osc112-reset-cursor"
const alacritty = { kind: "term", id: "alacritty", version: "0.17.0", os: "linux", osVersion: "7.0.0-34" }

function run(
  path: string,
  measuredAt: string,
  result: Record<string, unknown> | null,
  subject: object = alacritty,
): FreezeRun {
  return {
    path,
    subject,
    measuredAt,
    results: result === null ? [] : [{ featureId: CELL, ...result }],
    cells: new Map([[CELL, [CELL]]]),
  }
}

const kept = (runs: FreezeRun[]) => [...selectWindowTraces(runs).keep.keys()].sort()

function supersessionFixture() {
  const old = Array.from({ length: 6 }, (_, index) =>
    run(
      `content/probes-apps/old-${index}.json`,
      "2026-11-17T00:00:00Z",
      { status: "supported" },
      { ...alacritty, config: `legacy-launch-${index}` },
    ),
  )
  const witness = {
    ...run("content/probes-apps/witness.json", "2026-12-04T00:00:00Z", {
      status: "supported",
      attempt: { scope: "probe", startedAt: "2026-12-04T00:00:00Z" },
    }),
    nonemptyWriteCells: new Set([CELL]),
  }
  const rule = {
    cell: CELL,
    supersededPaths: old.map(({ path }) => path),
    witnessPath: witness.path,
    decision: "reviewed six-subject equivalence",
    reason: "same relevant app, OS, font and settings",
  }
  return { old, witness, rule }
}

describe("window-basis freeze selection (#39207)", () => {
  it("keeps the newer clean run over the older one whose trace still carries ESC 7/ESC 8", () => {
    const older = run("content/probes-apps/alacritty-old.json", "2026-11-17T00:00:00Z", { status: "supported" })
    const newer = run("content/probes-apps/alacritty-new.json", "2026-11-28T18:00:00Z", { status: "supported" })
    expect(kept([older, newer])).toEqual(["content/probes-apps/alacritty-new.json"])
    expect(kept([newer, older]), "file order does not decide").toEqual(["content/probes-apps/alacritty-new.json"])
  })

  it("never lets a newer incomplete or collector-error run displace an older complete one", () => {
    const complete = run("content/probes-apps/alacritty-old.json", "2026-11-17T00:00:00Z", { status: "supported" })
    const exceeded = run("content/probes-apps/alacritty-exceeded.json", "2026-11-28T18:00:00Z", {
      status: "probe-todo",
      harnessOutcome: "probe-exceeded",
    })
    const missing = run("content/probes-apps/alacritty-missing.json", "2026-11-28T19:00:00Z", null)
    expect(kept([complete, exceeded, missing])).toEqual(["content/probes-apps/alacritty-old.json"])
  })

  it("takes the newest incomplete run only when no complete run exists", () => {
    const a = run("content/probes-apps/a.json", "2026-11-17T00:00:00Z", {
      status: "probe-todo",
      harnessOutcome: "probe-exceeded",
    })
    const b = run("content/probes-apps/b.json", "2026-11-28T00:00:00Z", null)
    expect(kept([a, b])).toEqual(["content/probes-apps/b.json"])
  })

  it("lets a newer app or OS version supersede an older one, and keeps distinct apps and launches apart", () => {
    const old = run("content/probes-apps/old.json", "2026-11-17T00:00:00Z", { status: "supported" })
    const upgraded = run(
      "content/probes-apps/upgraded.json",
      "2026-11-28T00:00:00Z",
      { status: "supported" },
      {
        ...alacritty,
        version: "0.18.0",
        osVersion: "7.0.0-43",
      },
    )
    const other = run(
      "content/probes-apps/xterm.json",
      "2026-11-01T00:00:00Z",
      { status: "supported" },
      { ...alacritty, id: "xterm" },
    )
    const tmuxConf = run(
      "content/probes-apps/conf.json",
      "2026-11-01T00:00:00Z",
      { status: "supported" },
      {
        ...alacritty,
        config: "mux-empty.conf",
      },
    )
    expect(kept([old, upgraded, other, tmuxConf])).toEqual([
      "content/probes-apps/conf.json",
      "content/probes-apps/upgraded.json",
      "content/probes-apps/xterm.json",
    ])
  })

  it("refuses a run it cannot order, by path", () => {
    expect(() =>
      selectWindowTraces([run("content/probes-apps/x.json", "not a time", { status: "supported" })]),
    ).toThrow("content/probes-apps/x.json: measuredAt")
  })

  it("uses the exact reviewed witness for six launches, retaining other cells and all source history", () => {
    const { old, witness, rule } = supersessionFixture()
    const otherCell = "extensions.osc110-reset-fg"
    const multi = {
      ...old[0]!,
      cells: new Map([
        [CELL, [CELL]],
        [otherCell, [otherCell]],
      ]),
    }
    const later = { ...witness, path: "content/probes-apps/unreviewed.json", measuredAt: "2026-12-05T00:00:00Z" }
    const unrelated = run(
      "content/probes-apps/xterm.json",
      "2026-11-17T00:00:00Z",
      { status: "supported" },
      { ...alacritty, id: "xterm" },
    )
    const runs = [multi, ...old.slice(1), witness, later, unrelated]
    const before = JSON.stringify(runs.map(({ path, cells }) => [path, [...cells]]))
    expect([...selectWindowTraces(runs, [rule]).keep].map(([path, entries]) => [path, [...entries]])).toEqual([
      [multi.path, [otherCell]],
      [witness.path, [CELL]],
      [unrelated.path, [CELL]],
    ])
    expect(JSON.stringify(runs.map(({ path, cells }) => [path, [...cells]]))).toBe(before)
  })

  it.each([
    ["missing", { path: "content/probes-apps/absent.json" }],
    ["failed", { results: [{ featureId: CELL, status: "probe-invalid", attempt: { scope: "probe" } }] }],
    [
      "harness failure",
      {
        results: [
          { featureId: CELL, status: "supported", attempt: { scope: "probe" }, harnessOutcome: "collector-error" },
        ],
      },
    ],
    ["unattempted", { results: [{ featureId: CELL, status: "supported", attempt: { scope: "none" } }] }],
    ["empty", { nonemptyWriteCells: new Set<string>() }],
    ["not newer", { measuredAt: "2026-11-17T00:00:00Z" }],
  ])("rejects a %s witness by path and cell without retiring history", (_label, change) => {
    const { old, witness, rule } = supersessionFixture()
    const runs = [...old, { ...witness, ...change }]
    expect(() => selectWindowTraces(runs, [rule])).toThrow(rule.witnessPath)
    expect(() => selectWindowTraces(runs, [rule])).toThrow(CELL)
    expect(kept(runs)).toEqual([...old.map(({ path }) => path), runs.at(-1)!.path].sort())
  })

  it("rejects the whole replacement set when a later record conflicts or names missing history", () => {
    const { old, witness, rule } = supersessionFixture()
    const runs = [...old, witness]
    for (const invalid of [
      rule,
      { ...rule, supersededPaths: [witness.path] },
      { ...rule, supersededPaths: ["content/probes-apps/absent-old.json"] },
    ]) {
      expect(() => selectWindowTraces(runs, [rule, invalid])).toThrow(CELL)
      expect(kept(runs)).toEqual(runs.map(({ path }) => path).sort())
    }
  })
})
