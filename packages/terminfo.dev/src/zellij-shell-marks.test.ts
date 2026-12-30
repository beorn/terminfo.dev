import { expect, test } from "vitest"
import { gradeAppSemanticState } from "../../probe-defs/src/app-semantic-state.ts"
import { readZellijMarks } from "./zellij-shell-marks.ts"

// @failure An old command, a title fence alone or the outer window decides a shell mark.
// @level l1
// @consumer The owned Zellij pane's command_state reader.
function terminal(ignore = "", loseHistory = false) {
  let title = "Pane #1"
  let phase = "AtPrompt"
  let text = ""
  let line = ""
  let explicit = ""
  let running: null | { command: { source: string; text: string } } = null
  let last: null | { exit_code: number; command: { source: string; text: string } } = null
  let screen = "older"
  let historyReads = 0
  const writes: string[] = []
  return {
    writes,
    title: () => title,
    write(feed: string) {
      writes.push(feed)
      for (const [bytes, body] of feed.matchAll(/\x1b\]([^\x07]*)\x07|[^\x1b]+/g)) {
        if (!body) {
          screen += bytes
          text += bytes
          continue
        }
        const [code, action, arg] = body.split(";")
        if (code === "2") title = action!
        if ((code !== "133" && code !== "633") || body.startsWith(ignore || "unused")) continue
        if (action === "A") {
          text = line = explicit = ""
          phase = "AtPrompt"
        }
        if (action === "B") {
          text = ""
          phase = "Typing"
        }
        if (action === "E") explicit = arg!
        if (action === "C") {
          line = text
          phase = "Running"
          running = { command: { text: explicit || line, source: explicit ? "Shell" : "Screen" } }
        }
        if (action === "D" && running) {
          phase = "Finished"
          last = { command: running.command, exit_code: Number(arg) }
          running = null
        }
      }
    },
    pane: async () => ({ id: 1, title, command_state: { phase, running, last, reports_markers: true } }),
    history: async () => (loseHistory && historyReads++ > 0 ? "" : screen),
  }
}

async function measure(id: string, model = terminal()) {
  const reading = await readZellijMarks({ ...model, featureId: "extensions." + id, runId: "run" })
  expect(model.title()).toBe("Pane #1")
  return gradeAppSemanticState(reading)
}

test.each(["osc133-c", "osc633-c", "osc133-d", "osc633-d", "osc633-e", "semantic-prompts", "osc-633-vscode"])(
  "%s reads two distinct trials and restores the owned title",
  async (id) => {
    expect((await measure(id)).observation?.outcome).toBe("supported")
  },
)

test("no state change through a working counterpart is a measured absence", async () => {
  expect((await measure("osc633-d", terminal("633;D"))).observation?.outcome).toBe("unsupported")
  expect((await measure("osc133-c", terminal("133;C"))).observation?.outcome).toBe("unsupported")
})

test("a failed counterpart, missing history or a partial cycle cannot pass", async () => {
  expect((await measure("osc633-d", terminal("133;D"))).observation).toBeUndefined()
  expect((await measure("osc133-c", terminal("", true))).observation).toBeUndefined()
  expect((await measure("semantic-prompts", terminal("133;D"))).observation).toBeUndefined()
})

test.each(["osc133-a", "osc633-a", "osc133-b", "osc633-b", "osc133-p"])(
  "%s cannot use a phase as a column",
  async (id) => {
    const model = terminal()
    expect((await measure(id, model)).observation).toBeUndefined()
    expect(model.writes).toEqual([])
  },
)
