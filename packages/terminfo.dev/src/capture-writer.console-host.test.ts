/**
 * @consumer packages/terminfo.dev/src/capture-writer.ts finalizeCollectedDraft, every collector's shared writer.
 * Requirement (#45556, @cpo/term via @chief 8fea5f58): on Windows, the console sits between the probe and the terminal
 *   and can answer, swallow or redraw a command itself, so any result it could have caused reads To do (probe-todo) —
 *   whatever the result's status and whether it came from a query reply or the screen. conhost.exe is the console host
 *   itself, so its own results are not held.
 * @failure a Windows result read from the screen, or an Untestable result, keeps its status though the console host could
 *   have caused it (WezTerm 20240203-110809 read Unsupported for mode 1047 on Windows, Supported on macOS).
 * @level unit (the writer's own hold; no terminal, no run files)
 * @testonly none
 */
import type { CapturedRunDraft, ProbeResult } from "@terminfo/probe-defs"
import { expect, test } from "vitest"
import { finalizeCollectedDraft } from "./capture-writer.ts"
import { consoleHostFromTable, readConsolePassThrough } from "./windows-console-cells.ts"
import type { Kernel32 } from "./windows-kernel32.ts"

const declaredUntestable = {
  status: "untestable",
  criterionBranch: "headless-observable-review",
  tests: [
    {
      id: "declared-untestable",
      status: "untestable",
      attempt: { scope: "none" },
      reason: "no reader in this embedding",
    },
  ],
} satisfies Partial<ProbeResult>
const unsupported = {
  status: "unsupported",
  tests: [{ id: "reply", status: "unsupported", attempt: { scope: "none" } }],
} satisfies Partial<ProbeResult>
const supported = {
  status: "supported",
  tests: [{ id: "reply", status: "supported", attempt: { scope: "none" } }],
} satisfies Partial<ProbeResult>

function draft(
  id: string,
  os: string,
  result: Partial<ProbeResult>,
  rawReplies: Record<string, string> = {},
  kind: "term" | "mux" = "term",
): CapturedRunDraft {
  return {
    schemaVersion: 4,
    source: { kind: "live" },
    runId: "45556-hold",
    suiteId: "45556",
    probeHash: "45556",
    sourceRevision: "0".repeat(40),
    intendedSubject: { kind, id },
    subject: {
      kind,
      id,
      version: "1",
      os,
      osVersion: null,
      outerTerminal: null,
      mux: null,
      config: null,
      permissions: null,
    },
    identity: "verified",
    measuredAt: "2026-12-16T20:00:00.000Z",
    origin: { kind: "collector" },
    rawReplies,
    assertions: [],
    screenshotRefs: [],
    results: [
      {
        featureId: "extensions.osc666-termprop",
        attempt: { scope: "none" },
        status: "probe-todo",
        tests: [],
        ...result,
      },
    ],
  }
}
const settled = (run: CapturedRunDraft) => finalizeCollectedDraft(run).results[0]!

test("a declared Untestable read from the screen becomes To do on Windows", () => {
  const result = settled(
    draft(
      "wezterm",
      "windows",
      { ...declaredUntestable, assertionType: "screenshot" },
      {
        "collector.terminalOwnership": JSON.stringify({
          windowsHosted: { consoleHost: { image: "OpenConsole.exe" } },
        }),
      },
    ),
  )
  expect(result.status).toBe("probe-todo")
  // One sentence true of every console version, the 1.22 pass-through layer included.
  expect(result.reason).toBe(
    "This run doesn't show that the Windows console host OpenConsole.exe passed the commands on unchanged, so the result can't be pinned to the terminal.",
  )
})

test("an Unsupported read from the screen becomes To do on Windows", () => {
  const result = settled(draft("wezterm", "windows", { ...unsupported, assertionType: "screenshot" }))
  expect(result.status).toBe("probe-todo")
})

test.each(["term", "mux"] as const)("Windows %s screenshots leave a Supported text style To do", (kind) => {
  const result = settled(
    draft("fixture", "windows", { ...supported, featureId: "sgr.faint", assertionType: "screenshot" }, {}, kind),
  )
  expect(result.status).toBe("probe-todo")
  expect(result.tests).toContainEqual(supported.tests[0])
})

test("an Untestable query result with no stored reply becomes To do on Windows", () => {
  const result = settled(draft("alacritty", "windows", { ...declaredUntestable, assertionType: "query_reply" }))
  expect(result.status).toBe("probe-todo")
})

test("a query record without query observations cannot support a Windows result", () => {
  const run = draft(
    "wezterm",
    "windows",
    { ...supported, assertionType: "query_reply", rawReplyRef: "r1" },
    { r1: JSON.stringify({ queries: [] }) },
  )
  expect(settled(run).status).toBe("probe-todo")
})

