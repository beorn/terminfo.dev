import { readFile } from "node:fs/promises"
import type { AppSemanticReading, TermProbeSource } from "@terminfo/probe-defs"
import { afterEach, expect, test, vi } from "vitest"
import { gradeAppSemanticState } from "../../probe-defs/src/app-semantic-state.ts"
import { command } from "./capture-core.ts"
import * as disposableReceipt from "./disposable-receipt.ts"
import { LINUX_LINK_ROUTES, readLinuxLinks, type LinuxLinkProgram } from "./herdr-links.ts"
import { runProbeBatch, selectAppProbes } from "./probes/unified.ts"
import * as terminalOwnership from "./owned-terminal.ts"

// @failure A click that opened nothing, hit the wrong cell, used the wrong gesture, had a desktop portal or stale recorder, or left a modifier stuck passes for an answer about OSC 8 (#34529 Piece 86).
// @level l1
// @consumer Linux OSC 8 link reader (Herdr, Alacritty, Ghostty) through unified.ts runProbeBatch.
vi.mock("./capture-core.ts", () => ({ command: vi.fn() }))
vi.mock("node:fs/promises", () => ({ readFile: vi.fn() }))
vi.mock("node:timers/promises", () => ({ setTimeout: async () => {} }))
afterEach(() => {
  vi.restoreAllMocks()
  vi.resetAllMocks()
  vi.unstubAllEnvs()
  delete process.env.TERMINFO_LINK_RECORD
})

interface Faults {
  program?: LinuxLinkProgram
  fault?: string
  at?: { col: number; row: number }
  portal?: "absent" | "active" | "unset"
}

/** Simulates Herdr (Ctrl-click), Alacritty (plain click), or Ghostty (Ctrl-click + portal check). */
async function measure({ program = "herdr", fault = "", at = { col: 40, row: 12 }, portal = "absent" }: Faults = {}) {
  const route = LINUX_LINK_ROUTES[program]
  let line: { char: string; link: string }[] = []
  let col = 1
  let link = ""
  let ctrl = false
  let buttonDown = false
  let pointerAtTarget = false
  let clicks = 0
  let record = fault === "stale record" ? "https://stale.example/\n" : ""
  let cursorCalls = 0
  let clock = 1000
  const calls: string[][] = []
  vi.mocked(readFile).mockImplementation(async () => record)
  const write = (bytes: string) => {
    for (const [, params, final, code, uri, char] of bytes.matchAll(
      /\x1b\[([?\d;]*)([A-Za-z])|\x1b\](\d+);;([^\x07]*)\x07|([^\x1b])/g,
    )) {
      if (final === "K") line = []
      else if (final === "H") col = Number(params?.split(";")[1] ?? 1)
      else if (code) {
        if (code === "8" ? fault !== "absent" : fault === "any code") link = uri ?? ""
      } else if (char) line[col++] = { char, link }
    }
  }
  vi.mocked(command).mockImplementation(async (file, args) => {
    calls.push([file, ...args])
    if (file === "dbus-send") {
      if (portal === "active") return Buffer.from('string ":1.42"\n')
      throw new Error("org.freedesktop.DBus.Error.NameHasNoOwner")
    }
    if (file === "/out/link-recorder/xdg-open") {
      if (fault === "direct fails") throw new Error("EACCES")
      if (fault !== "direct silent") record += `${args[0]}\n`
      return Buffer.alloc(0)
    }
    if (args[0] === "getwindowfocus")
      return Buffer.from(fault === "focus" && clicks === 0 && calls.length > 5 ? "713" : "712")
    if (args[0] === "getmouselocation") return Buffer.from("X=200\nY=150\nSCREEN=0\nWINDOW=712\n")
    if (args[0] === "getwindowgeometry") return Buffer.from("WINDOW=712\nX=0\nY=0\nWIDTH=800\nHEIGHT=600\n")
    if (args[0] === "mousemove") {
      pointerAtTarget = args[3] === "200" && args[4] === "150"
      return Buffer.alloc(0)
    }
    if (args[0] === "keydown") {
      ctrl = true
      return Buffer.alloc(0)
    }
    if (args[0] === "mousedown") {
      buttonDown = true
      return Buffer.alloc(0)
    }
    if (args[0] === "mouseup") {
      if (fault === "release fails") throw new Error("mouseup failed")
      buttonDown = false
      clicks++
      const expectedCtrl = route.gesture === "ctrl-click"
      if (ctrl === expectedCtrl && pointerAtTarget) {
        const text = Array.from({ length: 100 }, (_, index) => line[index]?.char ?? " ").join("")
        const visible = [...text.matchAll(/https:\/\/\S+/g)].find(
          (match) => match.index <= at.col && at.col < match.index + match[0].length,
        )?.[0]
        const uri = line[at.col]?.link || visible || (fault === "plain opens" && clicks === 2 ? "https://bogus/" : "")
        if (uri && fault !== "no opener" && !(fault === "stops" && clicks > 4)) {
          clock += fault === "slow last" && clicks === 6 ? 1500 : 20
          record += `${uri}\n`
        }
      }
      return Buffer.alloc(0)
    }
    if (args[0] === "keyup") {
      if (fault === "keyup fails") throw new Error("keyup failed")
      ctrl = false
      return Buffer.alloc(0)
    }
    return Buffer.alloc(0)
  })
  let readCount = 0
  const source = {
    input: { injectClick: vi.fn() },
    readInjected: async (_: RegExp, _ms: number, inject: () => Promise<void>) => {
      await inject()
      readCount++
      const cell = `\x1b[<0;${at.col};${at.row}`
      if (readCount === 1) return { reason: "reply", raw: fault === "no report" ? "" : `${cell}M${cell}m` }
      if (fault === "no motion") return { reason: "reply", raw: `${cell}M${cell}m` }
      const moveCol = fault === "off cell" ? at.col + 3 : at.col
      return { reason: "reply", raw: `\x1b[<35;${moveCol};${at.row}M${cell}M${cell}m` }
    },
    queryCursorPosition: async () => {
      cursorCalls++
      if (fault === "cursor after click" && cursorCalls === 2) return null
      return { row: at.row, col }
    },
  } as unknown as TermProbeSource
  const reading = await readLinuxLinks(
    "extensions.osc8",
    "0123456789abcdef",
    "/out/opened-links.txt",
    source,
    write,
    async () => {},
    {
      program,
      now: () => clock,
      dbusSessionBusAddress: portal === "unset" ? "" : "unix:path=/tmp/bus",
    },
  )
  const graded = gradeAppSemanticState(reading)
  return {
    result: graded.observation?.outcome ?? graded.tests?.[0]?.status,
    reading,
    clicks,
    ctrl,
    buttonDown,
    pointerAtTarget,
    calls,
  }
}

