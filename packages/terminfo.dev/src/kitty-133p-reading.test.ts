/**
 * @failure Kitty 0.51.1's OSC 133 P row either fails to read through the real `readAppSemanticState` `kitty-prompt`
 *   reader (at two rows, with 133;A seen and 133;P + 133;Z not seen = No, 133;P seen = Yes, mixed/failed controls
 *   = Open/Invalid, passing `parseObservation` + `parseRun`), OR alters Kitty 0.49.2's declaration (#34529 Piece 56B).
 * @level l1
 * @consumer `readAppSemanticState` (`kitty-prompt`), `runProbeBatch`, and `@terminfo/run-parser`.
 * @testonly none
 */
import { mkdirSync, mkdtempSync, rmSync } from "node:fs"
import { createServer, type Server } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { afterEach, describe, expect, it, vi } from "vitest"
import { parseObservation, parseRun } from "@terminfo/run-parser"
import { derivedSuiteManifest, probeSuiteSnapshot } from "../../admin/versions.ts"
import { appSemanticDeclarations, declarations } from "./app-semantic-state.ts"
import * as terminalOwnership from "./owned-terminal.ts"
import { runProbeBatch } from "./probes/unified.ts"

const ROOT = fileURLToPath(new URL("../../../", import.meta.url))
const RUN_ID = "56b56b56b56b56b56b56b56b56b56b56"
const reviewedEntries = declarations.map((entry) => ({
  ...entry,
  reviewed: { on: "2026-12-31", build: `${entry.id} ${entry.version}` },
}))

afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

interface KittyPromptMock {
  version: string
  atPrompt: boolean
  title: string
  exit: number
  row: number
  pSetsRows: ReadonlySet<number>
  aMissesRows: ReadonlySet<number>
  zSetsRows: ReadonlySet<number>
}

const kittyState: KittyPromptMock = {
  version: "0.51.1",
  atPrompt: false,
  title: "kitty-init",
  exit: 0,
  row: 1,
  pSetsRows: new Set(),
  aMissesRows: new Set(),
  zSetsRows: new Set(),
}

vi.mock("./linux-capture.ts", () => ({
  kittyAncestor: () => process.pid,
}))

vi.mock("node:child_process", async (original) => ({
  ...(await original<object>()),
  execFileSync: (file: string, args: readonly string[]) => {
    if (args[0] === "--version") return `kitty ${kittyState.version} created by Kovid Goyal\n`
    if (!file.endsWith("kitten")) throw new Error(`unexpected executable ${file}`)
    if (args.includes("ls")) {
      return JSON.stringify([
        {
          tabs: [
            {
              windows: [
                {
                  id: 42,
                  pid: process.pid,
                  at_prompt: kittyState.atPrompt,
                  last_cmd_exit_status: kittyState.exit,
                  title: kittyState.title,
                },
              ],
            },
          ],
        },
      ])
    }
    if (args.includes("get-text")) return ""
    throw new Error(`unexpected kitten command: ${args.join(" ")}`)
  },
}))

