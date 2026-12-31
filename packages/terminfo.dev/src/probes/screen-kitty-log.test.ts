/**
 * @failure GNU Screen 5.0.3's 16 OSC rows (`osc133-a/b/c/d/p`, `semantic-prompts`, `osc633-a/b/c/d/e/p`,
 *   `osc-633-vscode`, `osc7-cwd`, `osc8`, `osc5522-clipboard`) either fail to grade Unsupported with exact
 *   wording "Screen neither uses this command nor passes it on." when read through Kitty 0.51.1's outer command
 *   log (and pass `parseObservation` / `parseRun`), OR grade Unsupported when any required condition is missing
 *   (command arrived in Kitty's log, same-run title missing, printed text missing, CPR end marker unanswered, or
 *   whole-set member A/C/D missing/open), OR alter tmux, Zellij, Herdr, or Screen 5.0.2 (#34529 Piece 51 Step 2).
 * @level l1
 * @consumer `runProbeBatch`, `beginMuxSgrCommandRead`, `withScreenKittyLogRows`, `screenKittyLogGrade`,
 *   `applyWholeSetPromptRule`, and `@terminfo/run-parser`.
 * @testonly none
 */
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { afterEach, describe, expect, test, vi } from "vitest"
import {
  MUX_PRINTED_CONTROL_WRITE,
  MUX_TITLE_CONTROL_WRITE,
  SCREEN_KITTY_LOG_133_SOURCE,
  SCREEN_KITTY_LOG_NOTE,
  SCREEN_KITTY_LOG_ROWS,
  SCREEN_KITTY_LOG_SOURCE,
  type ProbeSubject,
} from "@terminfo/probe-defs"
import { parseObservation, parseRun } from "@terminfo/run-parser"
import { derivedSuiteManifest, probeSuiteSnapshot } from "../../../admin/versions.ts"
import { appSemanticDeclarations, beginMuxSgrCommandRead, declarations } from "../app-semantic-state.ts"
import type { MuxAttachmentProof } from "../disposable-receipt.ts"
import * as terminalOwnership from "../owned-terminal.ts"
import { runProbeBatch } from "./unified.ts"

const ROOT = fileURLToPath(new URL("../../../../", import.meta.url))
const originalWrite = process.stdout.write
const RUN_ID = "22100000000000000000000000000221"
const LONG = 120_000
const MED = 60_000

