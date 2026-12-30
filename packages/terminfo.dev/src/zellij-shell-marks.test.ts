import { expect, test } from "vitest"
import { gradeAppSemanticState } from "../../probe-defs/src/app-semantic-state.ts"
import { readPaneMarks } from "./pane-shell-marks.ts"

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
  const reading = await readPaneMarks({ ...model, mux: "zellij", featureId: "extensions." + id, runId: "run" })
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

function folderPane(ignore = "", restore = true, local = true) {
  const model = terminal()
  let cwd = { path: "/private/example", source: "Osc7", is_local: local }
  const observe = (text: string) => {
    for (const [, code, value] of text.matchAll(/\x1b\](7|633|7999);([^\x07]+)\x07/g)) {
      if (code === ignore) continue
      if (ignore === "targets" && (value === "file:///usr" || value === "file:///etc")) continue
      if (code === "7") cwd = { path: new URL(value!).pathname, source: "Osc7", is_local: true }
      if (code === "633" && value!.startsWith("P;Cwd="))
        cwd = { path: value!.slice(6), source: "Vscode", is_local: true }
    }
  }
  return {
    ...model,
    write(text: string) {
      observe(text)
      model.write(text)
    },
    async privateWrite(text: string) {
      if (restore) observe(text)
      model.write(text)
      model.writes.pop()
    },
    async pane() {
      const pane = await model.pane()
      return { ...pane, command_state: { ...pane.command_state, cwd } }
    },
  }
}

test.each(["osc7-cwd", "osc633-p"])(
  "%s reads two distinct pane folders and privately restores the original",
  async (id) => {
    const model = folderPane()
    const result = await measure(id, model)
    expect(result.observation?.outcome).toBe("supported")
    expect((await model.pane()).command_state.cwd.path).toBe("/private/example")
    expect(JSON.stringify([result, model.writes])).not.toContain("/private/example")
    expect(model.writes.filter((s) => s.includes("7999;"))).toHaveLength(2)
  },
)

test("folder results need a working control and successful restoration", async () => {
  expect((await measure("osc633-p", folderPane("633"))).observation?.outcome).toBe("unsupported")
  expect((await measure("osc633-p", folderPane("7"))).observation).toBeUndefined()
  expect((await measure("osc7-cwd", folderPane("7"))).observation).toBeUndefined()
  await expect(measure("osc7-cwd", folderPane("", false))).rejects.toThrow("folder")
})

test("OSC 7 moving the control but ignoring both targets stays open", async () => {
  const model = folderPane("targets")
  expect((await measure("osc7-cwd", model)).observation).toBeUndefined()
  expect(model.writes.filter((s) => s.includes("7;file:///var"))).toHaveLength(2)
  expect((await model.pane()).command_state.cwd.path).toBe("/private/example")
})

test("a remote starting folder prevents any pane write", async () => {
  const model = folderPane("", true, false)
  expect((await measure("osc633-p", model)).observation).toBeUndefined()
  expect(model.writes).toEqual([])
})

// @failure A process cwd, an old title or a partial read could be mistaken for the pane's own folder.
// @level l1
// @consumer The two directory probes on an owned Herdr pane.
function herdrFolder(ignore = "") {
  const model = folderPane(ignore)
  return {
    ...model,
    mux: "herdr" as const,
    runId: "trial",
    async pane() {
      const p = await model.pane()
      return { id: "p1", title: p.title, pane_cwd: p.command_state.cwd.path }
    },
  }
}

test.each([
  ["extensions.osc7-cwd", "", "supported"],
  ["extensions.osc633-p", "", "supported"],
  ["extensions.osc633-p", "633", "unsupported"],
])("Herdr %s with %s ignored gives %s from its pane folder", async (featureId, ignore, expected) => {
  const model = herdrFolder(ignore)
  const result = await readPaneMarks({ ...model, featureId })
  expect(gradeAppSemanticState(result).observation?.outcome).toBe(expected)
  expect(JSON.stringify([model.writes, result])).not.toContain("/private/example")
  expect(await model.pane()).toEqual({ id: "p1", title: "Pane #1", pane_cwd: "/private/example" })
})

test("without a working OSC 7 control Herdr cannot give a negative", async () => {
  const model = herdrFolder("7")
  const result = await readPaneMarks({ ...model, featureId: "extensions.osc633-p" })
  expect(gradeAppSemanticState(result).observation).toBeUndefined()
  expect(model.writes.some((bytes) => bytes.includes("633;P"))).toBe(false)
})

test("an unsettled Herdr folder following a title fence stays open", async () => {
  const model = herdrFolder("633")
  const firstRead = new Set<string>()
  const result = await readPaneMarks({
    ...model,
    featureId: "extensions.osc633-p",
    async pane() {
      const snapshot = await model.pane()
      const target = model.writes.at(-1)?.match(/633;P;Cwd=([^\x07]+)/)?.[1]
      if (target && snapshot.title !== "Pane #1") {
        if (firstRead.has(target)) return { ...snapshot, pane_cwd: target }
        firstRead.add(target)
      }
      return snapshot
    },
  })
  expect([...firstRead]).toEqual(["/nix/store", "/etc"])
  expect(gradeAppSemanticState(result).observation).toBeUndefined()
})
