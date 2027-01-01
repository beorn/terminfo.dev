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
import type { InputMechanism } from "./input-fixture.ts"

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
    deaf?: boolean
    loseFirst?: boolean
    alwaysReports?: boolean
    covered?: string
    movesLost?: boolean
    appName?: string
    coveredMove?: string
    drag?: "whole" | "still" | "release only" | "beside" | "not posted"
  }) => {
    const drawnAt = faults.drawnAt ?? grid.origin
    const { reached, mechanism } = spy()
    let pointer = { x: 0, y: 0 }
    let reports = false
    let everyMove = false
    let heldMove = false
    const cellAt = ({ x, y }: { x: number; y: number }) =>
      `${Math.floor((x - drawnAt.x) / 7) + 1};${Math.floor((y - drawnAt.y) / 17) + 1}`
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
        geometry: async () => ({ x: 200, y: 100, width: 562, height: 455 }),
        moveTo: async (x, y) => {
          reached.push(`move:${x},${y}`)
          pointer = { x, y }
          if (!everyMove) return
          if (faults.coveredMove) throw new Error(faults.coveredMove)
          if (!faults.movesLost) arrived += `\x1b[<35;${cellAt(pointer)}M`
        },
        click: async (button) => {
          reached.push(`click:${button}`)
          if (faults.covered) throw new Error(faults.covered)
          if (lose) {
            lose = false
            return
          }
          if (faults.deaf || !(reports || faults.alwaysReports)) return
          arrived += `\x1b[<0;${cellAt(pointer)}M\x1b[<0;${cellAt(pointer)}m`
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
      prove: () =>
        run(
          {
            write: (text) => {
              if (text.includes("?1000h")) reports = true
              if (text.includes("?1000l")) reports = false
              if (text.includes("?1003h")) everyMove = true
              if (text.includes("?1003l")) everyMove = false
              if (text.includes("?1002h")) heldMove = true
              if (text.includes("?1002l")) heldMove = false
            },
            queryCursorPosition: async () => ({ row: 1, col: 1 }),
            readInjected: async (_pattern, _timeout, inject) => {
              arrived = ""
              await inject()
              return { match: null, reason: arrived ? "reply" : "timeout", raw: arrived, rawBase64: btoa(arrived) }
            },
          },
          grid,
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

  it("proves moves and drags on the alternate screen for Warp only, leaving other apps untouched (Piece 97)", async () => {
    for (const appName of ["warp", "iTerm2"] as const) {
      const writes: string[] = []
      let onAlt = false
      let reports = false
      let everyMove = false
      let arrived = ""
      let prove: Prove | undefined
      const cellAt = ({ x, y }: { x: number; y: number }) =>
        `${Math.floor((x - grid.origin.x) / 7) + 1};${Math.floor((y - grid.origin.y) / 17) + 1}`
      let pointer = { x: 400, y: 300 }
      const input = await createDarwinInput({
        appPid: 4242,
        appName,
        helperPath: undefined,
        keysOnly: true,
        windowId: 77,
        selfTest: async () => "z",
        pointer: (given) => (prove = given),
        mechanism: {
          focus: async () => {},
          key: async (text) => {
            arrived += text
          },
          geometry: async () => ({ x: 200, y: 100, width: 562, height: 455 }),
          moveTo: async (x, y) => {
            pointer = { x, y }
            // Warp only reports buttonless moves on the alternate screen.
            if (everyMove && (appName !== "warp" || onAlt)) arrived += `\x1b[<35;${cellAt(pointer)}M`
          },
          click: async () => {
            if (reports) arrived += `\x1b[<0;${cellAt(pointer)}M\x1b[<0;${cellAt(pointer)}m`
          },
          press: async () => {},
          release: async () => {},
          drag: async (from, to) => {
            const held = everyMove && (appName !== "warp" || onAlt) ? `\x1b[<32;${cellAt(to)}M` : ""
            arrived += `\x1b[<0;${cellAt(from)}M${held}\x1b[<0;${cellAt(to)}m`
          },
        },
      })
      const fact = await prove!(
        {
          write: (text) => {
            writes.push(text)
            if (text.includes("?1049h")) onAlt = true
            if (text.includes("?1049l")) onAlt = false
            if (text.includes("?1000h")) reports = true
            if (text.includes("?1000l")) reports = false
            if (text.includes("?1003h")) everyMove = true
            if (text.includes("?1003l")) everyMove = false
          },
          queryCursorPosition: async () => ({ row: 1, col: 1 }),
          readInjected: async (_pattern, _timeout, inject) => {
            arrived = ""
            await inject()
            return { match: null, reason: arrived ? "reply" : "timeout", raw: arrived, rawBase64: btoa(arrived) }
          },
        },
        grid,
      )
      expect(fact).toContain("moves proved:")
      expect(fact).toContain("drags proved:")
      expect(onAlt).toBe(false)
      await input.injectMove!(100, 100)
      await input.injectDrag!(1)
      if (appName === "warp") {
        expect(writes.join("")).toContain("\x1b[?1049h")
        expect(writes.join("")).toContain("\x1b[?1049l")
      } else {
        expect(writes.join("")).not.toContain("1049")
      }
    }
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
