/**
 * @failure  Two contexts' cells for a row join although the app version, the row's catalogue entry hash or the
 *           row's defining probe-defs file differs; a refused row merges a grade from the other context or does
 *           not name why it was refused; two contexts that both recorded nothing join on the shared absence;
 *           two disagreeing decided grades read decided; a row left open stays open beside a newer run's answer, or takes
 *           an older one, a withdrawn one or one of two that disagree (#34529); an older result fills in although a newer joined run of
 *           the same app version tried the row and got probe-invalid (#45630); a reopened cell is decided by a
 *           context that never had the ruling; or the site's primary, and so a refused row's grade, depends on run
 *           arrival order.
 * @level    l1
 * @consumer Site selection join and pick: the per-row join and run-order-independent pick (33587, @cto d805d1af).
 * @testonly none
 */
/**
 * The join that publishes one app's cells, row by row, from every context whose cell passes the three tests
 * (equal app version, equal catalogue entry hash, byte-equal defining file), and the pick that names the primary.
 */
import { describe, expect, it } from "vitest"
import {
  joinContextCells,
  type ContextCellFacts,
  type ContextFacts,
  type DefinitionCheck,
} from "../docs/data/app-cells.ts"
import { pickContextRun, type ContextCandidate, type LineageRun } from "../docs/data/run-selection.ts"

const REV_A = "a".repeat(40)
const REV_B = "b".repeat(40)
const SAME = "suite-aaa"
const OTHER = "suite-bbb"
const cell = (status: ContextCellFacts["status"], over: Partial<ContextCellFacts> = {}): ContextCellFacts => ({
  status,
  version: "1.0.0",
  suite: SAME,
  entryHash: "entry-1",
  sourceRevision: REV_A,
  measuredAt: "2026-11-19T00:00:00.000Z",
  runId: `${status}-run`,
  ...over,
})
const context = (key: string, cells: Record<string, ContextCellFacts | undefined>): ContextFacts => ({ key, cells })
/** Every defining file is byte-equal: the join decides on version and entry hash alone. */
const sameFile: DefinitionCheck = { differs: () => null, isAncestor: () => false }
/** The defining file changed between REV_A and REV_B for every row. */
const changedFile: DefinitionCheck = {
  differs: (featureId, left, right) =>
    left === right
      ? null
      : `packages/probe-defs/src/${featureId.split(".")[0]}.ts differs between ${left} and ${right}`,
  isAncestor: (ancestor, descendant) => ancestor === descendant || (ancestor === REV_A && descendant === REV_B),
}

