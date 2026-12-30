import { expect, test } from "vitest"
import { extensionsProbes, measureMuxOsc94Progress } from "./extensions.ts"
import { NO_SAME_PATH_CONTROL } from "./helpers.ts"
import { MUX_OUTER_ROWS, muxOuterRowGrade } from "./mux-outer-rows.ts"
import type { TermProbeSource } from "./types.ts"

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

/**
 * A tmux 3.8 pane's OSC 9;4 store, as measured in the probe container: 9;4;<state>[;<value>] sets the fields. A pane
 * that falls behind handles the third and fourth write only with the next answer it gives, or with the fifth write.
 */
function tmuxPane({ fallsBehind = false, answers = true } = {}) {
  let word = "hidden"
  let value = 0
  let writes = 0
  const waiting: string[] = []
  const catchUp = () => waiting.splice(0).forEach(handle)
  const write = (text: string) => {
    waiting.push(text)
    writes++
    if (!fallsBehind || writes < 3 || writes > 4) catchUp()
  }
  const queryCursorPosition = async () => {
    if (!answers) return null
    catchUp()
    return { row: 1, col: 1 }
  }
  const handle = (text: string) => {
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
  return { write, queryCursorPosition, read }
}

// @failure A tmux 3.8 pane that stores OSC 9;4 reads Unsupported/Untestable because the probe compares the outer
// window instead of the pane's own fields, or the probe fails to restore the incoming report (#44175 B6).
// @level l1
// @consumer the tmux 3.8 OSC 9;4 progress row, whose claim was "Untestable, no progress display was observable".
test("measureMuxOsc94Progress grades a store-backed pane Supported and restores the incoming report", async () => {
  const pane = tmuxPane()
  const result = await measureMuxOsc94Progress(pane, pane.read)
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
  const result = await measureMuxOsc94Progress(tmuxPane(), read)
  expect(result.notTested?.reason).toBe("no-semantic-observable")
  expect(result.note).toContain(NO_SAME_PATH_CONTROL)
})

// @failure The field is read at once, while the pane may not have handled the write yet: a pane that fell behind after
// its two controls read Unsupported for the state it had before (@dev/37, 6d84153a point 7).
// @level l1
// @consumer the tmux 3.8 OSC 9;4 progress row.
const progressRow = (pane: ReturnType<typeof tmuxPane>) =>
  extensionsProbes.find(({ id }) => id === "extensions.osc9-progress")!.term!({
    ...pane,
    readMuxProgress: pane.read,
  } as unknown as TermProbeSource)

test("a tmux pane that falls behind is read only once it has handled what was written", async () => {
  expect((await progressRow(tmuxPane({ fallsBehind: true }))).observation).toMatchObject({ outcome: "supported" })
})

test("a tmux pane that answers no question leaves the progress row open", async () => {
  const result = await progressRow(tmuxPane({ answers: false }))
  expect(result.observation).toBeUndefined()
  expect(result.notTested?.noObservable).toContain("cursor-position reply")
})
