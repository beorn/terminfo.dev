import { describe, expect, it } from "vitest"
import { ownedMuxRouteRefusal } from "./mux.ts"

// #44970: the bare route can launch a mux but cannot prove an owned outer context, so the run
// would only fail later inside the collector with a digest or identity refusal. The refusal must
// name the unset facts and the route that does supply them.
describe("probe mux owned-route refusal", () => {
  it("names both unset facts and the Linux container route", () => {
    const refusal = ownedMuxRouteRefusal("tmux", {} as NodeJS.ProcessEnv)
    expect(refusal).toContain("TERMINFO_RUNTIME_PROVENANCE")
    expect(refusal).toContain("TERMINFO_CLIPBOARD_FIXTURE_RECEIPT")
    expect(refusal).toContain("bash scripts/linux-container-run.sh")
    expect(refusal).toContain("--mux tmux")
  })

  it("keeps the route when the container's receipt and provenance are present", () => {
    const env = {
      TERMINFO_RUNTIME_PROVENANCE: "/out/runtime-provenance.json",
      TERMINFO_CLIPBOARD_FIXTURE_RECEIPT: "/out/clipboard-fixture.json",
    } as NodeJS.ProcessEnv
    expect(ownedMuxRouteRefusal("tmux", env)).toBeUndefined()
    expect(ownedMuxRouteRefusal("screen", env)).toBeUndefined()
  })
})