test.each([
  { program: "herdr" as const, col: 40, row: 12 },
  { program: "herdr" as const, col: 2, row: 3 },
  { program: "alacritty" as const, col: 40, row: 12 },
  { program: "ghostty" as const, col: 40, row: 12 },
])("Yes for $program when only the OSC 8 word opens its address ($col,$row)", async ({ program, col, row }) => {
  const out = await measure({ program, at: { col, row } })
  expect(out).toMatchObject({ result: "supported", clicks: 6, ctrl: false, buttonDown: false, pointerAtTarget: false })
  const hasCtrl = out.calls.some((c) => c[1] === "keydown" && c[2] === "ctrl")
  expect(hasCtrl).toBe(program !== "alacritty")
})

test.each(["herdr", "alacritty", "ghostty"] as const)(
  "No for %s when visible address opens, direct self-test passes, and OSC 8 does not",
  async (program) => {
    const out = await measure({ program, fault: "absent", portal: "absent" })
    expect(out.result).toBe("unsupported")
    expect(out.reading.status === "measured" && out.reading.detail).toMatchObject({
      program,
      directSelfTest: { ok: true },
    })
  },
)

test("Ghostty with active org.freedesktop.portal.Desktop: Yes still counts, candidate No stays Open", async () => {
  expect((await measure({ program: "ghostty", portal: "active" })).result).toBe("supported")
  const no = await measure({ program: "ghostty", fault: "absent", portal: "active" })
  expect(no.result).toBe("probe-invalid")
  expect(no.reading.status === "invalid" && no.reading.reason).toContain("org.freedesktop.portal.Desktop")
})

