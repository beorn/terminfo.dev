/**
 * @failure A hosted Mac's keys-only input answers a pointer verb instead of refusing it, so a click the collector never made is graded as a terminal failure and the older result is lost (34313, #44175 A); or a permission the run does not hold is recorded as the terminal's behaviour (#30723).
 * @level l1
 * @consumer @hh/tent/tooling/44175-package-m
 * @testonly none: keysOnlyMechanism is production code on every hosted Mac input route
 */
import { POINTER_NOT_QUALIFIED } from "@terminfo/probe-defs"
import { describe, expect, it } from "vitest"
import { createDarwinInput, keysOnlyMechanism, parseHelperAccess } from "./darwin-input.ts"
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
