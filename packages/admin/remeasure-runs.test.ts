/**
 * #42791 (@cto 6e9a2e97): the hourly library re-measure's runs directory: skip only on a complete run at this revision
 * and suite, never count a run that was cut short, write the preview reader's layout with the summary last, keep the
 * newest N, exit red with the refusals, name stale past three hours, and refuse without kitty.
 *
 * @failure  library results freeze silently: a skip on a partial or changed run, a red run read as green or skipped, no
 *           stale line after main moves, unbounded run growth, or a run without kitty
 * @level    l2
 * @consumer #42791 the habitat's hourly terminfo-remeasure main leg and the preview's raw-run view (working-runs.ts)
 * @testonly none
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, test } from "vitest"
import {
  REMEASURE_RED_EXIT,
  completeRuns,
  remeasure,
  runId,
  runTime,
  type RemeasureCollection,
  type RemeasureDeps,
} from "./src/remeasure-runs.ts"

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "remeasure-42791-"))
  dirs.push(root)
  const kitty = join(root, "kitty")
  writeFileSync(kitty, "")
  return { runs: join(root, "runs"), kitty }
}

type Call = RemeasureDeps & { lines: string[]; collected: number }

function deps(
  over: Partial<RemeasureDeps> & {
    failures?: RemeasureCollection["failures"]
    at?: string
    revision?: string
    suiteId?: string
    termless?: string
    vterm?: string
  } = {},
): Call {
  const {
    failures = [],
    at = "2026-12-09T19:00:00.000Z",
    revision = "a".repeat(40),
    suiteId = "suite0000001",
    termless = "c".repeat(40),
    vterm = "d".repeat(40),
    ...rest
  } = over
  const call: Call = {
    lines: [],
    collected: 0,
    suite: async () => ({ revision, suite: suiteId, termless, vterm }),
    collect: async (headless) => {
      call.collected++
      expect(existsSync(join(headless, "..", ".hourly-remeasure"))).toBe(true)
      mkdirSync(headless, { recursive: true })
      writeFileSync(join(headless, "collection.json"), "{}")
      const refused = new Set(failures.map((failure) => failure.backend))
      return {
        requested: ["xtermjs", "kitty"],
        runs: ["xtermjs", "kitty"]
          .filter((engine) => !refused.has(engine))
          .map((engine) => join(headless, `${engine}.json`)),
        failures,
      }
    },
    summarize: async (_headless, collection) => ({
      rollups: Object.fromEntries(
        collection.runs.map((path) => [
          path.replace(/^.*\/|\.json$/g, ""),
          { positions: 1, environmentPositions: 0, counts: { supported: 1, "differs-by-context": 0, "app-only": 0 } },
        ]),
      ),
      cells: {},
    }),
    now: () => new Date(at),
    log: (line) => call.lines.push(line),
    kittyBinary: undefined,
    ...rest,
  }
  return call
}

const summary = (runs: string, run: string) => JSON.parse(readFileSync(join(runs, run, "summary.json"), "utf8"))

describe("#42791 hourly re-measure runs", () => {
  test("a green run lands complete in the reader's layout, and the next call skips without collecting", async () => {
    const { runs, kitty } = fixture()
    const result = await remeasure({ runs, keep: 10 }, deps({ kittyBinary: kitty }))
    expect(result).toMatchObject({ outcome: "green", exitCode: 0 })
    expect(completeRuns(runs)).toEqual([result.run])
    expect(existsSync(join(runs, result.run!, "headless", "collection.json"))).toBe(true)
    expect(existsSync(join(runs, result.run!, "cells.json"))).toBe(true)
    expect(summary(runs, result.run!)).toMatchObject({
      complete: true,
      expectedEngines: ["xtermjs", "kitty"],
      presentEngines: ["xtermjs", "kitty"],
      missingEngines: [],
      refused: [],
      remeasure: {
        revision: "a".repeat(40),
        suite: "suite0000001",
        termless: "c".repeat(40),
        vterm: "d".repeat(40),
      },
    })
    expect(summary(runs, result.run!).rollups.xtermjs.counts).toEqual({ supported: 1 })
    const second = deps({ kittyBinary: kitty, at: "2026-12-09T20:00:00.000Z" })
    expect(await remeasure({ runs, keep: 10 }, second)).toMatchObject({
      outcome: "skipped",
      exitCode: 0,
    })
    expect(second.collected).toBe(0)
  })

  test("the hourly summary refuses a measured count in the preview-only disagreement bucket", async () => {
    const { runs, kitty } = fixture()
    const call = deps({
      kittyBinary: kitty,
      summarize: async () => ({
        cells: {},
        rollups: { xtermjs: { positions: 1, environmentPositions: 0, counts: { "differs-by-context": 1 } } },
      }),
    })
    await expect(remeasure({ runs, keep: 10 }, call)).rejects.toThrow(
      /summary\.json: xtermjs: counts\.differs-by-context/u,
    )
    expect(completeRuns(runs)).toEqual([])
  })

  test("a new revision, suite, or either library pin measures again", async () => {
    const { runs, kitty } = fixture()
    await remeasure({ runs, keep: 10 }, deps({ kittyBinary: kitty, at: "2026-12-09T17:00:00.000Z" }))
    for (const [hour, over] of [
      ["18", { revision: "b".repeat(40) }],
      ["19", { revision: "b".repeat(40), suiteId: "suite0000002" }],
      ["20", { revision: "b".repeat(40), suiteId: "suite0000002", termless: "e".repeat(40) }],
      [
        "21",
        {
          revision: "b".repeat(40),
          suiteId: "suite0000002",
          termless: "e".repeat(40),
          vterm: "f".repeat(40),
        },
      ],
      [
        "22",
        {
          revision: `${"b".repeat(40)}+dirty`,
          suiteId: "suite0000002",
          termless: "e".repeat(40),
          vterm: "f".repeat(40),
        },
      ],
    ] as const) {
      const call = deps({ kittyBinary: kitty, at: `2026-12-09T${hour}:00:00.000Z`, ...over })
      expect(await remeasure({ runs, keep: 10 }, call)).toMatchObject({ outcome: "green" })
    }
    expect(completeRuns(runs)).toHaveLength(6)
  })

  test("an unchanged pre-pin summary measures once and records why", async () => {
    const { runs, kitty } = fixture()
    const first = await remeasure({ runs, keep: 10 }, deps({ kittyBinary: kitty }))
    const legacy = summary(runs, first.run!)
    const { termless: _termless, vterm: _vterm, ...previous } = legacy.remeasure
    writeFileSync(join(runs, first.run!, "summary.json"), JSON.stringify({ ...legacy, remeasure: previous }))

    const next = deps({ kittyBinary: kitty, at: "2026-12-09T20:00:00.000Z" })
    expect(await remeasure({ runs, keep: 10 }, next)).toMatchObject({ outcome: "green" })
    expect(next.lines.join("\n")).toContain("no library pins in the last summary")

    const unchanged = deps({ kittyBinary: kitty, at: "2026-12-09T21:00:00.000Z" })
    expect(await remeasure({ runs, keep: 10 }, unchanged)).toMatchObject({ outcome: "skipped" })
  })

  test("a missing native forces a partial run even at the last complete pins, then recovery measures again", async () => {
    const { runs, kitty } = fixture()
    await remeasure({ runs, keep: 10 }, deps({ kittyBinary: kitty }))
    const refused = {
      backend: "kitty",
      package: "@termless/kitty",
      error: "NOT MEASURED kitty: missing native receipt",
    }
    const red = await remeasure(
      { runs, keep: 10, missingNatives: true },
      deps({ kittyBinary: kitty, at: "2026-12-09T20:00:00.000Z", failures: [refused] }),
    )
    expect(red).toMatchObject({ outcome: "red", exitCode: REMEASURE_RED_EXIT })
    expect(summary(runs, red.run!)).toMatchObject({
      complete: false,
      presentEngines: ["xtermjs"],
      missingEngines: ["kitty"],
      refused: [`kitty: ${refused.error}`],
    })
    const restored = deps({ kittyBinary: kitty, at: "2026-12-09T21:00:00.000Z" })
    expect(await remeasure({ runs, keep: 10 }, restored)).toMatchObject({ outcome: "green" })
  })

  test("a run cut short has no summary: it is never complete, never skipped on, and the next call deletes it", async () => {
    const { runs, kitty } = fixture()
    const cut = join(runs, runId(new Date("2026-12-09T18:00:00Z"), "a".repeat(40)))
    mkdirSync(join(cut, "headless"), { recursive: true })
    writeFileSync(join(cut, ".hourly-remeasure"), "")
    expect(completeRuns(runs)).toEqual([])
    const call = deps({ kittyBinary: kitty })
    expect(await remeasure({ runs, keep: 10 }, call)).toMatchObject({ outcome: "green" })
    expect(call.collected).toBe(1)
    expect(existsSync(cut)).toBe(false)
  })

  test("a summary that does not parse is cut short: the next call deletes it, names it, and measures (@dev/30 d2cc0a3c)", async () => {
    const { runs, kitty } = fixture()
    const half = runId(new Date("2026-12-09T18:00:00Z"), "a".repeat(40))
    mkdirSync(join(runs, half, "headless"), { recursive: true })
    writeFileSync(join(runs, half, ".hourly-remeasure"), "")
    writeFileSync(join(runs, half, "summary.json"), '{"complete": tr')
    expect(completeRuns(runs)).toEqual([])
    const call = deps({ kittyBinary: kitty })
    const result = await remeasure({ runs, keep: 10 }, call)
    expect(result).toMatchObject({ outcome: "green" })
    expect(call.collected).toBe(1)
    expect(existsSync(join(runs, half))).toBe(false)
    expect(call.lines.join("\n")).toContain(`deleted ${half}, a run cut short`)
    expect(readdirSync(join(runs, result.run!))).not.toContain("summary.json.tmp")
  })

  test("a summary.json that cannot be read throws by name and leaves the run in place (@cto 60f82a54)", async () => {
    const { runs, kitty } = fixture()
    const kept = runId(new Date("2026-12-09T18:00:00Z"), "a".repeat(40))
    mkdirSync(join(runs, kept, "summary.json"), { recursive: true })
    const call = deps({ kittyBinary: kitty })
    await expect(remeasure({ runs, keep: 10 }, call)).rejects.toThrow(/cannot read \S+\/summary\.json: EISDIR/u)
    expect(call.collected).toBe(0)
    expect(existsSync(join(runs, kept, "summary.json"))).toBe(true)
  })

  test("an engine refusal exits red with the refusals, writes complete: false, and is never skipped on", async () => {
    const { runs, kitty } = fixture()
    await remeasure({ runs, keep: 10 }, deps({ kittyBinary: kitty }))
    const failures = [{ backend: "kitty", package: "@termless/kitty", error: "no row 0 grid" }]
    const red = deps({
      kittyBinary: kitty,
      at: "2026-12-09T20:00:00.000Z",
      revision: "b".repeat(40),
      failures,
    })
    const result = await remeasure({ runs, keep: 10 }, red)
    expect(result).toMatchObject({ outcome: "red", stale: false, exitCode: REMEASURE_RED_EXIT })
    expect(summary(runs, result.run!)).toMatchObject({
      complete: false,
      presentEngines: ["xtermjs"],
      missingEngines: ["kitty"],
      refused: ["kitty: no row 0 grid"],
    })
    expect(completeRuns(runs)).toHaveLength(1)
    expect(red.lines.some((line) => line.includes("RED at bbbbbbbbbbbb: kitty: no row 0 grid"))).toBe(true)
    const again = deps({
      kittyBinary: kitty,
      at: "2026-12-09T21:00:00.000Z",
      revision: "b".repeat(40),
    })
    expect(await remeasure({ runs, keep: 10 }, again)).toMatchObject({ outcome: "green" })
    expect(again.collected).toBe(1)
  })

  test("a red run more than three hours after the newest complete run names stale", async () => {
    const { runs, kitty } = fixture()
    await remeasure({ runs, keep: 10 }, deps({ kittyBinary: kitty }))
    const failures = [{ backend: "kitty", package: "@termless/kitty", error: "load failed" }]
    const late = deps({
      kittyBinary: kitty,
      at: "2026-12-09T22:00:01.000Z",
      revision: "b".repeat(40),
      failures,
    })
    expect(await remeasure({ runs, keep: 10 }, late)).toMatchObject({
      outcome: "red",
      stale: true,
    })
    expect(late.lines.some((line) => line.includes("STALE: main moved to bbbbbbbbbbbb"))).toBe(true)
  })

  test("a collector fault throws, never reads as a skip, and leaves no complete run", async () => {
    const { runs, kitty } = fixture()
    const fault = deps({
      kittyBinary: kitty,
      collect: async () => {
        throw new Error("suite membership differs")
      },
    })
    await expect(remeasure({ runs, keep: 10 }, fault)).rejects.toThrow("suite membership differs")
    expect(completeRuns(runs)).toEqual([])
  })

  test("keeps the newest N managed complete runs and the newest managed incomplete run", async () => {
    const { runs, kitty } = fixture()
    const write = (name: string, complete: boolean) => {
      mkdirSync(join(runs, name), { recursive: true })
      writeFileSync(join(runs, name, ".hourly-remeasure"), "")
      writeFileSync(join(runs, name, "summary.json"), JSON.stringify({ complete }))
    }
    for (let day = 1; day <= 5; day++) write(`2026-12-0${day}T04-34-03-804Z-112e23c277f3`, true)
    write("2026-12-05T05-34-03-804Z-112e23c277f3", false)
    write("2026-12-05T06-34-03-804Z-112e23c277f3", false)
    const result = await remeasure({ runs, keep: 3 }, deps({ kittyBinary: kitty }))
    expect(completeRuns(runs)).toEqual([
      result.run,
      "2026-12-05T04-34-03-804Z-112e23c277f3",
      "2026-12-04T04-34-03-804Z-112e23c277f3",
    ])
    expect(readdirSync(runs).sort()).toEqual(
      [
        result.run,
        "2026-12-05T06-34-03-804Z-112e23c277f3",
        "2026-12-05T04-34-03-804Z-112e23c277f3",
        "2026-12-04T04-34-03-804Z-112e23c277f3",
      ].sort(),
    )
    expect(runTime("2026-12-06T04-34-03-804Z-112e23c277f3")?.toISOString()).toBe("2026-12-06T04:34:03.804Z")
  })

  test("unmarked complete, partial and interrupted runs survive when they outnumber keep", async () => {
    const { runs, kitty } = fixture()
    const legacy = [true, true, false, undefined].map((complete, index) => {
      const path = join(runs, `2026-12-0${index + 1}T04-34-03-804Z-112e23c277f3`)
      mkdirSync(path, { recursive: true })
      if (complete !== undefined) writeFileSync(join(path, "summary.json"), JSON.stringify({ complete }))
      return path
    })
    const first = await remeasure({ runs, keep: 1 }, deps({ kittyBinary: kitty }))
    const next = deps({ kittyBinary: kitty, at: "2026-12-09T20:00:00.000Z", termless: "f".repeat(40) })
    expect(await remeasure({ runs, keep: 1 }, next)).toMatchObject({ outcome: "green" })
    expect(legacy.every((path) => existsSync(path))).toBe(true)
    expect(existsSync(join(runs, first.run!))).toBe(false)
    expect(next.lines.join("\n")).toContain(`deleted ${first.run}, outside managed run retention`)
    expect(next.lines.join("\n")).toContain("kept 1 own complete runs, removed 1, left 4 unmarked")
  })

  test("refuses by name without kitty, before collecting", async () => {
    const { runs, kitty } = fixture()
    const unset = deps()
    await expect(remeasure({ runs, keep: 10 }, unset)).rejects.toThrow(/kitty: KITTY_BINARY is unset.*kitty-official/)
    const missing = deps({ kittyBinary: `${kitty}-absent` })
    await expect(remeasure({ runs, keep: 10 }, missing)).rejects.toThrow(/kitty: KITTY_BINARY .* is not a file/)
    expect(unset.collected + missing.collected).toBe(0)
  })
})
