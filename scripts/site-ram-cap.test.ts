/**
 * @failure A hand-run site build starts uncapped and holds the corpus projection, the rollup bundle and the SSR render in one process, so a command-slice memory cap kills it (39537).
 * @level l2
 * @consumer `bun scripts/site-build.ts` run by hand, whose self-cap re-exec carries every argument and environment value through.
 * @testonly none
 */
import { describe, expect, it } from "vitest"
import { RAM_CAP_DEFAULT, RAM_CAP_ENV, RAM_CAP_MARKER, ramCapReExec } from "./site-ram-cap.ts"

describe("the site build's own scope cap (39537)", () => {
  it("re-execs with the declared cap and every argument when nothing declared one", () => {
    const plan = ramCapReExec({ PATH: "/bin" }, ["scripts/site-build.ts", "--with-analysis"])
    expect(plan).not.toBeNull()
    expect(plan?.argv).toEqual(["scripts/site-build.ts", "--with-analysis"])
    expect(plan?.env[RAM_CAP_ENV]).toBe(RAM_CAP_DEFAULT)
    expect(plan?.env[RAM_CAP_MARKER]).toBe("1")
    // Every other value is inherited unchanged: the child is the same build, only capped.
    expect(plan?.env.PATH).toBe("/bin")
  })

  it("never overrides a declared value, including one a person set on purpose", () => {
    expect(ramCapReExec({ [RAM_CAP_ENV]: "1073741824" }, ["scripts/site-build.ts"])).toBeNull()
  })

  it("treats a blank declaration as unset, exactly as the peak guard reads it", () => {
    expect(ramCapReExec({ [RAM_CAP_ENV]: "  " }, ["scripts/site-build.ts"])?.env[RAM_CAP_ENV]).toBe(RAM_CAP_DEFAULT)
  })

  it("does not re-exec a second time", () => {
    expect(ramCapReExec({ [RAM_CAP_MARKER]: "1" }, ["scripts/site-build.ts"])).toBeNull()
  })
})
