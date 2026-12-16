import { expect, test } from "vitest"
import { measureMuxOsc94Progress } from "./extensions.ts"
import { NO_SAME_PATH_CONTROL } from "./helpers.ts"
import { MUX_OUTER_ROWS, muxOuterRowGrade } from "./mux-outer-rows.ts"

test.each([
  "extensions.osc701-locale",
  "extensions.osc702-version",
  "extensions.osc776-cell-size",
  "extensions.osc7770-font-size",
])("keeps %s open when default tmux has no forwarding control", (id) => {
  const result = muxOuterRowGrade(MUX_OUTER_ROWS[id]!)({
    status: "unavailable",
    reason: "No forwarding control reached the outer terminal",
    noForwardingControl: true,
    titlesForwarded: false,
  })
  expect(result.tests).toContainEqual(
    expect.objectContaining({ status: "probe-todo", reason: expect.stringContaining("printed control") }),
  )
})

type Reading = { state: number; value: number | null } | null
const STATE: Record<string, number> = { hidden: 0, normal: 1, error: 2, indeterminate: 3, paused: 4 }

/** A tmux 3.8 pane's OSC 9;4 store, as measured in the probe container: 9;4;<state>[;<value>] sets the fields. */
function tmuxPane() {
  let word = "hidden"
  let value = 0
  const write = (text: string) => {
    const match = /\x1b\]9;4;(\d)(?:;(\d+))?\x07/.exec(text)
    if (!match) throw new Error(`unexpected OSC 9;4 write: ${JSON.stringify(text)}`)
    const state = Number(match[1])
    const next = match[2] === undefined ? undefined : Number(match[2])
    switch (state) {
      case 0:
        word = "hidden"
        if (next !== undefined) value = next
        break
      case 1:
        word = "normal"
        if (next !== undefined) value = next
        break
      case 2:
        word = "error"
        value = next ?? 0
        break
      case 3:
        // tmux forces the percentage to 0 for an indeterminate report.
        word = "indeterminate"
        value = 0
        break
      case 4:
        word = "paused"
        value = next ?? 0
        break
      default:
        throw new Error(`unexpected OSC 9;4 state ${String(state)}`)
    }
  }
  const read = async (): Promise<Reading> => ({ state: STATE[word]!, value })
  return { write, read }
}

// @failure A tmux 3.8 pane that stores OSC 9;4 reads Unsupported/Untestable because the probe compares the outer
// window instead of the pane's own fields, or the probe fails to restore the incoming report (#44175 B6).
// @level l1
// @consumer the tmux 3.8 OSC 9;4 progress row, whose claim was "Untestable, no progress display was observable".
test("measureMuxOsc94Progress grades a store-backed pane Supported and restores the incoming report", async () => {
  const pane = tmuxPane()
  const result = await measureMuxOsc94Progress(pane.write, pane.read)
  expect(result.notTested).toBeUndefined()
  expect(result.observation).toMatchObject({ outcome: "supported", assertionType: "buffer_state" })
  // The probe's own controls: 1;37, 1;73, 3, 0, then a restore of the fresh hidden|0 report.
  expect(await pane.read()).toEqual({ state: 0, value: 0 })
})

// @failure A pane whose OSC 9;4 path never changes the reader is graded from nothing instead of the same-path
// control, so the row would claim a state it never observed.
// @level l1
// @consumer the missing-control branch of the mux OSC 9;4 arm.
test("measureMuxOsc94Progress leaves the row unmeasured when the controls do not read back", async () => {
  const read = async (): Promise<Reading> => ({ state: 0, value: 0 })
  const result = await measureMuxOsc94Progress(() => {}, read)
  expect(result.notTested?.reason).toBe("no-semantic-observable")
  expect(result.note).toContain(NO_SAME_PATH_CONTROL)
})