afterEach(() => {
  process.stdout.write = originalWrite
  process.stdin.removeAllListeners("data")
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

function ownedScreenTerminal(mux: "screen" | "tmux", runId: string) {
  const measured = {
    status: "measured" as const,
    at: "2026-12-31T10:35:00.000Z",
    rows: 24,
    cols: 80,
    stdout: "24 80\n",
    stderr: "",
    source: "stty size on a /proc/self/fd reopen of the verified output device" as const,
  }
  const proof = {
    schemaVersion: 1,
    platform: "linux",
    mux,
    captureRunId: runId,
    launchRunId: runId,
    outerTerminal: "kitty",
    session: `terminfo-${runId}`,
    socket: `/tmp/${mux}-${runId}`,
    executable: { path: `/usr/bin/${mux}`, version: mux === "screen" ? "5.0.3" : "3.8a", sha256: "a".repeat(64) },
    config: { profile: "default", contents: "", sha256: "b".repeat(64) },
    collector: { pid: process.pid, startTicks: "1" },
  } as unknown as MuxAttachmentProof
  return {
    geometrySource: measured.source,
    geometryAtGrant: measured,
    summary: "{}",
    muxAttachmentProof: proof,
    readGeometry: async () => measured,
    dispose: async () => {},
  }
}

interface ScreenBatchOptions {
  readonly ids: string[]
  readonly mux?: "screen" | "tmux"
  /** Extra Kitty `--dump-commands` log lines emitted BEFORE printed text for a given written payload. */
  readonly extraKittyLinesForWrite?: (chunk: string) => readonly string[]
  /** Omit the `set_title` line in Kitty's log (simulating title NOT arriving). */
  readonly omitTitleInLog?: boolean
  /** Prefix the `set_title` line so it reads as `title-by-setting` instead of Screen's direct `title`. */
  readonly prefixTitleInLog?: boolean
  /** Omit the `draw <nonce>` line in Kitty's log (empty/cut-off log). */
  readonly omitPrintedInLog?: boolean
  /** Suppress CPR (`\x1b[6n`) answers. */
  readonly omitCpr?: boolean
  /** Answer `CSI ? 5522 $ p` with an on-time DECRPM reply. */
  readonly decrpm5522Reply?: string
  /** Advance Date.now()/Bun.sleep() inside tests so the 5 s log quiet-window runs fast (production keeps 5000 ms). */
  readonly fastClock?: boolean
}

async function runScreenKittyBatch(options: ScreenBatchOptions) {
  const mux = options.mux ?? "screen"
  const version = mux === "screen" ? "5.0.3" : "3.8a"
  const dir = mkdtempSync(join(tmpdir(), "screen-kitty-log-"))
  const artifacts = join(dir, "artifacts")
  mkdirSync(artifacts)
  const daemonLog = join(dir, "daemon.log")
  writeFileSync(daemonLog, "")
  vi.stubEnv("TERMINFO_CAPTURE_DIRECTORY", artifacts)
  vi.stubEnv("TERMINFO_RUN_ID", RUN_ID)
  vi.stubEnv("TERMINFO_MUX_KIND", mux)
  vi.stubEnv("TERMINFO_TARGET_ID", "kitty")
  vi.stubEnv("TERMINFO_TARGET_VERSION", "0.51.1")
  vi.spyOn(terminalOwnership, "ownedTerminalVerifiedFor").mockReturnValue(true)
  vi.spyOn(terminalOwnership, "ownedTerminalProcessBasisFor").mockReturnValue("disposable")
  if (options.fastClock !== false) {
    let fakeNow = Date.now()
    vi.spyOn(Date, "now").mockImplementation(() => fakeNow)
    vi.spyOn(Bun, "sleep").mockImplementation(async (ms) => {
      fakeNow += typeof ms === "number" ? ms : 25
    })
  }

  const cpr = "\x1b[1;1R"
  const da1 = "\x1b[?62;c"
  const pendingKittyLines: string[] = []
  const write = (chunk: string | Uint8Array): boolean => {
    const text = typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8")
    const extra = options.extraKittyLinesForWrite?.(text)
    if (extra?.length) pendingKittyLines.push(...extra)
    const printed = MUX_PRINTED_CONTROL_WRITE.exec(text)?.[1]
    if (printed) {
      for (const line of pendingKittyLines.splice(0)) appendFileSync(daemonLog, `${line}\n`)
      if (!options.omitPrintedInLog) appendFileSync(daemonLog, `draw ${printed}\n`)
    }
    const titled = MUX_TITLE_CONTROL_WRITE.exec(text)?.[1]
    if (titled && !options.omitTitleInLog) {
      const rendered = options.prefixTitleInLog ? `host: pane | ${titled}` : titled
      appendFileSync(daemonLog, `set_title ${rendered}\n`)
    }
    if (text.includes("\x1b[?5522$p")) {
      const reply = options.decrpm5522Reply ? `${options.decrpm5522Reply}${da1}` : da1
      queueMicrotask(() => process.stdin.emit("data", Buffer.from(reply)))
    } else if (text.includes("\x1b[6n") && text.includes("\x1b[c")) {
      const reply = options.omitCpr ? da1 : `${cpr}${da1}`
      queueMicrotask(() => process.stdin.emit("data", Buffer.from(reply)))
    } else if (text.includes("\x1b[6n")) {
      if (!options.omitCpr) queueMicrotask(() => process.stdin.emit("data", Buffer.from(cpr)))
    } else if (text.includes("\x1b[c")) {
      queueMicrotask(() => process.stdin.emit("data", Buffer.from(da1)))
    }
    return true
  }
  process.stdout.write = write as typeof process.stdout.write

  const subject: Pick<ProbeSubject, "kind" | "id" | "version" | "os" | "outerTerminal"> = {
    kind: "mux",
    id: mux,
    version,
    os: "linux",
    outerTerminal: "kitty",
  }
  const reviewedDeclarations = declarations.map((entry) => ({
    ...entry,
    reviewed: { on: "2026-12-31", build: `${entry.id} ${entry.version}` },
  }))
  try {
    return await runProbeBatch({
      ids: options.ids,
      subject,
      askReader: true,
      appDeclarations: appSemanticDeclarations(subject, undefined, reviewedDeclarations),
      ownedTerminal: ownedScreenTerminal(mux, RUN_ID),
      captureRunId: RUN_ID,
    })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

describe("GNU Screen 5.0.3 16 rows via Kitty 0.51.1 log (#34529 Piece 51 Step 2)", () => {
  test("grades all 16 rows No with exact wording and passes parseObservation and parseRun", { timeout: LONG }, async () => {
    const all16 = Object.keys(SCREEN_KITTY_LOG_ROWS)
    expect(all16).toHaveLength(16)
    const batch = await runScreenKittyBatch({ ids: all16 })
    expect(batch.ungradedDiagnostics).toEqual({})
    for (const id of all16) {
      const row = batch.results.find((entry) => entry.featureId === id)!
      expect(row.status, `${id} should be unsupported`).toBe("unsupported")
      expect(row.reason).toContain(SCREEN_KITTY_LOG_NOTE)
      expect(row.reason).toContain(SCREEN_KITTY_LOG_SOURCE)
      if (id === "extensions.osc133-b" || id === "extensions.osc133-p") {
        expect(row.reason).toContain(SCREEN_KITTY_LOG_133_SOURCE)
      }
      const obs = batch.observations.find((entry) => entry.featureId === id)!
      expect(obs).toBeDefined()
      const parsedObs = parseObservation(
        JSON.parse(JSON.stringify(obs)),
        `screen-kitty-log:${id}`,
        new Set([id]),
        batch.rawReplies,
        JSON.parse(JSON.stringify(batch.assertions.filter((a) => a.featureId === id))),
        batch.screenshotRefs,
        batch.textSnapshotRefs,
      )
      expect(parsedObs.outcome).toBe("unsupported")
      expect(parsedObs.note).toContain(SCREEN_KITTY_LOG_NOTE)
    }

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
    const runDoc = {
      schemaVersion: 4 as const,
      source: { kind: "live" as const },
      runId: RUN_ID,
      suiteId: suite.probeHash,
      probeHash: suite.probeHash,
      sourceRevision: "a".repeat(40),
      intendedSubject: {
        kind: "mux" as const,
        id: "screen",
        version: "5.0.3",
        os: "linux",
        osVersion: "6.12.0",
        outerTerminal: "kitty",
        mux: "screen",
        config: "default",
        permissions: null,
      },
      subject: {
        kind: "mux" as const,
        id: "screen",
        version: "5.0.3",
        os: "linux",
        osVersion: "6.12.0",
        outerTerminal: "kitty",
        mux: "screen",
        config: "default",
        permissions: null,
      },
      identity: "verified" as const,
      measuredAt: "2026-12-31T10:36:00.000Z",
      origin: { kind: "collector" as const },
      rawReplies: batch.rawReplies,
      assertions: batch.assertions,
      screenshotRefs: batch.screenshotRefs,
      results: fullResults,
    }
    const loaded = parseRun(
      "screen-5.0.3-kitty-log.json",
      JSON.stringify(runDoc),
      suite.catalogIds,
      new Map([[suite.probeHash, suite]]),
    )
    for (const id of all16) {
      expect(loaded.results?.find((entry) => entry.featureId === id)?.status).toBe("unsupported")
    }
  })

  test(
    "stays open whenever the command arrives in Kitty's log (OSC 133, 633, 7, 8, and both 5522 channels)",
    { timeout: MED },
    async () => {
    const cases: Array<{ id: string; kittyLine: string }> = [
      { id: "extensions.osc133-a", kittyLine: "shell_prompt_marking 133 A" },
      {
        id: "extensions.osc633-a",
        kittyLine: "[1.0] [PARSE ERROR] Ignoring OSC 633, use by Windows Terminal for VSCode actions",
      },
      { id: "extensions.osc7-cwd", kittyLine: "process_cwd_notification 7 file://localhost/terminfo-cwd" },
      { id: "extensions.osc8", kittyLine: "set_active_hyperlink terminfo https://terminfo.dev/osc8" },
      { id: "extensions.osc5522-clipboard", kittyLine: "clipboard_control 5522 type=write" },
      { id: "extensions.osc5522-clipboard", kittyLine: "report_mode_status 5522 1" },
    ]
    for (const { id, kittyLine } of cases) {
      const batch = await runScreenKittyBatch({
        ids: [id],
        extraKittyLinesForWrite: (chunk) => (chunk === SCREEN_KITTY_LOG_ROWS[id]!.write ? [kittyLine] : []),
      })
      const row = batch.results.find((entry) => entry.featureId === id)!
      expect(row.status, `${id} arrived in Kitty log (${kittyLine}) must stay open`).toBe("probe-todo")
      expect(row.reason).toMatch(/passed .* on to kitty/)
    }
  })

  test(
    "stays open when the same-run title control does not arrive, or arrives only by setting, or printed text is missing",
    { timeout: MED },
    async () => {
    const noTitle = await runScreenKittyBatch({ ids: ["extensions.osc7-cwd"], omitTitleInLog: true })
    expect(noTitle.results.find((entry) => entry.featureId === "extensions.osc7-cwd")?.status).toBe("probe-todo")

    const settingOnlyTitle = await runScreenKittyBatch({ ids: ["extensions.osc7-cwd"], prefixTitleInLog: true })
    const rowSetting = settingOnlyTitle.results.find((entry) => entry.featureId === "extensions.osc7-cwd")!
    expect(rowSetting.status).toBe("probe-todo")
    expect(rowSetting.reason).toMatch(/OSC 2 title/)

    const noPrinted = await runScreenKittyBatch({ ids: ["extensions.osc7-cwd"], omitPrintedInLog: true })
    expect(noPrinted.results.find((entry) => entry.featureId === "extensions.osc7-cwd")?.status).toBe("probe-todo")
  })

  test("stays open when the CPR end marker behind the command is unanswered", { timeout: MED }, async () => {
    // Runs one real 5000 ms quiet-window wait (fastClock: false) to prove production's real timer holds.
    const batch = await runScreenKittyBatch({ ids: ["extensions.osc133-a"], omitCpr: true, fastClock: false })
    const row = batch.results.find((entry) => entry.featureId === "extensions.osc133-a")!
    expect(row.status).toBe("probe-todo")
    expect(row.reason).toMatch(/cursor-position answer/)
  })

  test(
    "whole-set rule: semantic-prompts and osc-633-vscode stay open if any of A, C, D is absent or open in the same run",
    { timeout: MED },
    async () => {
    const alone = await runScreenKittyBatch({
      ids: ["extensions.semantic-prompts", "extensions.osc-633-vscode"],
    })
    expect(alone.results.find((entry) => entry.featureId === "extensions.semantic-prompts")?.status).toBe("probe-todo")
    expect(alone.results.find((entry) => entry.featureId === "extensions.osc-633-vscode")?.status).toBe("probe-todo")

    // A arrived in Kitty's log (open), C and D No -> old rule stays, whole set stays open.
    const aArrived = await runScreenKittyBatch({
      ids: ["extensions.osc133-a", "extensions.osc133-c", "extensions.osc133-d", "extensions.semantic-prompts"],
      extraKittyLinesForWrite: (chunk) => (chunk === "\x1b]133;A\x07" ? ["shell_prompt_marking 133 A"] : []),
    })
    expect(aArrived.results.find((entry) => entry.featureId === "extensions.osc133-a")?.status).toBe("probe-todo")
    expect(aArrived.results.find((entry) => entry.featureId === "extensions.osc133-c")?.status).toBe("unsupported")
    expect(aArrived.results.find((entry) => entry.featureId === "extensions.osc133-d")?.status).toBe("unsupported")
    expect(aArrived.results.find((entry) => entry.featureId === "extensions.semantic-prompts")?.status).toBe(
      "probe-todo",
    )

    // A No, D arrived (open) -> Piece 66 mark-A rule grades the whole set No because the set needs A.
    const dArrived = await runScreenKittyBatch({
      ids: ["extensions.osc133-a", "extensions.osc133-c", "extensions.osc133-d", "extensions.semantic-prompts"],
      extraKittyLinesForWrite: (chunk) => (chunk === "\x1b]133;D;0\x07" ? ["shell_prompt_marking 133 D;0"] : []),
    })
    expect(dArrived.results.find((entry) => entry.featureId === "extensions.osc133-a")?.status).toBe("unsupported")
    expect(dArrived.results.find((entry) => entry.featureId === "extensions.osc133-c")?.status).toBe("unsupported")
    expect(dArrived.results.find((entry) => entry.featureId === "extensions.osc133-d")?.status).toBe("probe-todo")
    expect(dArrived.results.find((entry) => entry.featureId === "extensions.semantic-prompts")?.status).toBe(
      "unsupported",
    )
  })

  test(
    "only Screen 5.0.3 uses this reader: Screen 5.0.2 keeps declarations, and tmux/Zellij/Herdr keep their own readers",
    { timeout: MED },
    async () => {
    const reviewedDeclarations = declarations.map((entry) => ({
      ...entry,
      reviewed: { on: "2026-12-31", build: `${entry.id} ${entry.version}` },
    }))
    const decl503 = appSemanticDeclarations(
      { kind: "mux", id: "screen", version: "5.0.3", os: "linux" },
      undefined,
      reviewedDeclarations,
    )
    const decl502 = appSemanticDeclarations(
      { kind: "mux", id: "screen", version: "5.0.2", os: "linux" },
      undefined,
      reviewedDeclarations,
    )
    for (const id of Object.keys(SCREEN_KITTY_LOG_ROWS)) {
      expect(decl503[id], `Screen 5.0.3 must not declare ${id} Untestable`).toBeUndefined()
    }
    expect(decl502["extensions.osc133-a"]).toContain("GNU Screen 5.0.2")
    expect(decl502["extensions.osc7-cwd"]).toContain("GNU Screen 5.0.2")
    expect(decl502["extensions.osc8"]).toContain("GNU Screen 5.0.2")

    // tmux keeps its own OSC 633;E wording and never routes osc133-a/osc7-cwd/osc8/osc5522 through Screen's reader.
    const tmux633e = await runScreenKittyBatch({ ids: ["extensions.osc633-e"], mux: "tmux" })
    const row633e = tmux633e.results.find((entry) => entry.featureId === "extensions.osc633-e")!
    expect(row633e.status).toBe("unsupported")
    expect(row633e.reason).toContain("The multiplexer does not pass OSC 633;E on")
    expect(row633e.reason).not.toContain(SCREEN_KITTY_LOG_NOTE)

    for (const other of [
      { id: "tmux", version: "3.8a" },
      { id: "zellij", version: "0.46.1" },
      { id: "herdr", version: "0.9.5" },
    ] as const) {
      for (const featureId of ["extensions.osc133-a", "extensions.osc7-cwd", "extensions.osc8", "extensions.osc5522-clipboard"]) {
        const read = beginMuxSgrCommandRead({
          featureId,
          subject: { kind: "mux", id: other.id, version: other.version, os: "linux", outerTerminal: "kitty" },
        })
        expect(read.status, `${other.id} must not enable Screen's outer log reader for ${featureId}`).toBe("unavailable")
      }
    }
  })
})
