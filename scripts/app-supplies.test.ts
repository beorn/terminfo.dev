// @failure A library's Supported row hides that the app supplied a value, or an app's own row claims it (#48916).
// @level l1
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { ALL_PROBES } from "@terminfo/probe-defs"
import { describe, expect, it } from "vitest"
import { appSuppliesNote, libraryRunNote } from "../docs/data/app-supplies.ts"

const read = (path: string) => readFileSync(join(import.meta.dirname, "..", path), "utf8")

describe("what the app supplies to a library", () => {
  it("stands on a library's Supported row only", () => {
    const library = { kind: "lib", id: "alacritty" }
    expect(appSuppliesNote(library, "extensions.osc4-palette", "supported")).toBe("the app supplies the color")
    expect(appSuppliesNote({ kind: "lib", id: "libvterm" }, "charsets.utf8", "supported")).toBe(
      "the app switches UTF-8 on",
    )
    for (const id of ["kitty", "wezterm"])
      expect(appSuppliesNote({ kind: "lib", id }, "device.xtwinops-16", "supported")).toBe(
        "the app supplies the cell size",
      )
    expect(appSuppliesNote(library, "extensions.osc4-palette", "unsupported")).toBeUndefined()
    expect(appSuppliesNote({ kind: "term", id: "alacritty" }, "extensions.osc4-palette", "supported")).toBeUndefined()
    expect(appSuppliesNote({ kind: "lib", id: "xtermjs" }, "extensions.osc4-palette", "supported")).toBeUndefined()
    expect(appSuppliesNote(undefined, "extensions.osc4-palette", "supported")).toBeUndefined()
  })

  it("names only library tests that exist", () => {
    const ids = [
      ...read("docs/data/app-supplies.ts").matchAll(/"((?:device|extensions|charsets|text|unicode)\.[^"]+)"/g),
    ]
    const tests = new Set(ALL_PROBES.filter((probe) => probe.lib).map((probe) => probe.id))
    expect(ids.length).toBeGreaterThan(20)
    expect(ids.map((match) => match[1]).filter((id) => !tests.has(id!))).toEqual([])
  })

  it("is asked by all three places that name a Supported row's setting", () => {
    for (const file of [
      "docs/terminals/[id].md",
      "docs/.vitepress/theme/row-facts.ts",
      "docs/.vitepress/theme/ResultEvidenceCell.vue",
    ])
      expect(read(file), file).toContain("appSuppliesNote(")
  })
})

describe("how we ran a library, at the top of its page (#48916)", () => {
  it("speaks for the libraries that didn't start as they ship, and for our own build", () => {
    for (const id of ["headless-kitty", "vt100-rust", "ghostty-native"])
      expect(libraryRunNote(id)).toBe("We ran this library with our own settings, not the ones it ships with.")
    for (const id of ["wezterm", "libvterm"])
      expect(libraryRunNote(id)).toBe("We measured our own build of this library, with a few small changes.")
  })

  it("says nothing for a library run as it ships, or for an app", () => {
    for (const id of ["xtermjs", "vterm", "alacritty", "kitty", "app-wezterm"])
      expect(libraryRunNote(id)).toBeUndefined()
  })
})