test("a fresh capture that cites a missing Windows query reply fails", () => {
  const run = draft("wezterm", "windows", { ...supported, assertionType: "query_reply", rawReplyRef: "lost" })
  expect(() => finalizeCollectedDraft(run)).toThrow("cites raw reply lost, which the run lacks")
})

test("the console host's own results and other systems keep their status", () => {
  expect(settled(draft("conhost", "windows", { ...declaredUntestable, assertionType: "screenshot" })).status).toBe(
    "untestable",
  )
  expect(settled(draft("wezterm", "macos", { ...declaredUntestable, assertionType: "screenshot" })).status).toBe(
    "untestable",
  )
})

const marker = "141c6469408b4453590acd184c3a04e1"
const environment = { status: "measured", present: false, value: "", runId: marker, launchMarker: marker }
const fromEnvironment = (reading: object, assertionType = "process_environment", kind: "term" | "mux" = "term") =>
  settled(
    draft(
      "wezterm",
      "windows",
      {
        ...unsupported,
        featureId: "device.term-features",
        assertionType: assertionType as ProbeResult["assertionType"],
        rawReplyRef: "read",
      },
      { read: JSON.stringify(reading) },
      kind,
    ),
  ).status

test("what the child's own environment shows counts on Windows when this run's marker was in the same reading", () => {
  expect(fromEnvironment(environment)).toBe("unsupported")
})

test.each([
  ["no marker", { ...environment, launchMarker: undefined }],
  ["another run's marker", { ...environment, launchMarker: "f".repeat(32) }],
  ["neither marker nor run", { ...environment, launchMarker: undefined, runId: undefined }],
  ["an empty marker", { ...environment, launchMarker: "", runId: "" }],
  ["no reading", { ...environment, status: "unavailable" }],
])("an environment result with %s stays To do on Windows", (_case, reading) => {
  expect(fromEnvironment(reading)).toBe("probe-todo")
})

test("the marker excuses neither a result read from the screen nor one inside a multiplexer", () => {
  expect(fromEnvironment(environment, "screenshot")).toBe("probe-todo")
  expect(fromEnvironment(environment, "process_environment", "mux")).toBe("probe-todo")
})

test("a console host under the shell is named when the terminal has no direct host child", () => {
  const table = [
    { pid: 100, ppid: 1, comm: "mintty.exe" },
    { pid: 101, ppid: 100, comm: "bash.exe" },
    { pid: 102, ppid: 101, comm: "conhost.exe" },
  ]
  expect(consoleHostFromTable(100, table)).toEqual({
    status: "named",
    host: { image: "conhost.exe", pid: 102, ppid: 101 },
  })
})

test.each([
  [supported, "supported"],
  [unsupported, "probe-todo"],
] as const)("a reply after DA1 with initial status $status settles as %s on Windows", (observed, expected) => {
  const stored = JSON.stringify({ queries: [{ sequence: "\u001b[?1047$p\u001b[c", raw: "\u001b[?62;cX" }] })
  const result = settled(
    draft("wezterm", "windows", { ...observed, assertionType: "query_reply", rawReplyRef: "r1" }, { r1: stored }),
  )
  expect(result.status).toBe(expected)
})

/** @failure A Windows Terminal row counts without the proof, in the same run, that its console host hands commands on (#45872). */
const files = {
  status: "named",
  terminalPath: "D:\\a\\_temp\\windows-terminal\\WindowsTerminal.exe",
  hostPath: "D:\\a\\_temp\\windows-terminal\\OpenConsole.exe",
  hostVersion: "1.25.261109001",
  hostSha256: `sha256:${"b".repeat(64)}`,
}
function passThroughRun(
  change: {
    files?: object
    version?: string
    app?: string
    sixel?: Partial<ProbeResult>
    row?: Partial<ProbeResult>
    writes?: string[]
  } = {},
): ProbeResult {
  const run = draft(
    change.app ?? "windows-terminal",
    "windows",
    { ...supported, featureId: "text.overwrite", assertionType: "buffer_state", rawReplyRef: "row", ...change.row },
    {
      row: JSON.stringify({ writes: change.writes ?? ["AB", "\u001b[1;2HX"] }),
      "collector.terminalOwnership": JSON.stringify({ windowsHosted: { passThrough: { ...files, ...change.files } } }),
    },
  )
  run.subject.version = change.version ?? files.hostVersion
  const frame = { kind: "pixels", role: "target", label: "sixel" } as NonNullable<ProbeResult["frames"]>[number]
  run.results.push({
    featureId: "extensions.sixel",
    status: "supported",
    attempt: { scope: "none" },
    tests: [{ id: "criterion", status: "supported", attempt: { scope: "none" } }],
    assertionType: "screenshot",
    frames: [frame],
    ...change.sixel,
  } as ProbeResult)
  return settled(run)
}

test("a Windows Terminal row counts when its own run shows the console host hands commands on", () => {
  expect(passThroughRun().status).toBe("supported")
})

