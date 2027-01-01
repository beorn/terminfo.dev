/**
 * @failure A click that lands beside its target, or in a run that never proved one, is graded as the terminal's answer (#30723, @cto 3acd596a); a hosted Mac's keys-only input answers a pointer verb instead of refusing it, so a click the collector never made is graded as a terminal failure and the older result is lost (34313, #44175 A); or a permission the run does not hold is recorded as the terminal's behaviour (#30723).
 * @level l1
 * @consumer @hh/tent/tooling/44175-package-m
 * @testonly none: keysOnlyMechanism is production code on every hosted Mac input route
 */
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { POINTER_NOT_QUALIFIED } from "@terminfo/probe-defs"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  createDarwinInput,
  type DarwinInputOptions,
  keysOnlyMechanism,
  parseHelperAccess,
  POINTER_OVER_OTHER_WINDOW,
  viewportScrollRoute,
  WINDOW_SIZE_LOST,
} from "./darwin-input.ts"
import { uniqueRowShift, cropRows } from "./held-viewport.ts"
import type { InputMechanism, PointerGrid } from "./input-fixture.ts"

const spy = () => {
  const reached: string[] = []
  const mechanism: InputMechanism = {
    focus: async () => {
      reached.push("focus")
    },
    geometry: async () => {
      reached.push("geometry")
      return { x: 0, y: 0, width: 100, height: 40 }
    },
    moveTo: async () => {
      reached.push("moveTo")
    },
    click: async () => {
      reached.push("click")
    },
    press: async () => {
      reached.push("press")
    },
    release: async () => {
      reached.push("release")
    },
    key: async (keys) => {
      reached.push(`key:${keys}`)
    },
  }
  return { reached, mechanism }
}

describe("a hosted Mac's keys-only input (#44175 A)", () => {
  it("refuses a click with the qualified phrase and nothing reaches the mechanism", async () => {
    const { reached, mechanism } = spy()
    const keysOnly = keysOnlyMechanism(mechanism, () => true)
    await expect(keysOnly.click("left")).rejects.toThrow(/posts keys only/u)
    await expect(keysOnly.click("left")).rejects.toThrow(POINTER_NOT_QUALIFIED)
    expect(reached).toEqual([])
  })

  it("refuses every pointer verb the same way, so a refused click reads as not tested rather than wrong", async () => {
    const { reached, mechanism } = spy()
    const keysOnly = keysOnlyMechanism(mechanism, () => true)
    for (const refuse of [
      () => keysOnly.geometry(),
      () => keysOnly.moveTo(1, 2, { verifyPointer: true, dragged: false }),
      () => keysOnly.click("right"),
      () => keysOnly.press("left"),
      () => keysOnly.release("left"),
    ]) {
      await expect(refuse()).rejects.toThrow(POINTER_NOT_QUALIFIED)
    }
    expect(reached).toEqual([])
  })

  it("still posts a key, under the owned-host pre-delivery restriction", async () => {
    const delivered = spy()
    await keysOnlyMechanism(delivered.mechanism, () => true).key("a")
    expect(delivered.reached).toEqual(["key:a"])
    const held = spy()
    await expect(keysOnlyMechanism(held.mechanism, () => false).key("a")).rejects.toThrow(/owned host/u)
    expect(held.reached).toEqual([])
  })
})

