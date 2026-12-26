/**
 * @failure A terminal page whose terminal was measured on more than one system is titled "Ghostty (Linux)": the system
 *   the default backend happens to be measured on reads as part of the terminal's name, and the page then says it a
 *   second time in the icon beside every system line (#45920, @cpo/term 09:11Z, P1).
 * @level l1
 * @consumer every /terminals/<id> page's browser title, breadcrumb, h1 and its "Feature support" system lines
 * @testonly none
 */
import { describe, expect, it } from "vitest"
import { pageOwnName } from "../docs/terminals/[id].paths.ts"

describe("a terminal page names the terminal, never the system it was measured on (#45920)", () => {
  it("cuts the platform bracket a page with several systems adds, on every platform", () => {
    for (const platform of ["Linux", "macOS", "Windows"]) {
      expect(pageOwnName(`Ghostty (${platform})`, "")).toBe("Ghostty")
      expect(pageOwnName(`WezTerm (${platform})`, "")).toBe("WezTerm")
    }
  })

  it("cuts the run's setting, with and without a platform after it", () => {
    expect(pageOwnName("tmux (focus-events on; default off) (Linux)", "focus-events on; default off")).toBe("tmux")
    expect(pageOwnName("tmux (focus-events on; default off)", "focus-events on; default off")).toBe("tmux")
  })

  it("keeps a bracket that is part of the terminal's name", () => {
    expect(pageOwnName("libghostty-vt (native)", "")).toBe("libghostty-vt (native)")
    expect(pageOwnName("Grok Build (formerly Cursor)", "")).toBe("Grok Build (formerly Cursor)")
  })

  it("leaves a plain name alone", () => {
    expect(pageOwnName("Kitty", "")).toBe("Kitty")
    expect(pageOwnName("Terminal.app", "")).toBe("Terminal.app")
  })
})
