import { describe, expect, it } from "vitest"
import { isRetainedPath, relativizeHostPath, relativizeHostPathsInPlace } from "./host-paths.ts"

describe("isRetainedPath", () => {
  it("admits absolute, home-relative and estate-relative forms", () => {
    for (const value of ["/Users/runner/x", "~/Library/x", "~", ".", "./var/x"]) {
      expect(isRetainedPath(value)).toBe(true)
    }
  })

  it("refuses any climbing segment or NUL, not only a leading one", () => {
    for (const value of ["../x", "~/../x", "./../x", "/Users/../x", "a\0b"]) {
      expect(isRetainedPath(value)).toBe(false)
    }
  })
})

describe("relativizeHostPath", () => {
  it("rewrites a person's home and the estate root, keeping the runner account and the ~ form", () => {
    expect(relativizeHostPath("/Users/codi/.bun/bin/bun")).toBe("~/.bun/bin/bun")
    expect(relativizeHostPath("/hh/var/x")).toBe("./var/x")
    expect(relativizeHostPath("/Users/runner/x")).toBe("/Users/runner/x")
    expect(relativizeHostPath("~/.bun/bin/bun")).toBe("~/.bun/bin/bun")
  })

  it("counts one call per occurrence and rewrites in place", () => {
    const value = { a: "/Users/alice/x", b: ["/Users/bob/y /hh/z"] }
    const seen: string[] = []
    relativizeHostPathsInPlace(value, (from) => seen.push(from))
    expect(value).toEqual({ a: "~/x", b: ["~/y ./z"] })
    expect(seen).toEqual(["/Users/alice", "/Users/bob", "/hh"])
  })
})
