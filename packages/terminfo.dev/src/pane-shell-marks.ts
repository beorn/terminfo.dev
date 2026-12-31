import { randomUUID } from "node:crypto"
import { pathToFileURL } from "node:url"
import type { AppSemanticReading } from "@terminfo/probe-defs"
import { shellMarkReading } from "./shell-mark-reading.ts"

type Command = { source?: string; text?: string }
type State = {
  phase?: string
  cwd?: { path: string; source: string; is_local: boolean } | null
  running?: { command?: Command | null } | null
  last?: { command?: Command | null; exit_code?: number | null } | null
}

const osc = (body: string) => "\x1b]" + body + "\x07"
const unavailable = (reason: string, detail?: object): AppSemanticReading => ({
  status: "unavailable",
  reason,
  ...(detail && { detail }),
})

/** A title written after each step fences the pane snapshot. It never grades the mark. */
export async function readPaneMarks(input: {
  mux: "zellij" | "herdr"
  featureId: string
  runId: string
  write: (text: string) => void
  privateWrite?: (text: string) => Promise<void>
  pane: () => Promise<{ id: number | string; title: string; command_state?: unknown; pane_cwd?: unknown }>
  history: () => Promise<string>
}): Promise<AppSemanticReading> {
  const { featureId, runId, write, pane, history } = input
  const vs = featureId === "extensions.osc-633-vscode"
  const cycle = vs || featureId === "extensions.semantic-prompts"
  const protocol = vs || featureId.includes("633") ? "633" : "133"
  const counterpart = protocol === "133" ? "633" : "133"
  const mark = cycle ? "cycle" : featureId.split("-").at(-1)
  const folder = featureId === "extensions.osc633-p" || featureId === "extensions.osc7-cwd"
  const herdr = input.mux === "herdr"
  if (herdr && !folder) return unavailable("Herdr's pane folder cannot show a command phase")
  const zellijStateMark = !herdr && (mark === "a" || mark === "b" || (mark === "p" && !folder))
  const effect = cycle
    ? "cycle"
    : zellijStateMark
      ? ("command-phase" as const)
      : mark === "c"
        ? "phase"
        : mark === "d"
          ? "exit"
          : "command"
  const first = await pane()
  if (!herdr && !first.command_state) return unavailable("Zellij returned no command state for its pane")
  const osc7 = (path: string) => osc("7;" + pathToFileURL(path).href)
  let restoreFolder: (() => Promise<void>) | undefined
  const original = (first.command_state as State | undefined)?.cwd
  const initialPath = original?.path ?? first.pane_cwd
  if (folder) {
    const { privateWrite } = input
    if (
      !privateWrite ||
      (original && !original.is_local) ||
      typeof initialPath !== "string" ||
      !/^\/[a-zA-Z0-9_./-]*$/.test(initialPath)
    )
      return unavailable("The pane did not give a restorable local folder")
    const restore = original?.source === "Vscode" ? osc("633;P;Cwd=" + initialPath) : osc7(initialPath)
    restoreFolder = () => privateWrite(restore + osc("2;" + first.title))
  }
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
      if (current.id !== first.id) throw new Error("The owned pane changed")
      if (current.title === title) {
        if (herdr) {
          // The terminal title and the cwd report reach Herdr on separate paths.
          // An unsettled folder is never evidence that a command was ignored.
          await Bun.sleep(100)
          const again = await pane()
          if (again.id !== first.id || again.title !== title) throw new Error("Herdr lost the owned title")
          phases.push({ name, title, source: "pane list cwd" })
          if (typeof current.pane_cwd !== "string" || current.pane_cwd !== again.pane_cwd) return {}
          return { cwd: { path: current.pane_cwd, is_local: true, source: "pane list cwd" } }
        }
        const state = current.command_state as State | undefined
        if (!state || typeof state.phase !== "string") throw new Error("Missing Zellij command phase")
        phases.push(
          folder
            ? { name, title, source: state.cwd?.source }
            : { name, title, phase: state.phase, running: state.running?.command, exit: state.last?.exit_code },
        )
        return state
      }
      await Bun.sleep(20)
    } while (Date.now() < deadline)
    throw new Error("The pane did not show the title written after " + name)
  }

  const step = (code: string, suffix: string) => (code ? osc(code + ";" + suffix) : "")
  const sample = async (index: number): Promise<AppSemanticReading> => {
    const start = phases.length
    if (folder) {
      // Herdr checks that the folder exists. These paths are present in the Nix image.
      const expected = index === 0 ? (herdr ? "/nix/store" : "/usr") : "/etc"
      const controlPath = herdr ? "/nix" : "/var"
      const property = featureId === "extensions.osc633-p"
      const payload = property ? "P;Cwd=" + expected : pathToFileURL(expected).href
      const read = async (role: string, bytes: string) => {
        const { cwd } = await snapshot(role, bytes)
        // Only the public trial paths can enter the evidence.
        return cwd?.is_local && ["/tmp", controlPath, expected].includes(cwd.path) ? cwd.path : null
      }
      const before = await read("seed", osc7("/tmp"))
      if (before !== "/tmp") return unavailable("The pane did not show the starting folder")
      const unknown = await read("made-up", osc("7999;" + payload))
      if (unknown !== before) return unavailable("The made-up command disturbed the pane folder")
      const handled = await read("control", osc7(controlPath))
      if (handled !== controlPath) return unavailable("The pane did not show the control folder")
      const after = await read("target", osc((property ? "633;" : "7;") + payload))
      const detail = { index, before, unknown, handled, after, phases: phases.slice(start) }
      if (!after || (!property && after !== expected)) return unavailable("No qualified pane folder comparison", detail)
      return {
        status: "measured",
        reader: "state",
        runId,
        detail,
        unknown: { before, after: unknown },
        handled: { before, after: handled, expected: controlPath },
        target: { before: handled, after, expected },
      }
    }
    const command = "cmd-" + nonce + index
    const exit = index === 0 ? 17 : 23
    const detail = { index, command, exit, phases: [] as object[] }
    if (zellijStateMark) {
      // #34529 Piece 43 Step 4 (@cpo/term): in Zellij, command_state.phase counts for 133 A/B/P and 633 A/B.
      // - A and P bring "Running" -> "AtPrompt" with NO D sent before the target mark.
      // - P goes through its own branch in Zellij shell.rs:148-151, so 133;P is proven alone with NO A sent before it.
      // - B brings "AtPrompt" -> "Typing".
      // - Controls in the same run: made-up 133;Z (633;Z) changes nothing; C moves state to Running; for 633, the 133 twin works.
      const targetMark = mark === "p" ? "P" : mark === "a" ? "A" : "B"
      const madeUpCode = protocol + ";Z"
      if (targetMark === "A" || targetMark === "P") {
        // Ensure we are not already Running so C proves a real transition into Running; never send A before P.
        let beforeC = await snapshot("pre-c", "")
        if (beforeC.phase === "Running") {
          beforeC = await snapshot("clear-prior-running", osc("133;D;0") + "\r\n")
        }
        if (beforeC.phase === "Running") {
          detail.phases = phases.slice(start)
          return unavailable("Pane stayed Running before C control", detail)
        }
        // Start Running with C; NO D is sent after this before the target A or P mark.
        const afterC = await snapshot("control-c", osc("133;C;cmdline=" + command))
        if (afterC.phase !== "Running") {
          detail.phases = phases.slice(start)
          return unavailable("OSC 133;C control did not move Zellij to Running", detail)
        }
        const afterUnknown = await snapshot("made-up", osc(madeUpCode))
        const afterTarget = await snapshot("target", osc(protocol + ";" + targetMark))
        let twinBefore = "Running"
        let twinAfter = "AtPrompt"
        if (protocol === "633") {
          // For 633;A, also prove the 133;A twin brings Running -> AtPrompt (with NO D before) in the same run.
          const preTwin =
            afterTarget.phase === "Running"
              ? afterTarget
              : await snapshot("pre-twin-c", osc("133;C;cmdline=twin-" + command))
          twinBefore = preTwin.phase ?? ""
          const postTwin = await snapshot("twin-133-a", osc("133;A"))
          twinAfter = postTwin.phase ?? ""
        }
        detail.phases = phases.slice(start)
        const handledBefore = protocol === "633" ? JSON.stringify([beforeC.phase, twinBefore]) : beforeC.phase!
        const handledAfter = protocol === "633" ? JSON.stringify([afterC.phase, twinAfter]) : afterC.phase!
        const handledExpected = protocol === "633" ? JSON.stringify(["Running", "AtPrompt"]) : "Running"
        return {
          status: "measured",
          reader: "state",
          runId,
          detail: { ...detail, columnTested: false, note: "The column wasn't tested." },
          unknown: { before: afterC.phase!, after: afterUnknown.phase! },
          handled: { before: handledBefore, after: handledAfter, expected: handledExpected },
          target: { before: afterUnknown.phase!, after: afterTarget.phase!, expected: "AtPrompt" },
        }
      }

      // B: AtPrompt -> Typing. Prove C works (non-Running -> Running), move to AtPrompt via 133;A,
      // check made-up Z changes nothing, send target B, and for 633;B also prove 133;B twin moves AtPrompt -> Typing.
      let beforeC = await snapshot("pre-c", "")
      if (beforeC.phase === "Running") {
        beforeC = await snapshot("pre-c-prompt", osc("133;A"))
      }
      if (beforeC.phase === "Running") {
        detail.phases = phases.slice(start)
        return unavailable("Pane stayed Running before C control", detail)
      }
      const afterC = await snapshot("control-c", osc("133;C;cmdline=" + command))
      if (afterC.phase !== "Running") {
        detail.phases = phases.slice(start)
        return unavailable("OSC 133;C control did not move Zellij to Running", detail)
      }
      const atPrompt = await snapshot("seed-prompt", osc("133;A"))
      if (atPrompt.phase !== "AtPrompt") {
        detail.phases = phases.slice(start)
        return unavailable("OSC 133;A did not move Zellij to AtPrompt before B", detail)
      }
      const afterUnknown = await snapshot("made-up", osc(madeUpCode))
      const afterTarget = await snapshot("target", osc(protocol + ";B"))
      let twinBefore = "AtPrompt"
      let twinAfter = "Typing"
      if (protocol === "633") {
        const preTwin = afterTarget.phase === "AtPrompt" ? afterTarget : await snapshot("pre-twin-prompt", osc("133;A"))
        twinBefore = preTwin.phase ?? ""
        const postTwin = await snapshot("twin-133-b", osc("133;B"))
        twinAfter = postTwin.phase ?? ""
      }
      detail.phases = phases.slice(start)
      const handledBefore = protocol === "633" ? JSON.stringify([beforeC.phase, twinBefore]) : beforeC.phase!
      const handledAfter = protocol === "633" ? JSON.stringify([afterC.phase, twinAfter]) : afterC.phase!
      const handledExpected = protocol === "633" ? JSON.stringify(["Running", "Typing"]) : "Running"
      return {
        status: "measured",
        reader: "state",
        runId,
        detail: { ...detail, columnTested: false, note: "The column wasn't tested." },
        unknown: { before: atPrompt.phase, after: afterUnknown.phase! },
        handled: { before: handledBefore, after: handledAfter, expected: handledExpected },
        target: { before: afterUnknown.phase!, after: afterTarget.phase!, expected: "Typing" },
      }
    }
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
    if (!before) return unavailable("The pane did not retain the history anchor", { phases })
    const samples = [await sample(0), await sample(1)] as const
    return shellMarkReading({
      featureId,
      effect: folder ? "cwd" : effect,
      control: "mark",
      settings: "default",
      history: { before, after: await saved() },
      samples,
      ...(zellijStateMark ? { note: "The column wasn't tested." } : {}),
    })
  } finally {
    if (restoreFolder) await restoreFolder()
    else write(osc("133;D;0") + "\r\n" + osc("2;" + first.title))
    const deadline = Date.now() + 1500
    let restored = await pane()
    while (
      restored.id === first.id &&
      (restored.title !== first.title || (herdr && restored.pane_cwd !== initialPath)) &&
      Date.now() < deadline
    ) {
      await Bun.sleep(20)
      restored = await pane()
    }
    if (restored.id !== first.id || restored.title !== first.title)
      throw new Error("The pane title did not return after the shell marks")
    if (folder && ((restored.command_state as State | undefined)?.cwd?.path ?? restored.pane_cwd) !== initialPath)
      throw new Error("The original pane folder was not restored")
  }
}