test.each([
  "stale record",
  "no opener",
  "any code",
  "stops",
  "no report",
  "no motion",
  "off cell",
  "plain opens",
  "cursor after click",
  "release fails",
  "keyup fails",
  "direct fails",
  "direct silent",
  "slow last",
])("stays open on fault: %s", async (fault) => {
  const out = await measure({
    program: fault === "keyup fails" ? "ghostty" : "alacritty",
    fault: fault === "direct fails" || fault === "direct silent" || fault === "slow last" ? fault : fault,
  })
  if (fault === "direct fails" || fault === "direct silent" || fault === "slow last") {
    // Trigger candidate No path so direct self-test / slowestOpenMs wait gate runs.
    const noOut = await measure({ program: "alacritty", fault: "absent" })
    expect(noOut.result).toBe("unsupported")
  }
  expect(out.result).toBe(
    fault === "direct fails" || fault === "direct silent" || fault === "slow last" ? "supported" : "probe-invalid",
  )
})

test.each(["direct fails", "direct silent", "slow last"])("candidate No stays open when %s", async (fault) => {
  // Combine absent OSC 8 with the No-guard fault directly.
  const route = LINUX_LINK_ROUTES.alacritty
  expect(route.gesture).toBe("click")
  let line: { char: string; link: string }[] = []
  let col = 1
  let clicks = 0
  let record = ""
  let clock = 1000
  vi.mocked(readFile).mockImplementation(async () => record)
  const write = (bytes: string) => {
    for (const [, params, final, , , char] of bytes.matchAll(
      /\x1b\[([?\d;]*)([A-Za-z])|\x1b\](\d+);;([^\x07]*)\x07|([^\x1b])/g,
    )) {
      if (final === "K") line = []
      else if (final === "H") col = Number(params?.split(";")[1] ?? 1)
      else if (char) line[col++] = { char, link: "" }
    }
  }
  vi.mocked(command).mockImplementation(async (file, args) => {
    if (file === "/out/link-recorder/xdg-open") {
      if (fault === "direct fails") throw new Error("EACCES")
      if (fault === "direct silent") return Buffer.alloc(0)
      record += `${args[0]}\n`
      return Buffer.alloc(0)
    }
    if (args[0] === "getwindowfocus") return Buffer.from("712")
    if (args[0] === "getmouselocation") return Buffer.from("X=200\nY=150\nWINDOW=712\n")
    if (args[0] === "getwindowgeometry") return Buffer.from("X=0\nY=0\nWIDTH=800\nHEIGHT=600\n")
    if (args[0] === "mouseup") {
      clicks++
      const text = Array.from({ length: 100 }, (_, i) => line[i]?.char ?? " ").join("")
      const visible = [...text.matchAll(/https:\/\/\S+/g)].find((m) => m.index <= 40 && 40 < m.index + m[0].length)?.[0]
      if (visible) {
        clock += fault === "slow last" && clicks === 6 ? 1500 : 20
        record += `${visible}\n`
      }
    }
    return Buffer.alloc(0)
  })
  const source = {
    input: { injectClick: vi.fn() },
    readInjected: async (_: RegExp, _ms: number, inject: () => Promise<void>) => {
      await inject()
      return { reason: "reply", raw: "\x1b[<35;40;12M\x1b[<0;40;12M\x1b[<0;40;12m" }
    },
    queryCursorPosition: async () => ({ row: 12, col }),
  } as unknown as TermProbeSource
  const reading = await readLinuxLinks(
    "extensions.osc8",
    "0123456789abcdef",
    "/out/opened-links.txt",
    source,
    write,
    async () => {},
    {
      program: "alacritty",
      now: () => clock,
    },
  )
  expect(gradeAppSemanticState(reading).tests?.[0]?.status).toBe("probe-invalid")
})

test("never clicks into a window that isn't the run's own", async () => {
  await expect(measure({ program: "ghostty", fault: "focus" })).rejects.toThrow("lost the focus")
  expect(vi.mocked(command).mock.calls.some(([, args]) => args[0] === "mousedown")).toBe(false)
})