function applyKittyFeed(chunk: string) {
  let i = 0
  while (i < chunk.length) {
    if (chunk.startsWith("\x1b[", i)) {
      const match = /^\x1b\[([0-9;]*)([A-Za-z])/.exec(chunk.slice(i))
      if (match) {
        const [whole, params, final] = match
        if (final === "H") kittyState.row = Number(params!.split(";")[0] || "1")
        i += whole.length
        continue
      }
    }
    if (chunk.startsWith("\x1b]", i)) {
      const st = chunk.indexOf("\x1b\\", i + 2)
      const bel = chunk.indexOf("\x07", i + 2)
      const end = st >= 0 && (bel < 0 || st < bel) ? st : bel
      const step = end === st ? 2 : 1
      if (end >= 0) {
        const body = chunk.slice(i + 2, end)
        if (body.startsWith("2;")) {
          kittyState.title = body.slice(2)
        } else if (body === "133;A") {
          if (!kittyState.aMissesRows.has(kittyState.row)) kittyState.atPrompt = true
        } else if (body === "133;P") {
          if (kittyState.pSetsRows.has(kittyState.row)) kittyState.atPrompt = true
        } else if (body === "133;Z") {
          if (kittyState.zSetsRows.has(kittyState.row)) kittyState.atPrompt = true
        } else if (body === "133;C" || body.startsWith("133;D")) {
          kittyState.atPrompt = false
        }
        i = end + step
        continue
      }
    }
    i++
  }
}

async function runKitty133PBatch(opts: {
  version?: string
  pSetsRows?: readonly number[]
  aMissesRows?: readonly number[]
  zSetsRows?: readonly number[]
}) {
  const dir = mkdtempSync(join(tmpdir(), "terminfo-kitty-133p-"))
  const capture = join(dir, "artifacts")
  mkdirSync(capture, { recursive: true })
  const socketPath = join(dir, `kitty-${RUN_ID}.sock`)
  const server: Server = createServer()
  await new Promise<void>((resolve) => server.listen(socketPath, resolve))

  kittyState.version = opts.version ?? "0.51.1"
  kittyState.atPrompt = false
  kittyState.title = "kitty-init"
  kittyState.exit = 0
  kittyState.row = 1
  kittyState.pSetsRows = new Set(opts.pSetsRows ?? [])
  kittyState.aMissesRows = new Set(opts.aMissesRows ?? [])
  kittyState.zSetsRows = new Set(opts.zSetsRows ?? [])

  vi.stubEnv("TERMINFO_RUN_ID", RUN_ID)
  vi.stubEnv("TERMINFO_MUX_KIND", undefined)
  vi.stubEnv("TERMINFO_CAPTURE_DIRECTORY", capture)
  vi.stubEnv("TERMINFO_TARGET_ID", "kitty")
  vi.stubEnv("TERMINFO_TARGET_VERSION", kittyState.version)
  vi.stubEnv("KITTY_PID", String(process.pid))
  vi.stubEnv("KITTY_LISTEN_ON", `unix:${socketPath}`)
  vi.stubEnv("KITTY_WINDOW_ID", "42")

  try {
    const { readAppSemanticState } = await import("./app-semantic-state.ts")
    vi.spyOn(terminalOwnership, "ownedTerminalVerifiedFor").mockReturnValue(true)
    vi.spyOn(terminalOwnership, "ownedTerminalProcessBasisFor").mockReturnValue("disposable")
    const measured = {
      status: "measured" as const,
      at: "2026-12-31T19:00:00.000Z",
      rows: 24,
      cols: 80,
      stdout: "24 80\n",
      stderr: "",
      source: "stty size on a /proc/self/fd reopen of the verified output device" as const,
    }
    const subject = { kind: "term" as const, id: "kitty", version: kittyState.version, os: "linux" as const }
    const batch = await runProbeBatch({
      ids: ["extensions.osc133-p"],
      subject,
      askReader: true,
      ownedTerminal: {
        geometrySource: measured.source,
        geometryAtGrant: measured,
        summary: "{}",
        readGeometry: async () => measured,
        dispose: async () => {},
        readAppSemanticState: (featureId, write) =>
          readAppSemanticState({
            appId: "kitty",
            featureId,
            runId: RUN_ID,
            executable: { path: join(dir, "kitty"), sha256: "0".repeat(64) },
            write: (text) => {
              write(text)
              applyKittyFeed(text)
            },
          }),
      },
    })
    const row = batch.results.find((entry) => entry.featureId === "extensions.osc133-p")!
    const obs = batch.observations.find((entry) => entry.featureId === "extensions.osc133-p")
    const parsedObs = obs
      ? parseObservation(
          JSON.parse(JSON.stringify(obs)),
          "kitty-133p:extensions.osc133-p",
          new Set(["extensions.osc133-p"]),
          batch.rawReplies,
          JSON.parse(JSON.stringify(batch.assertions.filter((a) => a.featureId === "extensions.osc133-p"))),
          batch.screenshotRefs,
          batch.textSnapshotRefs,
        )
      : undefined
    const snapshot = probeSuiteSnapshot(ROOT)
    const suite = await derivedSuiteManifest(snapshot, ROOT)
    const resultsById = new Map(batch.results.map((entry) => [entry.featureId, entry]))
    const fullResults = suite.catalogIds.map(
      (featureId) =>
        resultsById.get(featureId) ?? {
          featureId,
          status: "probe-todo" as const,
          attempt: { scope: "none" as const },
          tests: [],
          reason: "Required callback has not started",
        },
    )
    const fullSubject = {
      kind: "term" as const,
      id: "kitty",
      version: kittyState.version,
      os: "linux" as const,
      osVersion: "6.12.0",
      outerTerminal: null,
      mux: null,
      config: "default",
      permissions: null,
    }
    const runDoc = {
      schemaVersion: 4 as const,
      source: { kind: "live" as const },
      runId: RUN_ID,
      suiteId: suite.probeHash,
      probeHash: suite.probeHash,
      sourceRevision: "a".repeat(40),
      intendedSubject: fullSubject,
      subject: fullSubject,
      identity: "verified" as const,
      measuredAt: "2026-12-31T19:00:00.000Z",
      origin: { kind: "collector" as const },
      rawReplies: batch.rawReplies,
      assertions: batch.assertions,
      screenshotRefs: batch.screenshotRefs,
      results: fullResults,
    }
    const parsedRun = parseRun(
      "kitty-0.51.1-osc133p.json",
      JSON.stringify(runDoc),
      suite.catalogIds,
      new Map([[suite.probeHash, suite]]),
    )
    return { batch, row, parsedObs, parsedRun, restoredTitle: kittyState.title }
  } finally {
    vi.unstubAllEnvs()
    await new Promise<void>((resolve) => server.close(() => resolve()))
    rmSync(dir, { recursive: true, force: true })
  }
}

describe("Piece 56B: Kitty 0.51.1 OSC 133 P via real readAppSemanticState kitty-prompt reader", () => {
  it("removes old Untestable (no way) declaration for Kitty 0.51.1 osc133-p while keeping Kitty 0.49.2 intact", () => {
    const missingBus = {
      observedAt: "2026-12-31T19:00:00.000Z",
      address: "absent" as const,
      socket: { path: "/fixture/bus", outcome: "absent" as const, code: "ENOENT" },
    }
    const kitty51 = appSemanticDeclarations(
      { kind: "term", id: "kitty", version: "0.51.1", os: "linux" },
      missingBus,
      reviewedEntries,
    )
    expect(kitty51["extensions.osc133-p"]).toBeUndefined()
    expect(
      declarations.find(
        (entry) =>
          entry.id === "kitty" &&
          entry.version === "0.51.1" &&
          entry.featureId === "extensions.osc133-p" &&
          entry.reader === "kitty-prompt",
      ),
    ).toBeDefined()

    const kitty49 = appSemanticDeclarations(
      { kind: "term", id: "kitty", version: "0.49.2", os: "linux" },
      missingBus,
      reviewedEntries,
    )
    expect(kitty49["extensions.osc133-p"]).toContain("Untestable (no way)")
  })

  it("grades No when 133;A is seen and 133;P and 133;Z are not seen at both rows (passing parseObservation + parseRun)", async () => {
    const { row, parsedObs, parsedRun, restoredTitle } = await runKitty133PBatch({})
    expect(row.status).toBe("unsupported")
    expect(parsedObs?.outcome).toBe("unsupported")
    expect(parsedObs?.note).toContain("kitty/screen.c:3911-3944")
    expect(parsedRun.results?.find((r) => r.featureId === "extensions.osc133-p")?.status).toBe("unsupported")
    expect(restoredTitle).toBe("kitty-init")
  })

  it("grades Yes when 133;P sets at_prompt at both rows while 133;Z stays false (passing parseObservation + parseRun)", async () => {
    const { row, parsedObs, parsedRun } = await runKitty133PBatch({ pSetsRows: [2, 5] })
    expect(row.status).toBe("supported")
    expect(parsedObs?.outcome).toBe("supported")
    expect(parsedRun.results?.find((r) => r.featureId === "extensions.osc133-p")?.status).toBe("supported")
  })

  it("stays Open/Invalid when P is seen on only one row, 133;A misses, 133;Z disturbs, or Kitty is 0.49.2", async () => {
    const mixed = await runKitty133PBatch({ pSetsRows: [2] })
    expect(mixed.row.status).toBe("probe-todo")

    const aMissed = await runKitty133PBatch({ aMissesRows: [5] })
    expect(aMissed.row.status).toBe("probe-invalid")

    const zDisturbed = await runKitty133PBatch({ zSetsRows: [5] })
    expect(zDisturbed.row.status).toBe("probe-invalid")

    const kitty49 = await runKitty133PBatch({ version: "0.49.2" })
    expect(kitty49.row.status).toBe("probe-todo")
  })
})
