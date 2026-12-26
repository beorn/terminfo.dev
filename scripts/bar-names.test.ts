/**
 * @failure The bar's popover says the system twice ("Ghostty (Linux) · Linux"), a run's setting stays in the card's
 *   name ("tmux (focus-events on; default off)"), or a bracket that is part of a terminal's name is cut off the card
 *   ("libghostty-vt (native)" read as "libghostty-vt") (#45920, @dev/36's read of the bar, 2026-12-25).
 * @level l1
 * @consumer SupportBar.vue's popover name and the card it opens, on every terminal and library page
 * @testonly none
 */
import { describe, expect, it } from "vitest"
import { barNames, barSubject } from "../docs/.vitepress/theme/bar-names.ts"

describe("the bar names the terminal, and the system once (#45920)", () => {
  it("says the system once where the row already carries the platform", () => {
    for (const platform of ["Linux", "macOS", "Windows"]) {
      const names = barNames(`Ghostty (${platform})`)
      expect(names).toEqual({ name: "Ghostty", platform: ` (${platform})`, card: `Ghostty (${platform})` })
      expect(barSubject(names, platform)).toBe(`Ghostty · ${platform}`)
    }
  })

  it("keeps the platform on the card, so two columns of one terminal stay apart", () => {
    expect(barNames("Kitty (Linux)").card).toBe("Kitty (Linux)")
    expect(barNames("Kitty (macOS)").card).toBe("Kitty (macOS)")
  })

  it("cuts the run's setting out of both names, with and without a platform after it", () => {
    expect(barNames("tmux (focus-events on; default off) (Linux)")).toEqual({
      name: "tmux",
      platform: " (Linux)",
      card: "tmux (Linux)",
    })
    expect(barNames("tmux (focus-events on; default off)")).toEqual({
      name: "tmux",
      platform: "",
      card: "tmux",
    })
    const names = barNames("tmux (focus-events on; default off) (Linux)")
    expect(barSubject(names, "Linux")).toBe("tmux · Linux")
  })

  it("keeps a bracket that is part of the name", () => {
    for (const label of [
      "libghostty-vt (native)",
      "libghostty-vt (WASM)",
      "vt100 (Rust)",
      "libvterm (Neovim fork)",
      "Grok Build (formerly Cursor)",
      "Kitty (lib)",
    ]) {
      expect(barNames(label)).toEqual({ name: label, platform: "", card: label })
    }
  })

  it("names the card where no run names a system", () => {
    expect(barSubject(barNames("Ghostty (Linux)"), "")).toBe("Ghostty (Linux)")
    expect(barSubject(barNames("tmux (focus-events on; default off)"), "")).toBe("tmux")
  })
})