test.each([
  ["a version before the new console layer", { version: "1.21.240823001", files: { hostVersion: "1.21.240823001" } }],
  ["no version", { version: "unknown", files: { hostVersion: "unknown" } }],
  ["a console host of another version", { files: { hostVersion: "10.0.26100.1" } }],
  ["Windows' own console host", { files: { hostPath: "C:\\Windows\\System32\\OpenConsole.exe" } }],
  ["no digest", { files: { hostSha256: "" } }],
  ["a refused read of the files", { files: { status: "refused", reason: "error 5" } }],
  ["no Sixel yes", { sixel: { tests: [{ id: "criterion", status: "unsupported", attempt: { scope: "none" } }] } }],
  ["no Sixel picture", { sixel: { frames: [] } }],
  ["no Sixel row", { sixel: { featureId: "extensions.osc8" } }],
  ["an Unsupported row", { row: unsupported }],
  ["an Untestable row", { row: declaredUntestable }],
  ["a failed test under a Supported status", { row: { ...unsupported, status: "supported" } }],
  ["another terminal", { app: "wezterm" }],
  ["a bare line feed", { writes: ["A\n"] }],
  ["focus events", { writes: ["\u001b[?1004h"] }],
  ["no stored commands", { writes: [] }],
] as const)("the same row stays To do with %s", (_name, change) => {
  const row = passThroughRun(change as Parameters<typeof passThroughRun>[0])
  expect(row.status).toBe("probe-todo")
  expect(row.reason).toMatch(/passed the commands on unchanged/u)
})

const READ_ROWS = ["editing.sl", "editing.sr", "modes.altscreen-1047"]

test.each(READ_ROWS)("an Unsupported %s counts in the version a person has read (#45872)", (featureId) => {
  const row = passThroughRun({ row: { ...unsupported, featureId } })
  expect(row.status).toBe("unsupported")
  expect(row.tests.map((item) => item.id)).not.toContain("console-host")
})

test.each([
  ["no Sixel yes", { sixel: { tests: [{ id: "criterion", status: "unsupported", attempt: { scope: "none" } }] } }],
  ["no Sixel picture", { sixel: { frames: [] } }],
  ["no Sixel row", { sixel: { featureId: "extensions.osc8" } }],
  ["a newer version nobody has read", { version: "1.26.1.0", files: { hostVersion: "1.26.1.0" } }],
  ["another terminal", { app: "wezterm" }],
  ["a bare line feed", { writes: ["A\n"] }],
] as const)("the same Unsupported rows stay To do with %s", (_name, change) => {
  for (const featureId of READ_ROWS) {
    const row = passThroughRun({ ...(change as object), row: { ...unsupported, featureId } })
    expect(row.status).toBe("probe-todo")
  }
})

test("a line feed sent in column 1 may count", () => {
  expect(passThroughRun({ writes: ["\u001b[6;1H\n"], row: { featureId: "scrollback.decstbm" } }).status).toBe(
    "supported",
  )
})

test("the files recorded are those the two processes run, not files that lie in a folder", () => {
  const images: Record<number, string> = { 100: "D:\\wt\\WindowsTerminal.exe", 7: "C:\\elsewhere\\OpenConsole.exe" }
  const symbols = {
    OpenProcess: (_access: number, _inherit: number, pid: number) => BigInt(pid),
    QueryFullProcessImageNameW: (handle: bigint, _flags: number, name: Buffer, size: Buffer) => {
      const path = images[Number(handle)]!
      name.write(path, "utf16le")
      size.writeUInt32LE(path.length, 0)
      return 1
    },
    GetProcessTimes: () => 1,
    GetLastError: () => 0,
    CloseHandle: () => 1,
  }
  const kernel = { symbols, ptr: (buffer: Buffer) => buffer } as unknown as Kernel32
  const lookup = consoleHostFromTable(100, [
    { pid: 100, ppid: 1, comm: "WindowsTerminal.exe" },
    { pid: 7, ppid: 100, comm: "OpenConsole.exe" },
    { pid: 8, ppid: 1, comm: "OpenConsole.exe" },
  ])
  const scripts: string[] = []
  const read = (version: string) =>
    readConsolePassThrough(100, lookup, {
      kernel,
      cache: new Map(),
      hash: (path) => `sha256 of ${path}`,
      run: (script) => {
        scripts.push(script)
        return {
          status: 0,
          signal: null,
          stdout: JSON.stringify({ status: "read", version }),
          stderr: "",
          timedOut: false,
        }
      },
    })
  expect(read("1.25.261109001")).toEqual({
    status: "named",
    terminalPath: images[100],
    hostPath: images[7],
    hostVersion: "1.25.261109001",
    hostSha256: `sha256 of ${images[7]}`,
  })
  expect(scripts[0]).toContain(images[7])
  expect(read("")).toEqual({ status: "refused", reason: `${images[7]} states no product version` })
})