describe("the permission the run inherited (#30723, @cpo/term item 2)", () => {
  const options = (readAccess: (() => Promise<string>) | undefined, selfTest: () => Promise<string | null>) => ({
    appPid: 4242,
    appName: "iTerm2",
    helperPath: undefined,
    keysOnly: true,
    windowId: 77,
    mechanism: spy().mechanism,
    selfTest,
    ...(readAccess === undefined ? {} : { readAccess }),
  })

  it("records what the helper reads, so a permission that is not ours is never read as the app's behaviour", async () => {
    const facts: string[] = []
    await createDarwinInput({
      ...options(
        async () => "accessibility=false post=true listen=true",
        async () => "z",
      ),
      report: (fact) => facts.push(fact),
    })
    expect(facts.join("\n")).toContain("helper reads accessibility=false post=true listen=true")
  })

  it("names that reading in the refusal when a posted key does not come back", async () => {
    await expect(
      createDarwinInput({
        ...options(
          async () => "accessibility=false post=false listen=false",
          async () => null,
        ),
        report: () => {},
      }),
    ).rejects.toThrow(/input not delivered to iTerm2[\s\S]*helper reads accessibility=false post=false listen=false/u)
  })

  it("refuses an access line it cannot read by name, instead of recording it as absent", () => {
    expect(parseHelperAccess("accessibility=false post=true listen=true")).toBe(
      "accessibility=false post=true listen=true",
    )
    expect(() => parseHelperAccess("Accessibility: disabled")).toThrow(/not "accessibility=<bool>/u)
  })
})

describe("clicks on a hosted Mac open only after this run proved one (#30723)", () => {
  type Prove = Parameters<NonNullable<DarwinInputOptions["pointer"]>>[0]
  const grid = { origin: { x: 1, y: 29 }, cell: { width: 7, height: 17 }, cols: 80, rows: 25 }

  /** A terminal whose text starts at `drawnAt`, reporting each click the way DECSET 1000 with 1006 does. */
  const hosted = async (faults: {
    drawnAt?: { x: number; y: number }
    /** Measured grid passed to `prove`; defaults to the suite's 80x24 fixture grid. */
    gridOverride?: PointerGrid
    /** Text origin on the second screen (Warp); defaults to `drawnAt`. */
    altDrawnAt?: { x: number; y: number }
    /** Extra shift applied ONLY to the second target click on the second screen (simulates non-uniform shift). */
    altSecondClickShift?: { cols: number; rows: number }
    /** Extra cell offset applied to moves on the second screen (tests the strict 1-cell limit after shift). */
    altMoveCellOffset?: { cols: number; rows: number }
    /** Drop click reports on the second screen. */
    altDeaf?: boolean
    /** CSI 18 t answers on normal and second screen (`[cols, rows]` or `null` for unanswered). */
    normalSize?: readonly [number, number] | null
    altSize?: readonly [number, number] | null
    deaf?: boolean
    loseFirst?: boolean
    alwaysReports?: boolean
    covered?: string
    movesLost?: boolean
    appName?: string
    coveredMove?: string
    drag?: "whole" | "still" | "release only" | "beside" | "not posted"
    /** What the position question brings right after the second screen was entered or left. */
    enter?: "missing" | "rejected"
    exit?: "missing" | "rejected"
    /** The first write holding these bytes on the second screen fails. */
    failAltWriteOf?: string
  }) => {
    const activeGrid = faults.gridOverride ?? grid
    const screens: ("enter" | "exit")[] = []
    const sizeQueries: ("normal" | "alt")[] = []
    let asked: "enter" | "exit" | undefined
    const drawnAt = faults.drawnAt ?? activeGrid.origin
    const altDrawnAt = faults.altDrawnAt ?? drawnAt
    const { reached, mechanism } = spy()
    let pointer = { x: 0, y: 0 }
    let reports = false
    let everyMove = false
    let heldMove = false
    let altClicks = 0
    const onAlt = () => screens.at(-1) === "enter"
    const cellCoords = ({ x, y }: { x: number; y: number }, extra = { cols: 0, rows: 0 }) => {
      const origin = onAlt() ? altDrawnAt : drawnAt
      const col = Math.floor((x - origin.x) / activeGrid.cell.width) + 1 + extra.cols
      const row = Math.floor((y - origin.y) / activeGrid.cell.height) + 1 + extra.rows
      return `${col};${row}`
    }
    const cellAt = (point: { x: number; y: number }, extra?: { cols: number; rows: number }) => cellCoords(point, extra)
    let arrived = ""
    let lose = faults.loseFirst ?? false
    let prove: Prove | undefined
    const input = await createDarwinInput({
      appPid: 4242,
      appName: faults.appName ?? "iTerm2",
      helperPath: undefined,
      keysOnly: true,
      windowId: 77,
      selfTest: async () => "z",
      pointer: (given) => (prove = given),
      mechanism: {
        ...mechanism,
        geometry: async () => ({
          x: 200,
          y: 100,
          width: Math.max(562, activeGrid.origin.x + activeGrid.cols * activeGrid.cell.width + 20),
          height: Math.max(455, activeGrid.origin.y + activeGrid.rows * activeGrid.cell.height + 20),
        }),
        moveTo: async (x, y) => {
          reached.push(`move:${x},${y}`)
          pointer = { x, y }
          if (!everyMove || (faults.appName === "warp" && !onAlt())) return
          if (faults.coveredMove) throw new Error(faults.coveredMove)
          if (!faults.movesLost) arrived += `\x1b[<35;${cellAt(pointer, onAlt() ? faults.altMoveCellOffset : undefined)}M`
        },
        click: async (button) => {
          reached.push(`click:${button}`)
          if (faults.covered) throw new Error(faults.covered)
          if (lose) {
            lose = false
            return
          }
          if (faults.deaf || (onAlt() && faults.altDeaf) || !(reports || faults.alwaysReports)) return
          const extra = onAlt() && ++altClicks === 2 ? faults.altSecondClickShift : undefined
          arrived += `\x1b[<0;${cellAt(pointer, extra)}M\x1b[<0;${cellAt(pointer, extra)}m`
        },
        key: async (keys) => {
          reached.push(`key:${keys}`)
          arrived += keys
        },
        ...(faults.drag && {
          drag: async (from, to) => {
            reached.push(`drag:${from.x}-${to.x}`)
            if (faults.drag === "not posted")
              throw new Error("the window server reports no window accepts a mouse event")
            const start = cellAt(from)
            const end =
              faults.drag === "still" ? start : cellAt(faults.drag === "beside" ? { ...to, x: to.x + 30 } : to)
            const held = faults.drag === "release only" || !(everyMove || heldMove) ? "" : `\x1b[<32;${end}M`
            arrived += `\x1b[<0;${start}M${held}\x1b[<0;${end}m`
          },
        }),
      },
    })
    if (!prove) throw new Error("the install handed out no proof")
    const run = prove
    return {
      input,
      reached,
      screens,
      sizeQueries,
      altClicks: () => altClicks,
      prove: () =>
        run(
          {
            write: (text) => {
              if (onAlt() && faults.failAltWriteOf && text.includes(faults.failAltWriteOf)) {
                throw new Error("the writer is closed")
              }
              if (text.includes("?1000h")) reports = true
              if (text.includes("?1000l")) reports = false
              if (text.includes("?1003h")) everyMove = true
              if (text.includes("?1003l")) everyMove = false
              if (text.includes("?1002h")) heldMove = true
              if (text.includes("?1002l")) heldMove = false
              if (/\?1049[hl]/u.test(text)) screens.push((asked = text.includes("h") ? "enter" : "exit"))
            },
            queryCursorPosition: async () => {
              const fault = asked && faults[asked]
              asked = undefined
              if (fault === "rejected") throw new Error("the reader is closed")
              return fault ? null : { row: 1, col: 1 }
            },
            query: async (seq, pattern) => {
              if (seq !== "\x1b[18t") return null
              const screen = onAlt() ? "alt" : "normal"
              sizeQueries.push(screen)
              const size =
                screen === "alt"
                  ? faults.altSize === undefined
                    ? [activeGrid.cols, activeGrid.rows]
                    : faults.altSize
                  : faults.normalSize === undefined
                    ? [activeGrid.cols, activeGrid.rows]
                    : faults.normalSize
              return size ? pattern.exec(`\x1b[8;${size[1]};${size[0]}t`) : null
            },
            readInjected: async (_pattern, _timeout, inject) => {
              arrived = ""
              await inject()
              return { match: null, reason: arrived ? "reply" : "timeout", raw: arrived, rawBase64: btoa(arrived) }
            },
          },
          activeGrid,
        ),
    }
  }

  it("refuses a click before the proof and posts it after, and a drag stays refused", async () => {
    const mac = await hosted({})
    await expect(mac.input.injectClick(1)).rejects.toThrow(POINTER_NOT_QUALIFIED)
    expect(mac.reached.filter((verb) => verb.startsWith("click"))).toEqual([])
    const fact = await mac.prove()
    expect(fact).toContain("a click at 400,300 aimed at cell 58,16 arrived in cell 58,16")
    expect(fact).toContain("a click at 137,139 aimed at cell 20,7 arrived in cell 20,7")
    expect(fact).toContain("moves proved: a move at 137,139 aimed at cell 20,7 arrived in cell 20,7")
    await mac.input.injectMove!(50, 60)
    expect(mac.reached.at(-1)).toBe("move:50,60")
    await mac.input.injectClick(1)
    await mac.input.injectClick(4)
    expect(mac.reached.filter((verb) => verb.startsWith("click")).slice(-2)).toEqual(["click:1", "click:4"])
    await expect(mac.input.injectDrag!(1)).rejects.toThrow(POINTER_NOT_QUALIFIED)
    expect(mac.reached).not.toContain("press")
  })

  it("aims below macOS's question about local networks in iTerm2, with every click, drag and proof", async () => {
    const mac = await hosted({ appName: "iterm2", drag: "whole" })
    const fact = await mac.prove()
    expect(fact).toContain("a click at 400,400 aimed at cell 58,22 arrived in cell 58,22")
    expect(fact).toContain(
      "drags proved: a press at 400,400 aimed at cell 58,22 arrived in cell 58,22; its release at 450,400",
    )
    await mac.input.injectClick(1)
    await mac.input.injectDrag!(1)
    expect(fact).toContain("a click at 141,247 aimed at cell 21,13 arrived in cell 21,13")
    // The window's corner stood at 250,143 of the screen in the three runs the question stopped (52816228092,
    // 52822861469, 52844030346); the question covered 382,118 to 642,352 of the screen.
    const points = mac.reached.flatMap((verb) => /^move:(\d+),(\d+)$/.exec(verb) ?? [])
    const under = ([, x, y]: RegExpExecArray) => +x! >= 382 - 250 && +x! <= 642 - 250 && +y! <= 352 - 143
    expect(mac.reached.map((verb) => /^move:(\d+),(\d+)$/.exec(verb)).filter((move) => move && under(move))).toEqual([])
    expect(points.length).toBeGreaterThan(8)
  })

  it.each([
    ["lands two rows below its target", { drawnAt: { x: 1, y: -6 } }, /aimed at cell 58,16 arrived in cell 58,19/u],
    ["never arrives", { deaf: true }, /came back as nothing/u],
    ["arrives with mouse reports off", { alwaysReports: true }, /with mouse reports off/u],
  ])("keeps every click refused when one %s", async (_name, faults, reason) => {
    const mac = await hosted(faults)
    expect(await mac.prove()).toMatch(reason)
    const posted = mac.reached.length
    await expect(mac.input.injectClick(1)).rejects.toThrow(POINTER_NOT_QUALIFIED)
    await expect(mac.input.injectClick(1)).rejects.toThrow(reason)
    expect(mac.reached.slice(posted).filter((verb) => verb.startsWith("click"))).toEqual([])
  })

  it("tries again when the first click after the start brings nothing", async () => {
    expect(await (await hosted({ loseFirst: true })).prove()).toMatch(/^clicks proved/u)
  })

  it("opens clicks and keeps moves refused when only the moves get lost", async () => {
    const mac = await hosted({ movesLost: true })
    expect(await mac.prove()).toMatch(
      /^clicks proved: .*moves refused: a move to 137,139 and the key a came back as "a"; drags refused: /u,
    )
    await mac.input.injectClick(1)
    const posted = mac.reached.length
    await expect(mac.input.injectMove!(50, 60)).rejects.toThrow(POINTER_NOT_QUALIFIED)
    expect(mac.reached.slice(posted)).toEqual([])
  })

  beforeEach(() => {
    // Half a second lies between two presses, so that they are no double click.
    vi.useFakeTimers()
    vi.setTimerTickMode("nextTimerAsync")
  })
  afterEach(() => vi.useRealTimers())

  it("opens a drag in one post once this run saw one arrive", async () => {
    const mac = await hosted({ drag: "whole" })
    await expect(mac.input.injectDrag!(1)).rejects.toThrow(POINTER_NOT_QUALIFIED)
    expect(await mac.prove()).toContain(
      "drags proved: a press at 400,300 aimed at cell 58,16 arrived in cell 58,16; its release at 450,300 aimed at cell 65,16 arrived in cell 65,16",
    )
    await mac.input.injectDrag!(1)
    expect(mac.reached.filter((verb) => verb.startsWith("drag"))).toEqual(["drag:400-450", "drag:400-425"])
  })

  it.each([
    ["still", /drag began and ended in column 58/u],
    ["release only", /drags refused: a drag from 400,300 to 450,300 came back as /u],
    ["beside", /drags refused: its release at 450,300/u],
    ["not posted", /drags refused: the window server reports no window accepts/u],
  ] as const)("keeps drags refused when the proof shows one that is %s", async (drag, reason) => {
    const mac = await hosted({ drag })
    expect(await mac.prove()).toMatch(reason)
    await expect(mac.input.injectDrag!(1)).rejects.toThrow(POINTER_NOT_QUALIFIED)
  })

  it("refuses clicks when the helper finds no receiver", async () => {
    const mac = await hosted({
      covered: "the window server reports no window accepts a mouse event at point 650.0,443.0",
    })
    expect(await mac.prove()).toMatch(/^clicks refused: the window server reports no window accepts/u)
  })

  // The four sentences native/darwin-input/main.swift prints when another window would get the click.
  const covered = [
    "the mouse-down hit test at point 600,400 names window 9, which the on-screen list does not carry, so its owner cannot be proved; refusing the mouse click",
    "point 600,400 hit-tests to window 9 owned by pid 1 at layer 0, not the run's own window 77 of pid 4242; refusing the mouse click",
    "the hit test names window 77 while the front-to-back rectangle walk names window 9 owned by pid 1 at layer 25; the two readings disagree at point 600,400, so the receiver is not proved; refusing the mouse click",
    "the accessibility layer at point 600,400 names window 300,200 420x180 of pid 9, not the run's own window 77 of pid 4242, although window 6 owned by pid 345 at layer 20 lists it in its bounds; refusing the mouse click",
  ]
  it.each(covered)("ends the run when another window lies over the pointer: %s", async (sentence) => {
    await expect((await hosted({ covered: sentence })).prove()).rejects.toThrow(POINTER_OVER_OTHER_WINDOW)
    await expect((await hosted({ coveredMove: sentence })).prove()).rejects.toThrow(POINTER_OVER_OTHER_WINDOW)
  })

  it("proves Warp's moves and drag on the second screen, and no other app's", async () => {
    const warp = await hosted({ appName: "warp", drag: "whole" })
    const fact = await warp.prove()
    expect(fact).toMatch(/second-screen CSI 18 t 80x25 \(normal 80x25\).*shift \+0 cols, \+0 rows.*moves proved: .*drags proved: /u)
    expect(warp.screens).toEqual(["enter", "exit"])
    expect(warp.sizeQueries).toEqual(["normal", "alt"])
    await warp.input.injectMove!(50, 60)
    const other = await hosted({ drag: "whole" })
    await other.prove()
    expect(other.screens).toEqual([])
    expect(other.sizeQueries).toEqual([])
  })

  it("Piece 98 #3: measures Warp's +2 cols, +1 row second-screen shift (ops-53086335801 values), records both CSI 18 t sizes, and proves moves and drags against the shifted origin", async () => {
    // Exact geometry from ops-53086335801: origin=(17,46), cell=(8,16), 123x39; clicks (400,300)->48,16 and (757,518)->93,30
    // on normal screen, shifting to 50,17 and 95,31 (+2 cols, +1 row, origin=(1,30)) on Warp's second screen.
    const warpGrid: PointerGrid = { origin: { x: 17, y: 46 }, cell: { width: 8, height: 16 }, cols: 123, rows: 39 }
    const warp = await hosted({
      appName: "warp",
      drag: "whole",
      gridOverride: warpGrid,
      altDrawnAt: { x: 1, y: 30 },
      normalSize: [123, 39],
      altSize: [125, 40],
    })
    const fact = await warp.prove()
    expect(fact).toContain("a click at 400,300 aimed at cell 48,16 arrived in cell 48,16")
    expect(fact).toContain("a click at 757,518 aimed at cell 93,30 arrived in cell 93,30")
    expect(fact).toContain("second-screen CSI 18 t 125x40 (normal 123x39)")
    expect(fact).toContain("shift +2 cols, +1 rows (origin 1,30 from 17,46; 400,300 48,16->50,17; 757,518 93,30->95,31)")
    expect(fact).toContain("moves proved: a move at 757,518 aimed at cell 95,31 arrived in cell 95,31")
    expect(fact).toContain("drags proved: a press at 400,300 aimed at cell 50,17 arrived in cell 50,17")
    expect(warp.screens).toEqual(["enter", "exit"])
    expect(warp.sizeQueries).toEqual(["normal", "alt"])
    await warp.input.injectMove!(50, 60)
    await warp.input.injectDrag!(1)
  })

  it.each([
    [
      "different shifts between the two clicks",
      { altDrawnAt: { x: 1, y: 30 }, altSecondClickShift: { cols: -1, rows: 0 } },
      /second-screen shifts disagreed/u,
    ],
    [
      "shift exceeds 3 cells",
      { altDrawnAt: { x: -15, y: 30 } },
      /exceeds 3 cells/u,
    ],
    [
      "no click report on second screen",
      { altDeaf: true },
      /second-screen click at 400,300 came back as nothing/u,
    ],
  ])("Piece 98 #3: refuses Warp moves and drags when %s while keeping normal clicks proved", async (_name, extra, reason) => {
    const warpGrid: PointerGrid = { origin: { x: 17, y: 46 }, cell: { width: 8, height: 16 }, cols: 123, rows: 39 }
    const warp = await hosted({ appName: "warp", drag: "whole", gridOverride: warpGrid, ...extra })
    const fact = await warp.prove()
    expect(fact).toMatch(/^clicks proved: /u)
    expect(fact).toMatch(reason)
    expect(fact).toContain("moves refused:")
    expect(fact).toContain("drags refused:")
    expect(warp.screens).toEqual(["enter", "exit"])
    await warp.input.injectClick(1)
    await expect(warp.input.injectMove!(50, 60)).rejects.toThrow(POINTER_NOT_QUALIFIED)
    await expect(warp.input.injectDrag!(1)).rejects.toThrow(POINTER_NOT_QUALIFIED)
  })

  it("Piece 98 #3: keeps the strict 1-cell move limit after applying the measured second-screen shift", async () => {
    const warpGrid: PointerGrid = { origin: { x: 17, y: 46 }, cell: { width: 8, height: 16 }, cols: 123, rows: 39 }
    const warp = await hosted({
      appName: "warp",
      drag: "whole",
      gridOverride: warpGrid,
      altDrawnAt: { x: 1, y: 30 },
      altMoveCellOffset: { cols: 2, rows: 0 },
    })
    const fact = await warp.prove()
    expect(fact).toContain("shift +2 cols, +1 rows")
    expect(fact).toContain("moves refused: a move at 757,518 aimed at cell 95,31 arrived in cell 97,31")
    await expect(warp.input.injectMove!(50, 60)).rejects.toThrow(POINTER_NOT_QUALIFIED)
  })

  it.each(["missing", "rejected"] as const)("leaves the second screen when its first reply is %s", async (enter) => {
    const mac = await hosted({ appName: "warp", drag: "whole", enter })
    expect(await mac.prove()).toMatch(/^clicks refused: /u)
    expect(mac.screens).toEqual(["enter", "exit"])
    await expect(mac.input.injectMove!(50, 60)).rejects.toThrow(POINTER_NOT_QUALIFIED)
  })

  it.each(["missing", "rejected"] as const)("ends the run when the reply after the second screen is %s", async (exit) => {
    for (const enter of [undefined, "missing"] as const) {
      const mac = await hosted({ appName: "warp", drag: "whole", enter, exit })
      await expect(mac.prove()).rejects.toMatchObject({ name: "MutationRestoreRefused" })
      expect(mac.screens).toEqual(["enter", "exit"])
    }
  })

  it.each(["?1049l", "?1006l\x1b[?1000l", "?1006l\x1b[?1003l"])(
    "ends the run when %j can't be written on the second screen",
    async (failAltWriteOf) => {
      const mac = await hosted({ appName: "warp", drag: "whole", failAltWriteOf })
      await expect(mac.prove()).rejects.toMatchObject({ name: "MutationRestoreRefused" })
    },
  )

  const warpGrid: PointerGrid = { origin: { x: 17, y: 46 }, cell: { width: 8, height: 16 }, cols: 123, rows: 39 }
  it.each([
    { altSize: null, why: "didn't say how large it is" },
    { altSize: [1, 1] as const, why: "the measured text grid of 1x1 cells" },
    // Large enough for two points of its own, but not for the far one that would really be clicked (cell 93,30).
    { altSize: [85, 27] as const, why: "757,518, lies outside the measured text grid of 85x27 cells" },
  ])("clicks nothing on a second screen: %j", async ({ altSize, why }) => {
    const mac = await hosted({ appName: "warp", drag: "whole", gridOverride: warpGrid, altSize })
    const fact = await mac.prove()
    expect(fact).toContain("moves refused:")
    expect(fact).toContain("drags refused:")
    expect(fact).toContain(why)
    expect(mac.altClicks()).toBe(0)
    expect(mac.screens).toEqual(["enter", "exit"])
  })
})

describe("window size and window switching on a hosted Mac (#34529, @cto 1fefd874)", () => {
  const folder = mkdtempSync(join(tmpdir(), "darwin-helper-"))
  const announced: { width: number; height: number }[] = []
  afterEach(() => rmSync(join(folder, "calls"), { force: true }))

  /** A stand-in for the built helper: `resize` and `away` are the shell lines given, every other call answers. */
  const helped = async (lines: { resize?: string; away?: string }, appName = "iTerm2") => {
    const helperPath = join(folder, "helper")
    const script = [
      "#!/bin/sh",
      `echo "$@" >> "${folder}/calls"`,
      'case "$1" in',
      '  windows) echo \'[{"id":77,"x":0,"y":0,"width":560,"height":425}]\' ;;',
      `  resize) ${lines.resize ?? "exit 1"} ;;`,
      `  away) ${lines.away ?? "exit 1"} ;;`,
      "  *) echo ok ;;",
      "esac",
    ]
    writeFileSync(helperPath, script.join("\n"))
    chmodSync(helperPath, 0o755)
    return createDarwinInput({
      appPid: 4242,
      appName,
      helperPath,
      keysOnly: true,
      windowId: 77,
      readAccess: async () => "accessibility=true post=true listen=true",
      selfTest: async () => "z",
      pointer: () => {},
      resized: (size) => announced.push(size),
    })
  }
  const calls = () => readFileSync(join(folder, "calls"), "utf8")
  const sizes = (before: string, after: string) => {
    const size = (text: string) => `{"width":${text.split("x")[0]},"height":${text.split("x")[1]}}`
    return `echo '{"before":${size(before)},"after":${size(after)}}'`
  }

  it("answers a new size with the old one and puts exactly that back", async () => {
    const input = await helped({
      resize: `if [ "$4" = 1400 ]; then ${sizes("560x425", "1397x595")}; else ${sizes("1397x595", "560x425")}; fi`,
    })
    const old = await input.resizeWindow!(1400, 600)
    expect(old).toEqual({ width: 560, height: 425 })
    await input.resizeWindow!(old.width, old.height)
    expect(announced).toEqual([
      { width: 1397, height: 595 },
      { width: 560, height: 425 },
    ])
    expect(calls()).toContain("resize 4242 77 1400 600\nresize 4242 77 560 425\n")
  })

  it.each([
    ["it settles on another size", sizes("1397x595", "553x425")],
    ["the helper refuses", "echo the window is gone >&2; exit 1"],
  ])("ends the run when the old size does not come back: %s", async (_name, back) => {
    const input = await helped({
      resize: `if [ "$4" = 1400 ]; then ${sizes("560x425", "1397x595")}; else ${back}; fi`,
    })
    const old = await input.resizeWindow!(1400, 600)
    await expect(input.resizeWindow!(old.width, old.height)).rejects.toThrow(WINDOW_SIZE_LOST)
  })

  it("hides the side bar only in cmux, with cmux's own key", async () => {
    expect((await helped({})).toggleSideBar).toBeUndefined()
    const input = await helped({}, "cmux")
    rmSync(join(folder, "calls"), { force: true })
    await input.toggleSideBar!()
    const keys = calls()
      .split("\n")
      .filter((line) => line.startsWith("key"))
    expect(keys).toHaveLength(1)
    expect(keys[0]).toMatch(/cmd|command/iu)
  })

  it("leaves a refused new size to the test when the window kept its old one", async () => {
    const input = await helped({ resize: "echo no such right >&2; exit 1" })
    const refused = input.resizeWindow!(1400, 600)
    await expect(refused).rejects.toThrow(/no such right/u)
    await expect(refused).rejects.not.toThrow(WINDOW_SIZE_LOST)
  })

  const answering = (front: string, back = "echo back frontmost=true front-window=true key=true pid=4242 window=77") =>
    `echo front=${front} helper=900; while read -r line; do echo front=${front} helper=900; done; ${back}`

  it("names the three windows that were in front, each as read, and lets work look in between", async () => {
    const seen: string[] = []
    const input = await helped({ away: answering("900") })
    const trip = await input.focusRoundTrip!(async (front) => {
      seen.push(await front())
    })
    expect(seen).toEqual(["900"])
    expect(trip).toEqual({ ownedWindowId: "77", helperWindowId: "900", focusedWindowIds: ["77", "900", "77"] })
  })

  it.each([
    ["the helper's window never came to the front", answering("77"), /window 77 is in front, not the helper's 900/u],
    [
      "the run's window did not come back",
      answering("900", "echo not the key window >&2; exit 1"),
      /not the key window/u,
    ],
    ["the helper refuses at once", "echo Accessibility is missing >&2; exit 1", /Accessibility is missing/u],
  ])("is no round trip when %s", async (_name, away, reason) => {
    await expect((await helped({ away })).focusRoundTrip!()).rejects.toThrow(reason)
  })
})

describe("reading a scrolled view", () => {
  it("empties the history with the program's own key, after the steps before it", async () => {
    const posted: string[] = []
    const keys = { pageUp: "up", pageDown: "down", top: "top", bottom: "bottom" }
    const input = { injectKey: async (key: string) => void posted.push(key) }
    const route = viewportScrollRoute({ route: "r", keys, clearHistory: "cmd+shift+k" }, { input })
    const up = route.press("pageUp")
    await route.clearHistory!()
    await up
    expect(posted).toEqual(["up", "cmd+shift+k"])
    expect(viewportScrollRoute({ route: "r", keys }, { input }).clearHistory).toBeUndefined()
  })

  it("matches rows although the window's rounded corner cuts into the last one", () => {
    const [cols, rows] = [6, 4]
    /** One pixel per cell; the lower left pixel is half clear, as under a rounded corner. */
    const picture = (first: number) => {
      const rgba = new Uint8Array(cols * rows * 4).fill(255)
      for (let row = 0; row < rows; row++) rgba[(row * cols + 3) * 4] = first + row
      rgba[(rows - 1) * cols * 4 + 3] = 164
      return { rgba, width: cols, height: rows }
    }
    const grid = { origin: { x: 0, y: 0 }, cell: { width: 1, height: 1 }, cols, rows, window: "w" }
    const cut = (first: number) => cropRows(picture(first), grid).rows
    expect(uniqueRowShift(cut(12), cut(10))).toBe(2)
    expect(uniqueRowShift(cut(12), cut(30))).toContain("0 whole-row shifts")
  })
})
