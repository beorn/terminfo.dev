import { randomUUID } from "node:crypto"
import type { AppSemanticReading } from "@terminfo/probe-defs"
import { shellMarkReading } from "./shell-mark-reading.ts"

type Command = { source?: string; text?: string }
type State = {
  phase: string
  running?: { command?: Command | null } | null
  last?: { command?: Command | null; exit_code?: number | null } | null
}

const osc = (body: string) => "\x1b]" + body + "\x07"
const unavailable = (reason: string, detail?: object): AppSemanticReading => ({
  status: "unavailable",
  reason,
  ...(detail && { detail }),
})

/** A title written after each step fences the pane snapshot. Only command_state grades the mark. */
export async function readZellijMarks(input: {
  featureId: string
  runId: string
  write: (text: string) => void
  pane: () => Promise<{ id: number; title: string; command_state?: unknown }>
  history: () => Promise<string>
}): Promise<AppSemanticReading> {
  const { featureId, runId, write, pane, history } = input
  const vs = featureId === "extensions.osc-633-vscode"
  const cycle = vs || featureId === "extensions.semantic-prompts"
  const protocol = vs || featureId.includes("633") ? "633" : "133"
  const counterpart = protocol === "133" ? "633" : "133"
  const mark = cycle ? "cycle" : featureId.split("-").at(-1)
  if (mark === "p" && protocol === "633") return unavailable("No qualified folder comparison in this Zellij run")
  if (mark === "a" || mark === "b" || mark === "p")
    return unavailable("A Zellij command phase does not show the column of a shell mark")
  const effect = cycle ? "cycle" : mark === "c" ? "phase" : mark === "d" ? "exit" : "command"
  const first = await pane()
  if (!first.command_state) return unavailable("Zellij returned no command state for its pane")
  const nonce = randomUUID().slice(0, 8)
  const anchor = "history-" + nonce
  let serial = 0
  const phases: object[] = []
  const snapshot = async (name: string, bytes: string): Promise<State> => {
    const title = nonce + "-" + serial++
    write(bytes + osc("2;" + title))
    const deadline = Date.now() + 1500
    do {
      const current = await pane()
      if (current.id !== first.id) throw new Error("Zellij changed the owned pane")
      if (current.title === title) {
        const state = current.command_state as State | undefined
        if (!state || typeof state.phase !== "string") throw new Error("Missing Zellij command phase")
        phases.push({ name, title, phase: state.phase, running: state.running?.command, exit: state.last?.exit_code })
        return state
      }
      await Bun.sleep(20)
    } while (Date.now() < deadline)
    throw new Error("Zellij did not show the title written after " + name)
  }

  const step = (code: string, suffix: string) => (code ? osc(code + ";" + suffix) : "")
  const sample = async (index: number): Promise<AppSemanticReading> => {
    const start = phases.length
    const command = "cmd-" + nonce + index
    const exit = index === 0 ? 17 : 23
    const detail = { index, command, exit, phases: [] as object[] }
    const finish = osc("133;D;0") + "\r\n"
    // A shell's explicit command is observable only after execution starts. The text
    // printed in its absence must be different from the payload we ask it to record.
    if (mark === "e") {
      const expected = "explicit-" + command
      const read = async (role: string, feed: string, text = command) => {
        const body = osc("133;B") + text + feed
        const state = await snapshot(role, finish + osc("133;A") + body + osc("133;C"))
        if (state.phase !== "Running") return null
        const value = state.running?.command
        if (value?.text === expected && value.source !== "Shell") return null
        return value?.text ?? ""
      }
      const before = await read("omitted", "")
      const unknown = await read("made-up", osc("7999;E;" + expected))
      const handled = await read("control", "", "control-" + command)
      const after = await read("target", osc("633;E;" + expected))
      detail.phases = phases.slice(start)
      if (before === null || unknown === null || handled === null || after === null)
        return unavailable("No qualified Zellij command text", detail)
      return {
        status: "measured",
        reader: "state",
        runId,
        detail,
        unknown: { before, after: unknown },
        handled: { before, after: handled, expected: "control-" + command },
        target: { before, after, expected },
      }
    }
    const expected = JSON.stringify(
      cycle
        ? ["AtPrompt", "Typing", "Running", command, "Finished", exit]
        : mark === "c"
          ? ["Running", command]
          : ["Finished", exit],
    )
    const read = async (role: string, code: string) => {
      const earlier = cycle ? code : "133"
      const a = await snapshot(role + " A", finish + step(earlier, "A"))
      const b = await snapshot(role + " B", "$ " + step(earlier, "B") + command)
      const c = await snapshot(role + " C", step(mark === "d" ? "133" : code, "C"))
      const text = c.running?.command?.text
      if (mark === "c") {
        if (b.phase !== "Typing") return null
        return JSON.stringify([c.phase, text])
      }
      if (!cycle && (c.phase !== "Running" || text !== command)) return null
      const d = await snapshot(role + " D", step(code, "D;" + exit))
      const status = d.phase === "Finished" && !d.running && d.last?.command?.text === command ? d.last.exit_code : null
      return JSON.stringify(cycle ? [a.phase, b.phase, c.phase, text, d.phase, status] : [d.phase, status])
    }
    const before = await read("omitted", "")
    const unknown = await read("made-up", "7999")
    const handled = await read("control", counterpart)
    const after = await read("target", protocol)
    detail.phases = phases.slice(start)
    if (before === null || unknown === null || handled === null || after === null)
      return unavailable("Zellij did not show the prerequisite command", detail)
    return {
      status: "measured",
      reader: "state",
      runId,
      detail,
      unknown: { before, after: unknown },
      handled: { before, after: handled, expected },
      target: { before, after, expected },
    }
  }
  try {
    await snapshot("history", "\r\n" + anchor + "\r\n")
    const saved = async () => (await history()).split("\n").find((line) => line.trim() === anchor) ?? ""
    const before = await saved()
    if (!before) return unavailable("Zellij did not retain the history anchor", { phases })
    const samples = [await sample(0), await sample(1)] as const
    return shellMarkReading({
      featureId,
      effect,
      control: "mark",
      settings: "default",
      history: { before, after: await saved() },
      samples,
    })
  } finally {
    write(osc("133;D;0") + "\r\n" + osc("2;" + first.title))
    const deadline = Date.now() + 1500
    let restored = await pane()
    while (restored.id === first.id && restored.title !== first.title && Date.now() < deadline) {
      await Bun.sleep(20)
      restored = await pane()
    }
    if (restored.id !== first.id || restored.title !== first.title)
      throw new Error("Zellij title did not return after the shell marks")
  }
}
