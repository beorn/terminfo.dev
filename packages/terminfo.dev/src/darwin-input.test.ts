/**
 * @failure A hosted Mac's keys-only input answers a pointer verb instead of refusing it, so a click the collector never made is graded as a terminal failure and the older result is lost (34313, #44175 A).
 * @level l1
 * @consumer @hh/tent/tooling/44175-package-m
 * @testonly none: keysOnlyMechanism is production code on every hosted Mac input route
 */
import { POINTER_NOT_QUALIFIED } from "@terminfo/probe-defs"
import { describe, expect, it } from "vitest"
import {
  accessibilityRow,
  appBundleFromExecutable,
  grantHostedAppAccessibility,
  grantHostedAppAccessibilityIfEnabled,
  hostedAccessibilityGrantEnabled,
  keysOnlyMechanism,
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

describe("a hosted Mac's one Accessibility grant (#30723)", () => {
  const requirement = 'cdhash H"0123456789abcdef0123456789abcdef01234567"'
  const printed = `# designated => ${requirement}\n`
  const bundle = "/Applications/iTerm.app"
  const helperPath = "/tmp/darwin-input-helper"
  // The row the runner image's own rows carry: the client, its type, and the compiled requirement.
  const rowFor = (client: string, clientType: 0 | 1) =>
    `'kTCCServiceAccessibility','${client}',${clientType},2,4,1,X'abcd',NULL,0,'UNUSED',NULL,0,1700000000,` +
    "NULL,NULL,'UNUSED',1700000000"

  /** The reads the collector makes, answered as the machine would: the app's id, its requirement, and the helper. */
  const machine = (reads: { access?: string | string[]; identifier?: string; signed?: string }) => {
    return (argv: readonly string[]): string => {
      if (argv[0] === helperPath) {
        const queue = reads.access ?? "accessibility=false post=true listen=true\n"
        return Array.isArray(queue) ? (queue.shift() ?? "") : queue
      }
      if (argv[0] === "/usr/bin/defaults") return `${reads.identifier ?? "com.googlecode.iterm2"}\n`
      if (argv.includes("--display")) return reads.signed ?? printed
      if (argv.some((one) => one.startsWith("SELECT"))) return "2\n"
      return ""
    }
  }

  it("writes the row the runner image's own rows carry, with the client type the client needs", () => {
    // A bundle id is client type 0; a path is type 1. The app's row must name the bundle id, or it names nothing.
    expect(accessibilityRow("com.googlecode.iterm2", 0, "abcd", 1_700_000_000)).toBe(rowFor("com.googlecode.iterm2", 0))
    expect(accessibilityRow("/tmp/helper", 1, "abcd", 1_700_000_000)).toBe(rowFor("/tmp/helper", 1))
  })

  it("writes nothing without the two runner variables, and infers them from nothing else", () => {
    expect(hostedAccessibilityGrantEnabled({})).toBe(false)
    expect(hostedAccessibilityGrantEnabled({ RUNNER_ENVIRONMENT: "github-hosted" })).toBe(false)
    expect(hostedAccessibilityGrantEnabled({ GITHUB_ACTIONS: "true" })).toBe(false)
    // An owned Mac, a self-hosted runner and a Codimac answer something else -- or answer nothing at all.
    expect(hostedAccessibilityGrantEnabled({ RUNNER_ENVIRONMENT: "self-hosted", GITHUB_ACTIONS: "true" })).toBe(false)
    expect(hostedAccessibilityGrantEnabled({ RUNNER_ENVIRONMENT: "github-hosted", GITHUB_ACTIONS: "1" })).toBe(false)
    expect(hostedAccessibilityGrantEnabled({ RUNNER_ENVIRONMENT: "github-hosted", GITHUB_ACTIONS: "True" })).toBe(false)
    expect(hostedAccessibilityGrantEnabled({ RUNNER_ENVIRONMENT: "github-hosted", GITHUB_ACTIONS: "true" })).toBe(true)
  })

  it("derives the app's bundle from the executable the receipt launched", () => {
    expect(appBundleFromExecutable("/Applications/iTerm.app/Contents/MacOS/iTerm2")).toBe("/Applications/iTerm.app")
    expect(appBundleFromExecutable("/Applications/Visual Studio Code.app/Contents/MacOS/Electron")).toBe(
      "/Applications/Visual Studio Code.app",
    )
    // Not a bundle: nothing to name, and the caller records that instead of writing a row.
    expect(appBundleFromExecutable("/opt/homebrew/bin/alacritty")).toBeUndefined()
  })

  it("writes nothing at all when the helper already reads true, and records that it was already true", () => {
    const calls: string[][] = []
    const run = machine({ access: "accessibility=true post=true listen=true\n" })
    const evidence = grantHostedAppAccessibility({
      appBundlePath: bundle,
      helperPath,
      run: (argv) => {
        calls.push([...argv])
        return run(argv)
      },
      csreqHex: () => "abcd",
      databases: [{ db: "/user/TCC.db", sudo: false }],
    })
    expect(evidence).toEqual({
      granted: false,
      identifier: "",
      bundlePath: bundle,
      requirement: "",
      csreqBytes: 0,
      databases: [],
      accessBefore: "accessibility=true post=true listen=true",
    })
    // One read of the helper and nothing else: no codesign, no defaults, no sqlite.
    expect(calls).toEqual([[helperPath, "access"]])
  })

  it("names the app, reads its requirement from the bundle, and proves the row reached the helper", () => {
    const calls: string[][] = []
    const access = ["accessibility=false post=true listen=true\n", "accessibility=true post=true listen=true\n"]
    const evidence = grantHostedAppAccessibility({
      appBundlePath: bundle,
      helperPath,
      run: (argv) => {
        calls.push([...argv])
        return machine({ access })(argv)
      },
      csreqHex: () => "abcd",
      databases: [
        { db: "/Library/Application Support/com.apple.TCC/TCC.db", sudo: true },
        { db: "/user/TCC.db", sudo: false },
      ],
      now: 1_700_000_000,
    })
    expect(evidence).toEqual({
      granted: true,
      identifier: "com.googlecode.iterm2",
      bundlePath: bundle,
      requirement,
      csreqBytes: 2,
      databases: ["/Library/Application Support/com.apple.TCC/TCC.db", "/user/TCC.db"],
      accessBefore: "accessibility=false post=true listen=true",
    })
    // The bundle id is read from the bundle's own Info.plist and the requirement from the bundle's own signature.
    expect(calls).toContainEqual([
      "/usr/bin/defaults",
      "read",
      "/Applications/iTerm.app/Contents/Info",
      "CFBundleIdentifier",
    ])
    expect(calls).toContainEqual(["/usr/bin/codesign", "--display", "-r-", bundle])
    // sudo can never stop to ask for a password inside a hosted job, so the system write carries -n.
    const systemWrite = calls.find((one) => one[0] === "/usr/bin/sudo")
    expect(systemWrite?.slice(0, 4)).toEqual([
      "/usr/bin/sudo",
      "-n",
      "/usr/bin/sqlite3",
      "/Library/Application Support/com.apple.TCC/TCC.db",
    ])
    expect(systemWrite?.[4]).toContain(`INSERT OR REPLACE INTO access VALUES(${rowFor("com.googlecode.iterm2", 0)})`)
    expect(
      calls.some((one) =>
        one[4]?.includes("WHERE service='kTCCServiceAccessibility' AND client='com.googlecode.iterm2'"),
      ),
    ).toBe(true)
    // The last read is the helper's own, after the row: that is the only proof the row reached it.
    expect(calls.at(-1)).toEqual([helperPath, "access"])
    // The helper is never re-signed for its own row: the row names the app now (@cto 2cbd8483).
    expect(calls.some((one) => one[0] === "/usr/bin/codesign" && one.includes("--force"))).toBe(false)
  })

  it("refuses by name when the row does not read back, instead of collecting a run whose keys all refuse", () => {
    const run = (argv: readonly string[]): string =>
      argv.some((one) => one.startsWith("SELECT")) ? "0\n" : machine({})(argv)
    expect(() =>
      grantHostedAppAccessibility({
        appBundlePath: bundle,
        helperPath,
        run,
        csreqHex: () => "abcd",
        databases: [{ db: "/user/TCC.db", sudo: false }],
      }),
    ).toThrow(/the Accessibility row for com\.googlecode\.iterm2 did not read back from \/user\/TCC\.db/u)
  })

  it("refuses by name when the helper still reads no Accessibility, and shows both of its reads", () => {
    const run = machine({ access: "accessibility=false post=true listen=true\n" })
    expect(() =>
      grantHostedAppAccessibility({
        appBundlePath: bundle,
        helperPath,
        run,
        csreqHex: () => "abcd",
        databases: [{ db: "/user/TCC.db", sudo: false }],
      }),
    ).toThrow(/did not reach the helper; it read "accessibility=false[^"]*" before the row and "accessibility=false/u)
  })

  it("refuses when the bundle carries no identifier, and never writes a typed-in one", () => {
    const calls: string[][] = []
    const run = machine({ identifier: "" })
    expect(() =>
      grantHostedAppAccessibility({
        appBundlePath: bundle,
        helperPath,
        run: (argv) => {
          calls.push([...argv])
          return run(argv)
        },
        csreqHex: () => "abcd",
        databases: [{ db: "/user/TCC.db", sudo: false }],
      }),
    ).toThrow(/named no CFBundleIdentifier/u)
    expect(calls.some((one) => one.some((arg) => arg.startsWith("INSERT")))).toBe(false)
  })

  it("refuses when the bundle's signature names no designated requirement, and says what codesign answered", () => {
    expect(() =>
      grantHostedAppAccessibility({
        appBundlePath: bundle,
        helperPath,
        run: machine({ signed: "code object is not signed at all\n" }),
        csreqHex: () => "abcd",
        databases: [],
      }),
    ).toThrow(/named no designated requirement for \/Applications\/iTerm\.app.*not signed at all/u)
  })

  it("runs no command and writes no row without those two variables, even when a caller asks for the grant", () => {
    const calls: string[][] = []
    const input = {
      appBundlePath: bundle,
      helperPath,
      run: (argv: readonly string[]) => {
        calls.push([...argv])
        return "2\n"
      },
      csreqHex: () => "abcd",
      databases: [{ db: "/user/TCC.db", sudo: false }],
    }
    expect(grantHostedAppAccessibilityIfEnabled({}, input)).toBeUndefined()
    expect(
      grantHostedAppAccessibilityIfEnabled({ RUNNER_ENVIRONMENT: "self-hosted", GITHUB_ACTIONS: "true" }, input),
    ).toBeUndefined()
    expect(calls).toEqual([])
  })
})