describe("joinContextCells", () => {
  it("keeps one decided grade when every joined context agrees", () => {
    const joined = joinContextCells(
      context("primary", { "sgr.blink": cell("supported", { runId: "r1" }) }),
      [context("second", { "sgr.blink": cell("supported", { runId: "r2" }) })],
      ["sgr.blink"],
      sameFile,
    )
    expect(joined.cells["sgr.blink"]?.status).toBe("supported")
    expect(joined.cells["sgr.blink"]?.from.map((source) => source.runId)).toEqual(["r1", "r2"])
    expect(joined.contexts).toEqual(["primary", "second"])
  })

  it("joins two contexts on different suites when the row's entry hash and defining file are equal", () => {
    const joined = joinContextCells(
      context("hosted", { "cursor.hide": cell("probe-todo", { runId: "r1" }) }),
      [context("owned", { "cursor.hide": cell("supported", { suite: OTHER, sourceRevision: REV_B, runId: "r2" }) })],
      ["cursor.hide"],
      sameFile,
    )
    expect(joined.cells["cursor.hide"]).toMatchObject({
      status: "supported",
      from: [{ context: "owned", status: "supported", runId: "r2" }],
      refused: [],
    })
  })

  it("reads open probe-conflict and names both contexts when two joined contexts decided differently", () => {
    const joined = joinContextCells(
      context("primary", { "input.xtest-key": cell("supported", { runId: "r1" }) }),
      [context("second", { "input.xtest-key": cell("unsupported", { runId: "r2" }) })],
      ["input.xtest-key"],
      sameFile,
    )
    expect(joined.cells["input.xtest-key"]?.status).toBe("probe-conflict")
    expect(joined.cells["input.xtest-key"]?.from).toEqual([
      { context: "primary", status: "supported", runId: "r1" },
      { context: "second", status: "unsupported", runId: "r2" },
    ])
    expect(joined.counts["probe-conflict"]).toBe(1)
    expect(joined.counts["differs-by-context"]).toBe(0)
    expect(joined.counts.supported).toBe(0)
  })

  it("takes the decided grade when the other joined context only left it to do", () => {
    const joined = joinContextCells(
      context("primary", { "modes.focus-tracking": cell("probe-todo") }),
      [context("second", { "modes.focus-tracking": cell("supported", { runId: "r2" }) })],
      ["modes.focus-tracking"],
      sameFile,
    )
    expect(joined.cells["modes.focus-tracking"]?.status).toBe("supported")
    expect(joined.cells["modes.focus-tracking"]?.from.map((source) => source.context)).toEqual(["second"])
  })

  it("reads Invalid and names the context that errored when nothing is decided", () => {
    const joined = joinContextCells(
      context("primary", { "scrollback.total-lines": cell("probe-todo") }),
      [context("second", { "scrollback.total-lines": cell("probe-invalid", { runId: "r2" }) })],
      ["scrollback.total-lines"],
      sameFile,
    )
    expect(joined.cells["scrollback.total-lines"]?.status).toBe("probe-invalid")
    expect(joined.cells["scrollback.total-lines"]?.from).toEqual([
      { context: "second", status: "probe-invalid", runId: "r2" },
    ])
  })

  it("lets Conflicting outrank Invalid when nothing is decided", () => {
    const joined = joinContextCells(
      context("primary", { "sgr.bg.bright": cell("probe-conflict", { runId: "r1" }) }),
      [context("second", { "sgr.bg.bright": cell("probe-invalid", { runId: "r2" }) })],
      ["sgr.bg.bright"],
      sameFile,
    )
    expect(joined.cells["sgr.bg.bright"]?.status).toBe("probe-conflict")
    expect(joined.cells["sgr.bg.bright"]?.from.map((source) => source.context)).toEqual(["primary"])
  })

  it("refuses a row whose catalogue entry hash differs, by name, and shows only the primary run", () => {
    const joined = joinContextCells(
      context("primary", { "sgr.blink": cell("probe-todo", { runId: "r1" }) }),
      [context("other", { "sgr.blink": cell("supported", { suite: OTHER, entryHash: "entry-2", runId: "r2" }) })],
      ["sgr.blink"],
      sameFile,
    )
    expect(joined.cells["sgr.blink"]).toEqual({
      status: "probe-todo",
      from: [],
      primary: { context: "primary", status: "probe-todo", runId: "r1" },
      refused: [
        {
          context: "other",
          runId: "r2",
          reason: `catalogue entry for sgr.blink differs between suite ${OTHER} and ${SAME}`,
        },
      ],
    })
    expect(joined.contexts).toEqual(["primary"])
  })

  it("refuses a row whose defining probe-defs file differs between the two source revisions", () => {
    const joined = joinContextCells(
      context("primary", { "sgr.blink": cell("unsupported", { runId: "r1" }) }),
      [context("other", { "sgr.blink": cell("supported", { sourceRevision: REV_B, runId: "r2" }) })],
      ["sgr.blink"],
      changedFile,
    )
    expect(joined.cells["sgr.blink"]).toMatchObject({
      status: "unsupported",
      from: [{ context: "primary", status: "unsupported", runId: "r1" }],
      refused: [{ context: "other", reason: `packages/probe-defs/src/sgr.ts differs between ${REV_A} and ${REV_B}` }],
    })
  })

  it("never joins a context that measured another app version", () => {
    const joined = joinContextCells(
      context("primary", { "sgr.underline.color": cell("supported", { version: "1.4.0", runId: "r1" }) }),
      [context("older-app", { "sgr.underline.color": cell("unsupported", { version: "1.3.1", runId: "r2" }) })],
      ["sgr.underline.color"],
      sameFile,
    )
    expect(joined.cells["sgr.underline.color"]?.status).toBe("supported")
    expect(joined.cells["sgr.underline.color"]?.refused).toEqual([
      { context: "older-app", runId: "r2", reason: "app version 1.3.1 differs from 1.4.0" },
    ])
    expect(joined.contexts).toEqual(["primary"])
  })

  // #45630 (@cto a6fa0f80) rule (b): the Terminal.app pair — a Dec 13 run that tried the row and got probe-invalid,
  // and a Nov 19 run that decided it. The older result must not fill the newer run's gap, and the row stays To do.
  const NOV = "2026-11-19T00:45:14.897Z"
  const DEC = "2026-12-13T21:10:00.000Z"
  const editing = "editing.insert-lines"

  it("rule (b) alone blocks an older decided result behind a newer probe-invalid, whatever the primary order", () => {
    const newerFailed = context("newer", { [editing]: cell("probe-invalid", { measuredAt: DEC, runId: "dec-run" }) })
    const olderDecided = context("older", { [editing]: cell("supported", { measuredAt: NOV, runId: "nov-run" }) })
    for (const [primary, other] of [
      [newerFailed, olderDecided],
      [olderDecided, newerFailed],
    ] as const) {
      const joined = joinContextCells(primary, [other], [editing], sameFile)
      expect(joined.cells[editing]).toMatchObject({ status: "probe-todo", from: [] })
      expect(joined.counts["probe-todo"]).toBe(1)
      expect(joined.counts.supported).toBe(0)
    }
  })

  it("rule (b) leaves a decided result that is newer than the failed try standing", () => {
    const joined = joinContextCells(
      context("primary", { [editing]: cell("probe-invalid", { measuredAt: NOV, runId: "nov-run" }) }),
      [context("newer", { [editing]: cell("supported", { measuredAt: DEC, runId: "dec-run" }) })],
      [editing],
      sameFile,
    )
    expect(joined.cells[editing]).toMatchObject({
      status: "supported",
      from: [{ context: "newer", status: "supported", runId: "dec-run" }],
    })
  })

  it("rule (b) does not let an older failed try withdraw a newer decided result", () => {
    const joined = joinContextCells(
      context("primary", { [editing]: cell("supported", { measuredAt: DEC, runId: "dec-run" }) }),
      [context("older", { [editing]: cell("probe-invalid", { measuredAt: NOV, runId: "nov-run" }) })],
      [editing],
      sameFile,
    )
    expect(joined.cells[editing]).toMatchObject({ status: "supported", from: [{ context: "primary" }] })
  })

  it("keeps a reopened cell at To do even when a joined context has a decided grade", () => {
    const joined = joinContextCells(
      context("primary", { "sgr.blink": cell("probe-todo", { reopened: true, runId: "r1" }) }),
      [context("second", { "sgr.blink": cell("supported", { runId: "r2" }) })],
      ["sgr.blink"],
      sameFile,
    )
    expect(joined.cells["sgr.blink"]).toMatchObject({ status: "probe-todo", from: [] })
    expect(joined.counts["probe-todo"]).toBe(1)
  })

  describe("a row left open takes a newer answer from a newer test (#34529)", () => {
    const row = "extensions.osc133-a"
    const NEWER = "2026-12-30T00:00:00.000Z"
    const LATER = "2026-12-30T01:00:00.000Z"
    const answer = (over: Partial<ContextCellFacts> = {}) =>
      cell("unsupported", { entryHash: "entry-2", sourceRevision: REV_B, measuredAt: NEWER, runId: "today", ...over })
    const joinedWith = (own: ContextCellFacts, ...others: ContextCellFacts[]) =>
      joinContextCells(
        context("primary", { [row]: own }),
        others.map((one, i) => context(`other-${i}`, { [row]: one })),
        [row],
        changedFile,
      )

    it.each(["probe-todo", "probe-invalid"] as const)("fills %s, names the run and counts it once", (open) => {
      const joined = joinedWith(cell(open), answer())
      expect(joined.cells[row]).toMatchObject({ status: "unsupported", from: [{ runId: "today" }], refused: [] })
      expect(joined.contexts).toEqual(["primary", "other-0"])
      expect(joined.counts.unsupported).toBe(1)
    })

    it("fills a row a ruling reopened, but not from a run whose own answer was withdrawn", () => {
      const withdrawn = cell("probe-todo", { reopened: true })
      expect(joinedWith(withdrawn, answer()).cells[row]?.status).toBe("unsupported")
      expect(joinedWith(withdrawn, answer({ reopened: true })).cells[row]?.status).toBe("probe-todo")
    })

    it("takes no answer from an older test, however late it ran, but does from another branch", () => {
      const repaired = cell("probe-todo", { entryHash: "entry-2", sourceRevision: REV_B })
      const old = answer({ entryHash: "entry-1", sourceRevision: REV_A })
      expect(joinedWith(repaired, old).cells[row]?.status).toBe("probe-todo")
      expect(joinedWith({ ...repaired, reopened: true }, old).cells[row]?.status).toBe("probe-todo")
      expect(joinedWith(repaired, { ...old, sourceRevision: "c".repeat(40) }).cells[row]?.status).toBe("unsupported")
    })

    it("never touches a row somebody answered", () => {
      const joined = joinedWith(cell("supported", { runId: "own" }), answer())
      expect(joined.cells[row]).toMatchObject({ status: "supported", from: [{ runId: "own" }] })
      expect(joined.cells[row]?.refused).toHaveLength(1)
    })

    it.each(["supported", "unsupported"] as const)(
      "Piece 121 4b: newer %s replaces older untestable of the same version, never the reverse or over Yes/No",
      (grade) => {
        const replaced = joinedWith(cell("untestable", { runId: "old-u" }), answer({ status: grade, runId: "new-m" }))
        expect(replaced.cells[row]).toMatchObject({
          status: grade,
          from: [{ context: "other-0", status: grade, runId: "new-m" }],
          refused: [],
        })
        // Never the other way round: newer untestable never replaces older Yes/No.
        const reverse = joinedWith(cell(grade, { runId: "old-m" }), answer({ status: "untestable", runId: "new-u" }))
        expect(reverse.cells[row]).toMatchObject({ status: grade, from: [{ runId: "old-m" }] })
        // Newer untestable or open/conflicting tries leave older untestable standing.
        const staysU = joinedWith(cell("untestable", { runId: "old-u" }), answer({ status: "untestable", runId: "new-u" }))
        expect(staysU.cells[row]).toMatchObject({ status: "untestable", from: [{ runId: "old-u" }] })
        const staysConflict = joinedWith(
          cell("untestable", { runId: "old-u" }),
          answer({ status: "supported", runId: "a" }),
          answer({ status: "unsupported", runId: "b" }),
        )
        expect(staysConflict.cells[row]).toMatchObject({ status: "untestable", from: [{ runId: "old-u" }] })
      },
    )

    it.each([
      ["an older answer", [answer({ measuredAt: "2026-11-01T00:00:00.000Z" })]],
      ["another app version", [answer({ version: "1.1.0" })]],
      ["a run that recorded no version", [answer({ version: null })]],
      ["a run that recorded no catalogue entry", [answer({ entryHash: null })]],
      ["a run that recorded no source revision", [answer({ sourceRevision: null })]],
      ["two newer answers that disagree", [answer(), answer({ status: "supported", runId: "too" })]],
      ["a newer run that decided nothing", [answer({ status: "probe-todo" })]],
      ["an answer a still newer try failed on", [answer(), answer({ status: "probe-invalid", measuredAt: LATER })]],
      ["an answer a still newer run saw withdrawn", [answer(), answer({ reopened: true, measuredAt: LATER })]],
    ])("stays open beside %s", (_name, others) => {
      expect(joinedWith(cell("probe-todo"), ...others).cells[row]).toMatchObject({ status: "probe-todo", from: [] })
    })
  })

  it("never joins two contexts that both recorded no catalogue entry hash", () => {
    const joined = joinContextCells(
      context("primary", { "sgr.blink": cell("probe-todo", { entryHash: null }) }),
      [context("second", { "sgr.blink": cell("supported", { entryHash: null, runId: "r2" }) })],
      ["sgr.blink"],
      sameFile,
    )
    expect(joined.cells["sgr.blink"]).toMatchObject({ status: "probe-todo", from: [] })
    expect(joined.cells["sgr.blink"]?.refused[0]?.reason).toBe(
      `suite ${SAME} records no catalogue entry hash for sgr.blink`,
    )
    expect(joined.contexts).toEqual(["primary"])
  })

  it("never joins two contexts that both recorded no app version", () => {
    const joined = joinContextCells(
      context("primary", { "sgr.blink": cell("supported", { version: null }) }),
      [context("second", { "sgr.blink": cell("unsupported", { version: null, runId: "r2" }) })],
      ["sgr.blink"],
      sameFile,
    )
    expect(joined.cells["sgr.blink"]?.status).toBe("supported")
    expect(joined.cells["sgr.blink"]?.from.map((source) => source.context)).toEqual(["primary"])
  })

  it("counts one position per catalogue feature, never one per context", () => {
    const joined = joinContextCells(
      context("primary", { a: cell("supported"), b: cell("probe-todo"), c: undefined }),
      [context("second", { a: cell("supported"), b: cell("unsupported"), c: cell("supported") })],
      ["a", "b", "c"],
      sameFile,
    )
    expect(Object.values(joined.counts).reduce((sum, count) => sum + count, 0)).toBe(3)
    expect(joined.counts).toMatchObject({ supported: 1, unsupported: 1, "probe-todo": 1 })
    expect(joined.cells.c).toEqual({ status: "probe-todo", from: [], refused: [] })
  })
})