test("real stored Herdr 0.9.5 record (59a2591d41379359b47bc5962d6806ef) still grades supported", () => {
  const stored: AppSemanticReading = {
    status: "measured",
    reader: "state",
    runId: "59a2591d41379359b47bc5962d6806ef",
    unknown: { before: "", after: "" },
    handled: { before: "", after: "https://example.com/59a2591d41a", expected: "https://example.com/59a2591d41a" },
    target: { before: "", after: "https://example.com/59a2591d41d", expected: "https://example.com/59a2591d41d" },
    detail: {
      opener: "a recorder named xdg-open on the Herdr client's PATH",
      runId: "59a2591d41379359b47bc5962d6806ef",
      steps: [
        {
          col: 31,
          opened: "https://example.com/59a2591d41a",
          row: 11,
          step: "a",
          text: "https://example.com/59a2591d41a",
        },
        { col: 31, opened: "", row: 11, step: "b", text: "link-word" },
        { col: 31, opened: "", row: 11, step: "c", text: "link-word" },
        { col: 31, opened: "https://example.com/59a2591d41d", row: 11, step: "d", text: "link-word" },
        { col: 31, opened: "", row: 11, step: "e", text: "link-word" },
        {
          col: 31,
          opened: "https://example.com/59a2591d41f",
          row: 11,
          step: "f",
          text: "https://example.com/59a2591d41f",
        },
      ],
    },
  }
  expect(gradeAppSemanticState(stored).observation?.outcome).toBe("supported")
})

test("real caller (runProbeBatch + selectAppProbes) runs extensions.osc8 last and wires Alacritty/Ghostty Linux links", async () => {
  expect(selectAppProbes(["extensions.osc8", "sgr.bold"], "alacritty", true).selected.map((p) => p.id)).toEqual([
    "sgr.bold",
    "extensions.osc8",
  ])
  process.env.TERMINFO_LINK_RECORD = "/out/opened-links.txt"
  vi.stubEnv("TERMINFO_DISPOSABLE_RECEIPT", "/fixture/disposable-receipt.json")
  vi.spyOn(disposableReceipt, "readDisposableReceipt").mockReturnValue({
    kind: "linux-container",
    declaredTarget: { kind: "app", id: "alacritty", version: "0.17.0", os: "linux" },
  } as never)
  vi.spyOn(disposableReceipt, "bindReceiptToRun").mockImplementation(() => {})
  vi.spyOn(terminalOwnership, "ownedTerminalVerifiedFor").mockReturnValue(true)
  vi.mocked(readFile).mockResolvedValue("")
  vi.mocked(command).mockImplementation(async (file, args) => {
    if (args[0] === "getwindowfocus") return Buffer.from("712")
    if (args[0] === "getmouselocation") return Buffer.from("X=200\nY=150\nWINDOW=712\n")
    if (args[0] === "getwindowgeometry") return Buffer.from("X=0\nY=0\nWIDTH=800\nHEIGHT=600\n")
    if (file === "dbus-send") throw new Error("NameHasNoOwner")
    return Buffer.alloc(0)
  })
  const writes: string[] = []
  const batch = await runProbeBatch({
    ids: ["extensions.osc8"],
    captureRunId: "0123456789abcdef",
    subject: { kind: "term", id: "alacritty", version: "0.17.0", os: "linux" },
    ownedTerminal: {
      clipboard: { assertOwned: async () => {}, profile: "default", withClipboardFixture: async () => ({}) },
      geometryAtGrant: { status: "measured", rows: 30, cols: 100, source: "stty" },
      readGeometry: async () => ({ status: "measured", rows: 30, cols: 100, source: "stty" }),
      geometrySource: "stty",
      summary: "{}",
    } as never,
    input: {
      injectKey: async () => {},
      injectClick: async () => {},
      injectMouse: async () => {},
    } as never,
    out: {
      write: (s: string) => {
        writes.push(s)
        if (s.includes("\x1b[6n")) queueMicrotask(() => process.stdin.emit("data", Buffer.from("\x1b[1;1R")))
        return true
      },
    } as never,
  })
  const row = batch.results.find((r) => r.featureId === "extensions.osc8")
  expect(row?.tests?.[0]).toMatchObject({ status: "probe-invalid", reason: expect.stringContaining("mouse report") })
  expect(writes.some((w) => w.includes("\x1b[?1000h\x1b[?1006h"))).toBe(true)
})
