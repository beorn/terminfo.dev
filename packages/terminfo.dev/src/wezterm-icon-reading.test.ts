/**
 * @failure WezTerm's effective title hides its separate OSC 1 label, and empty X11 icon properties turn that working behavior into a negative.
 * @level l2
 * @consumer Owned Linux OSC 0 and OSC 1 probe results
 * @testonly none
 */
import { expect, test, vi } from "vitest"
import { gradeIconNameReading } from "../../probe-defs/src/app-semantic-state.ts"
import { readAppSemanticState } from "./app-semantic-state.ts"

test.each([
  ["extensions.osc1-icon", false, "supported", [2, 1, 1]],
  ["extensions.osc0-icon-title", false, "unsupported", [2, 1, 2, 1, 1, 0, 2]],
  ["extensions.osc0-icon-title", true, undefined, [2, 1, 2]],
] as const)("measures %s with OSC 2 icon clearing %s", async (featureId, osc2ClearsIcon, verdict, expectedWrites) => {
  const runId = "b".repeat(32)
  vi.stubEnv("TERMINFO_RUN_ID", runId)
  vi.stubEnv("TERMINFO_MUX_KIND", undefined)
  let title = "initial title"
  let icon = ""
  const writes: number[] = []
  try {
    const reading = await readAppSemanticState({
      appId: "wezterm",
      featureId,
      runId,
      executable: { path: "/fixture/wezterm", sha256: "0".repeat(64) },
      readTitle: async () => icon || title,
      withIconNameFixture: async (_write, work) => {
        try {
          return await work(async () => null)
        } finally {
          title = "initial title"
          icon = ""
        }
      },
      write: (sequence) => {
        const match = /^\x1b\]([012]);([^\x07]*)\x07$/.exec(sequence)
        if (!match) throw new Error(`Unexpected title write ${JSON.stringify(sequence)}`)
        const command = Number(match[1])
        const value = match[2]!
        writes.push(command)
        if (command === 0) icon = osc2ClearsIcon ? value : ""
        if (command === 2 && osc2ClearsIcon && title !== value) icon = ""
        if (command === 1) icon = value
        else title = value
      },
    })
    expect(gradeIconNameReading(featureId, reading).observation?.outcome).toBe(verdict)
    expect(writes).toEqual(expectedWrites)
    expect(title).toBe("initial title")
    expect(icon).toBe("")
  } finally {
    vi.unstubAllEnvs()
  }
})