describe("the site's primary pick and join are independent of run arrival order", () => {
  // REV_OLD is an ancestor of REV_NEW; REV_SIDE shares no line with either.
  const REV_OLD = "1".repeat(40)
  const REV_NEW = "2".repeat(40)
  const REV_SIDE = "3".repeat(40)
  const history = {
    isAncestor: (ancestor: string, descendant: string): boolean =>
      ancestor === descendant || (ancestor === REV_OLD && descendant === REV_NEW),
  }
  const candidate = (key: string, measuredAt: string): ContextCandidate => ({
    key,
    kind: "term",
    terminalId: "terminal-app",
    os: "macos",
    permissions: null,
    sources: [{ runId: `${key}-run`, measuredAt, suiteId: SAME, suiteRelation: "older" }],
    states: {},
  })
  const runs: Partial<Record<string, LineageRun[]>> = {
    hosted: [{ runId: "hosted-run", version: "2.15", sourceRevision: REV_OLD }],
    owned: [{ runId: "owned-run", version: "2.15", sourceRevision: REV_NEW }],
  }
  const lineage = { runs: (c: ContextCandidate) => runs[c.key] ?? [], history }
  const facts: Record<string, ContextFacts> = {
    // `cursor.hide` joins (same entry hash, same file); `sgr.blink` is refused (entry hash differs).
    hosted: context("hosted", {
      "cursor.hide": cell("supported", { sourceRevision: REV_OLD, runId: "hosted-run" }),
      "sgr.blink": cell("supported", { sourceRevision: REV_OLD, entryHash: "old", runId: "hosted-run" }),
    }),
    owned: context("owned", {
      "cursor.hide": cell("probe-todo", { sourceRevision: REV_NEW, suite: OTHER, runId: "owned-run" }),
      "sgr.blink": cell("unsupported", { sourceRevision: REV_NEW, suite: OTHER, entryHash: "new", runId: "owned-run" }),
    }),
  }
  const site = (ids: string[], arrival: ContextCandidate[]) => {
    const picked = pickContextRun(arrival, lineage)
    if (!picked) throw new Error("no pick")
    const primary = facts[picked.run.key] as ContextFacts
    const others = arrival.filter((c) => c.key !== picked.run.key).map((c) => facts[c.key] as ContextFacts)
    return {
      primary: picked.run.key,
      selection: picked.selection,
      joined: joinContextCells(primary, others, ids, sameFile),
    }
  }
  // Owned measured last, then hosted measured last: wall-clock and list order both flip.
  const ownedLast = [candidate("hosted", "2026-11-11T00:00:00Z"), candidate("owned", "2026-11-12T00:00:00Z")]
  const hostedLast = [candidate("owned", "2026-11-10T00:00:00Z"), candidate("hosted", "2026-11-12T00:00:00Z")]

  it("gives identical output in both arrival orders when every row joins", () => {
    const a = site(["cursor.hide"], ownedLast)
    const b = site(["cursor.hide"], hostedLast)
    expect(a.primary).toBe("owned")
    expect(a.selection).toBe("app version, then source ancestry")
    expect(b).toEqual(a)
    expect(a.joined.cells["cursor.hide"]?.status).toBe("supported")
  })

  it("gives identical output in both arrival orders with a refused row, which shows the descendant run", () => {
    const a = site(["cursor.hide", "sgr.blink"], ownedLast)
    const b = site(["cursor.hide", "sgr.blink"], hostedLast)
    expect(b).toEqual(a)
    expect(a.joined.cells["sgr.blink"]).toMatchObject({
      status: "unsupported",
      primary: { context: "owned", runId: "owned-run" },
      refused: [{ context: "hosted", runId: "hosted-run" }],
    })
  })

  it("prefers the higher app version over a descendant source revision", () => {
    const newerApp: Partial<Record<string, LineageRun[]>> = {
      ...runs,
      hosted: [{ runId: "hosted-run", version: "2.16", sourceRevision: REV_OLD }],
    }
    const picked = pickContextRun(ownedLast, { runs: (c) => newerApp[c.key] ?? [], history })
    expect(picked?.run.key).toBe("hosted")
  })

  it("refuses by name when the two source revisions are unrelated", () => {
    const side: Partial<Record<string, LineageRun[]>> = {
      ...runs,
      hosted: [{ runId: "hosted-run", version: "2.15", sourceRevision: REV_SIDE }],
    }
    expect(() => pickContextRun(ownedLast, { runs: (c) => side[c.key] ?? [], history })).toThrow(
      /Contexts hosted \(3{40}\), owned \(2{40}\) measured app version 2\.15 from unrelated source revisions/,
    )
  })

  // @failure The site build stopped although only one setup had the newest version: its own runs came from two
  // unrelated source revisions, and nothing had to be ordered (#34529).
  it("needs no source order when one setup alone has the newest app version", () => {
    const own = [
      { runId: "a", version: "2.16", sourceRevision: REV_SIDE },
      { runId: "b", version: "2.16", sourceRevision: REV_NEW },
    ]
    const pick = (ownedVersion: string) => {
      const table: Partial<Record<string, LineageRun[]>> = {
        hosted: own,
        owned: [{ runId: "owned-run", version: ownedVersion, sourceRevision: REV_NEW }],
      }
      return pickContextRun(ownedLast, { runs: (c) => table[c.key] ?? [], history })
    }
    expect(pick("2.15")).toMatchObject({ run: { key: "hosted" }, selection: "app version, then source ancestry" })
    expect(() => pick("2.16")).toThrow(/Context hosted holds runs of app version 2\.16 from unrelated source revisions/)
  })

  // @failure A selected run could become the site's primary and the row would read as the whole suite,
  // because the lineage pick ordered by version and ancestry only.
  // @level l2 @consumer the site's per-(app, OS) primary pick, which never names a partial reading.
  it("never lets a selected run stand for the suite when a full run ties with it", () => {
    const partial = (key: string): ContextCandidate => {
      const built = candidate(key, "2026-11-12T00:00:00Z")
      return { ...built, sources: built.sources.map((source) => ({ ...source, partial: true })) }
    }
    // Both measure the same version from the same source tip, so only the partial flag separates them, and
    // the key order would otherwise put the selected run first.
    const sameTip: Partial<Record<string, LineageRun[]>> = {
      aaa: [{ runId: "aaa-run", version: "2.15", sourceRevision: REV_NEW }],
      zzz: [{ runId: "zzz-run", version: "2.15", sourceRevision: REV_NEW }],
    }
    const lineageForTip = { runs: (c: ContextCandidate) => sameTip[c.key] ?? [], history }
    expect(pickContextRun([partial("aaa"), candidate("zzz", "2026-11-11T00:00:00Z")], lineageForTip)).toMatchObject({
      run: { key: "zzz" },
      selection: "app version, then source ancestry",
    })
    // When the selected run is the only one standing, the reason says so instead of claiming the suite.
    expect(pickContextRun([partial("aaa")], lineageForTip)).toMatchObject({
      run: { key: "aaa" },
      selection: "latest partial selection",
    })
  })
})
