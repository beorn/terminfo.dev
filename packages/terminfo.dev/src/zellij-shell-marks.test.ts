import { afterEach, expect, test, vi } from "vitest"
import { gradeAppSemanticState } from "../../probe-defs/src/app-semantic-state.ts"
import * as terminalOwnership from "./owned-terminal.ts"
import { readPaneMarks } from "./pane-shell-marks.ts"
import { runProbeBatch } from "./probes/unified.ts"

const originalWrite = process.stdout.write
afterEach(() => {
  process.stdout.write = originalWrite
  vi.restoreAllMocks()
})

// @failure An old command, a title fence alone, a disturbed Z control, a D sent before A/P, or A sent before P decides a shell mark.
// @level l1
// @consumer The owned Zellij pane's command_state reader and `runProbeBatch`.
function terminal(ignore = "", loseHistory = false, opts: { disturbOnZ?: boolean; ignoreOnTrial?: number } = {}) {
  let title = "Pane #1"
  let phase = "AtPrompt"
  let text = ""
  let line = ""
  let explicit = ""
  let running: null | { command: { source: string; text: string } } = null
  let last: null | { exit_code: number | null; command: { source: string; text: string } } = null
  let screen = "older"
  let historyReads = 0
  let targetHits = 0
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
        if (code !== "133" && code !== "633") continue
        if (action === "Z") {
          if (opts.disturbOnZ) phase = "Finished"
          continue
        }
        if (ignore && body.startsWith(ignore)) {
          if (opts.ignoreOnTrial === undefined || targetHits++ === opts.ignoreOnTrial) continue
        }
        if (action === "A" || (code === "133" && action === "P")) {
          // Matches zellij-server/src/attention/tracker.rs:761-784: PromptShown finishes any Running command and enters AtPrompt.
          if (phase === "Running" && running) {
            last = { command: running.command, exit_code: null }
          }
          text = line = explicit = ""
          running = null
          phase = "AtPrompt"
        }
        if (action === "B") {
          text = ""
          if (phase !== "Running") phase = "Typing"
        }
        if (action === "E") explicit = arg!
        if (action === "C") {
          const cmdline = arg?.startsWith("cmdline=") ? arg.slice("cmdline=".length) : ""
          line = cmdline || text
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
  "Piece 43 Step 4: Zellij %s grades Supported from command_state.phase, notes column wasn't tested, and sends 133/633;Z control",
  async (id) => {
    const model = terminal()
    const graded = await measure(id, model)
    expect(graded.observation?.outcome).toBe("supported")
    expect(graded.observation?.note).toContain("The column wasn't tested.")
    const protocol = id.includes("633") ? "633" : "133"
    const joined = model.writes.join("")
    expect(joined).toContain(`\x1b]${protocol};Z\x07`)
    // A and P bring Running -> AtPrompt with NO D sent between C and the target mark.
    if (id.endsWith("-a") || id.endsWith("-p")) {
      const targetSeq = `\x1b]${protocol};${id.endsWith("-p") ? "P" : "A"}\x07`
      const targetIdx = joined.indexOf(targetSeq)
      expect(targetIdx).toBeGreaterThan(0)
      const beforeTarget = joined.slice(0, targetIdx)
      expect(beforeTarget).toContain("\x1b]133;C;")
      expect(beforeTarget).not.toContain("\x1b]133;D;")
      expect(beforeTarget).not.toContain("\x1b]633;D;")
    }
    // 133;P goes through its own branch in Zellij shell.rs:148-151, so it must NEVER send 133;A or 633;A before P.
    if (id === "osc133-p") {
      expect(joined).not.toContain("\x1b]133;A\x07")
      expect(joined).not.toContain("\x1b]633;A\x07")
    }
  },
)

test("Piece 43 Step 4: Zellij 133/633 A, B, P grade Unsupported when target stays in before-state while C (and 133 twin for 633) work", async () => {
  expect((await measure("osc133-a", terminal("133;A"))).observation?.outcome).toBe("unsupported")
  expect((await measure("osc133-p", terminal("133;P"))).observation?.outcome).toBe("unsupported")
  expect((await measure("osc133-b", terminal("133;B"))).observation?.outcome).toBe("unsupported")
  expect((await measure("osc633-a", terminal("633;A"))).observation?.outcome).toBe("unsupported")
  expect((await measure("osc633-b", terminal("633;B"))).observation?.outcome).toBe("unsupported")
})

test("Piece 43 Step 4 safeguards: disturbed Z, failed C, failed 133 twin for 633, lost history, or mixed trials stay Open", async () => {
  // 1) Made-up 133;Z / 633;Z changes state -> Open
  expect((await measure("osc133-a", terminal("", false, { disturbOnZ: true }))).observation).toBeUndefined()
  expect((await measure("osc133-p", terminal("", false, { disturbOnZ: true }))).observation).toBeUndefined()
  expect((await measure("osc633-b", terminal("", false, { disturbOnZ: true }))).observation).toBeUndefined()

  // 2) C fails to move to Running -> Open
  expect((await measure("osc133-a", terminal("133;C"))).observation).toBeUndefined()
  expect((await measure("osc133-p", terminal("133;C"))).observation).toBeUndefined()
  expect((await measure("osc133-b", terminal("133;C"))).observation).toBeUndefined()

  // 3) For 633;A / 633;B, failed 133 twin blocks No (stays Open)
  expect((await measure("osc633-a", terminal("133;A"))).observation).toBeUndefined()
  expect((await measure("osc633-b", terminal("133;B"))).observation).toBeUndefined()

  // 4) Lost history anchor -> Open
  expect((await measure("osc133-p", terminal("", true))).observation).toBeUndefined()

  // 5) Mixed trials (fails on trial 0, passes on trial 1) -> Open
  expect((await measure("osc133-p", terminal("133;P", false, { ignoreOnTrial: 0 }))).observation).toBeUndefined()
})

test(
  "Piece 43 Step 4 through runProbeBatch: all 5 Zellij shell-mark rows store Supported with column-untested note (133;P first, no 133;A before it)",
  { timeout: 15_000 },
  async () => {
    vi.spyOn(terminalOwnership, "ownedTerminalVerifiedFor").mockReturnValue(true)
    process.stdout.write = ((chunk: string | Uint8Array) => {
      const text = Buffer.from(chunk).toString("utf8")
      if (text.includes("\x1b[6n")) {
        queueMicrotask(() => process.stdin.emit("data", Buffer.from("\x1b[1;1R")))
      }
      if (text.includes("\x1b[c")) {
        queueMicrotask(() => process.stdin.emit("data", Buffer.from("\x1b[?62;22c")))
      }
      return true
    }) as typeof process.stdout.write
    const model = terminal()
    const owned = {
      geometrySource: "stty size on a /proc/self/fd reopen of the verified output device" as const,
      geometryAtGrant: {
        status: "measured" as const,
        at: "2026-12-31T08:00:00.000Z",
        rows: 24,
        cols: 80,
        stdout: "24 80\n",
        stderr: "",
        source: "stty size on a /proc/self/fd reopen of the verified output device" as const,
      },
      summary: "{}",
      readGeometry: async () => owned.geometryAtGrant,
      dispose: async () => {},
      readAppSemanticState: async (featureId: string) =>
        readPaneMarks({ ...model, mux: "zellij", featureId, runId: "zellij-run-1" }),
    }
    const ids = [
      "extensions.osc133-p",
      "extensions.osc133-a",
      "extensions.osc133-b",
      "extensions.osc633-a",
      "extensions.osc633-b",
    ]
    const batch = await runProbeBatch({
      ids,
      ownedTerminal: owned,
      subject: { kind: "mux", id: "zellij", os: "linux", version: "0.46.1", outerTerminal: "kitty" },
    })
    for (const id of ids) {
      expect(batch.results.find((entry) => entry.featureId === id)?.status).toBe("supported")
      expect(batch.observations.find((entry) => entry.featureId === id)?.note).toContain("The column wasn't tested.")
    }
    // Confirm 133;P ran cleanly before any 133;A was written to the pane
    const joined = model.writes.join("")
    expect(joined.indexOf("\x1b]133;P\x07")).toBeGreaterThan(-1)
    expect(joined.indexOf("\x1b]133;P\x07")).toBeLessThan(joined.indexOf("\x1b]133;A\x07"))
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
