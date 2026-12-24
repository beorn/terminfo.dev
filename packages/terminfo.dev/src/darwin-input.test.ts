/**
 * @failure A hosted Mac's keys-only input answers a pointer verb instead of refusing it, so a click the collector never made is graded as a terminal failure and the older result is lost (34313, #44175 A).
 * @level l1
 * @consumer @hh/tent/tooling/44175-package-m
 * @testonly none: keysOnlyMechanism is production code on every hosted Mac input route
 */
import { POINTER_NOT_QUALIFIED } from "@terminfo/probe-defs"
import { createHash } from "node:crypto"
import { mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import {
  accessibilityRow,
  grantHostedAccessibility,
  grantHostedAccessibilityIfEnabled,
  HOSTED_INPUT_HELPER_IDENTIFIER,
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
  // The row names bytes that exist: grantHostedAccessibility hashes the helper after signing, so a path that is not a
  // file refuses for that reason rather than for the one under test.
  const fakeHelper = (bytes = "signed helper bytes"): string => {
    const path = join(mkdtempSync(join(tmpdir(), "terminfo-grant-test-")), "darwin-input-helper")
    writeFileSync(path, bytes)
    return path
  }

  it("writes the row the runner image's own rows carry: the helper path, client type 1, and its compiled requirement", () => {
    expect(accessibilityRow("/tmp/darwin-input-helper", "abcd", 1_700_000_000)).toBe(
      "'kTCCServiceAccessibility','/tmp/darwin-input-helper',1,2,4,1,X'abcd',NULL,0,'UNUSED',NULL,0,1700000000," +
        "NULL,NULL,'UNUSED',1700000000",
    )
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

  it("grants the helper it just signed, in both databases, and names the bytes and requirement it verified", () => {
    const helperPath = fakeHelper()
    const calls: string[][] = []
    const run = (argv: readonly string[]): string => {
      calls.push([...argv])
      if (argv.includes("--display")) return printed
      if (argv.some((one) => one.startsWith("SELECT"))) return "2\n"
      if (argv[0] === helperPath) return "accessibility=true post=true listen=true\n"
      return ""
    }
    const evidence = grantHostedAccessibility({
      helperPath,
      run,
      csreqHex: () => "abcd",
      databases: [
        { db: "/Library/Application Support/com.apple.TCC/TCC.db", sudo: true },
        { db: "/user/TCC.db", sudo: false },
      ],
      now: 1_700_000_000,
    })
    expect(evidence).toEqual({
      identifier: HOSTED_INPUT_HELPER_IDENTIFIER,
      requirement,
      csreqBytes: 2,
      binaryHash: createHash("sha256").update("signed helper bytes").digest("hex"),
      databases: ["/Library/Application Support/com.apple.TCC/TCC.db", "/user/TCC.db"],
    })
    // sudo can never stop to ask for a password inside a hosted job, so the system write carries -n.
    expect(calls[2]?.slice(0, 4)).toEqual([
      "/usr/bin/sudo",
      "-n",
      "/usr/bin/sqlite3",
      "/Library/Application Support/com.apple.TCC/TCC.db",
    ])
    expect(calls[2]?.[4]).toContain("INSERT OR REPLACE INTO access VALUES('kTCCServiceAccessibility'")
    expect(calls[3]?.[4]).toContain("SELECT auth_value FROM access WHERE service='kTCCServiceAccessibility'")
    expect(calls[4]?.[0]).toBe("/usr/bin/sqlite3")
    expect(calls.at(-1)).toEqual([helperPath, "access"])
  })

  it("runs no command and writes no row without those two variables, even when a caller asks for the grant", () => {
    const calls: string[][] = []
    const run = (argv: readonly string[]): string => {
      calls.push([...argv])
      return "2\n"
    }
    const input = {
      helperPath: fakeHelper(),
      run,
      csreqHex: () => "abcd",
      databases: [{ db: "/user/TCC.db", sudo: false }],
    }
    expect(grantHostedAccessibilityIfEnabled({}, input)).toBeUndefined()
    expect(
      grantHostedAccessibilityIfEnabled({ RUNNER_ENVIRONMENT: "self-hosted", GITHUB_ACTIONS: "true" }, input),
    ).toBeUndefined()
    expect(calls).toEqual([])
  })

  it("refuses by name when the row does not read back, instead of collecting a run whose keys all refuse", () => {
    const helperPath = fakeHelper()
    const run = (argv: readonly string[]): string =>
      argv.some((one) => one.startsWith("SELECT")) ? "0\n" : argv.includes("--display") ? printed : ""
    expect(() =>
      grantHostedAccessibility({
        helperPath,
        run,
        csreqHex: () => "abcd",
        databases: [{ db: "/user/TCC.db", sudo: false }],
      }),
    ).toThrow(/did not read back from \/user\/TCC\.db/u)
  })

  it("refuses by name when the helper still reads no Accessibility, even though the row read back", () => {
    const helperPath = fakeHelper()
    const run = (argv: readonly string[]): string => {
      if (argv.includes("--display")) return printed
      if (argv.some((one) => one.startsWith("SELECT"))) return "2\n"
      if (argv[0] === helperPath) return "accessibility=false post=true listen=true\n"
      return ""
    }
    expect(() =>
      grantHostedAccessibility({
        helperPath,
        run,
        csreqHex: () => "abcd",
        databases: [{ db: "/user/TCC.db", sudo: false }],
      }),
    ).toThrow(/the row did not reach the helper; it reads "accessibility=false/u)
  })

  it("refuses when codesign names no designated requirement, and says what codesign answered", () => {
    const helperPath = fakeHelper()
    const run = (argv: readonly string[]): string =>
      argv.includes("--display") ? "code object is not signed at all\n" : ""
    expect(() =>
      grantHostedAccessibility({
        helperPath,
        run,
        csreqHex: () => "abcd",
        databases: [],
      }),
    ).toThrow(/codesign named no designated requirement.*not signed at all/u)
  })
})
