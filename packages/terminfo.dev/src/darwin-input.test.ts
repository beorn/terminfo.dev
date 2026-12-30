/**
 * @failure A click that lands beside its target, or in a run that never proved one, is graded as the terminal's answer (#30723, @cto 3acd596a); a hosted Mac's keys-only input answers a pointer verb instead of refusing it, so a click the collector never made is graded as a terminal failure and the older result is lost (34313, #44175 A); or a permission the run does not hold is recorded as the terminal's behaviour (#30723).
 * @level l1
 * @consumer @hh/tent/tooling/44175-package-m
 * @testonly none: keysOnlyMechanism is production code on every hosted Mac input route
 */
import { POINTER_NOT_QUALIFIED } from "@terminfo/probe-defs"
import { describe, expect, it } from "vitest"
import {
  createDarwinInput,
  type DarwinInputOptions,
  keysOnlyMechanism,
  parseHelperAccess,
  POINTER_OVER_OTHER_WINDOW,
} from "./darwin-input.ts"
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
    covered?: boolean
  }) => {
    const drawnAt = faults.drawnAt ?? grid.origin
    const { reached, mechanism } = spy()
    let pointer = { x: 0, y: 0 }
    let reports = false
    let arrived = ""
    let lose = faults.loseFirst ?? false
    let prove: Prove | undefined
    const input = await createDarwinInput({
      appPid: 4242,
      appName: "iTerm2",
      helperPath: undefined,
      keysOnly: true,
      windowId: 77,
      selfTest: async () => "z",
      pointer: (given) => (prove = given),
      mechanism: {
        ...mechanism,
        geometry: async () => ({ x: 200, y: 100, width: 562, height: 455 }),
        moveTo: async (x, y) => {
          pointer = { x, y }
        },
        click: async (button) => {
          reached.push(`click:${button}`)
          if (faults.covered) throw new Error("point 600,400 hit-tests to window 9 owned by pid 1, not the run's own")
          if (lose) {
            lose = false
            return
          }
          if (faults.deaf || !(reports || faults.alwaysReports)) return
          const column = Math.floor((pointer.x - drawnAt.x) / 7) + 1
          const row = Math.floor((pointer.y - drawnAt.y) / 17) + 1
          arrived += `\x1b[<0;${column};${row}M\x1b[<0;${column};${row}m`
        },
        key: async (keys) => {
          arrived += keys
        },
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
    await mac.input.injectClick(1)
    await mac.input.injectClick(4)
    expect(mac.reached.filter((verb) => verb.startsWith("click")).slice(-2)).toEqual(["click:1", "click:4"])
    await expect(mac.input.injectDrag!(1)).rejects.toThrow(POINTER_NOT_QUALIFIED)
    expect(mac.reached).not.toContain("press")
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

  it("ends the run when another window lies over the pointer", async () => {
    await expect((await hosted({ covered: true })).prove()).rejects.toThrow(POINTER_OVER_OTHER_WINDOW)
  })
})
