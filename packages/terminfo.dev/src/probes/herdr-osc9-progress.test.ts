/**
 * @failure Through the real app batch caller (`runProbeBatch`), Herdr 0.9.5 `extensions.osc9-progress` either
 *   fails to grade Unsupported when whole-window capture stays unchanged after OSC 9;4;1;50 and Kitty's outer
 *   log shows this run's OSC 52 clipboard write + printed marker with no OSC 9;4 passed on, OR grades Unsupported
 *   when any safeguard fails, OR fails to restore clipboard/progress on error (#34529 Piece 43 Step 6).
 * @level l1
 * @consumer `runProbeBatch`, `muxOsc9ProgressGrade`, and `beginMuxSgrCommandRead`.
 * @testonly none
 */
import { createHash } from "node:crypto"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, test, vi } from "vitest"
import { HERDR_OSC9_PROGRESS_SOURCE_NOTE, muxOsc9ProgressGrade } from "@terminfo/probe-defs"
import * as disposableReceipt from "../disposable-receipt.ts"
import * as terminalOwnership from "../owned-terminal.ts"
import { runProbeBatch } from "./unified.ts"

const RUN_ID = "d".repeat(32)
const originalWrite = process.stdout.write
const tempDirs: string[] = []

afterEach(() => {
  process.stdout.write = originalWrite
  process.stdin.removeAllListeners("data")
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

const digestOf = (label: string) => `sha256:${createHash("sha256").update(label).digest("hex")}`

function mkTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

interface Scenario {
  readonly omitClipboardFixture?: boolean
  readonly windowChangesOnProgress?: boolean
  readonly paintControlFails?: boolean
  readonly unknownOscChangesWindow?: boolean
  readonly progressForwardedInLog?: boolean
  readonly omitClipboardInLog?: boolean
  readonly omitPrintedInLog?: boolean
  readonly failFence?: boolean
  readonly throwInClipboard?: boolean
}

async function runHerdrProgress(scenario: Scenario = {}) {
  const dir = mkTempDir("herdr-osc9-")
  const captureDir = join(dir, "artifacts")
  mkdirSync(captureDir)
  const daemonLog = join(dir, "daemon.log")
  writeFileSync(daemonLog, "")

  vi.stubEnv("TERMINFO_CAPTURE_DIRECTORY", captureDir)
  vi.stubEnv("TERMINFO_RUN_ID", RUN_ID)
  vi.stubEnv("TERMINFO_MUX_KIND", "herdr")
  vi.stubEnv("TERMINFO_TARGET_ID", "kitty")
  vi.stubEnv("TERMINFO_TARGET_VERSION", "0.51.1")
  vi.stubEnv("TERMINFO_DISPOSABLE_RECEIPT", join(dir, "disposable-receipt.json"))
  vi.spyOn(disposableReceipt, "readDisposableReceipt").mockReturnValue({
    kind: "linux-xvfb-container",
    runId: RUN_ID,
    declaredTarget: { kind: "mux", id: "herdr", os: "linux" },
  } as never)
  vi.spyOn(disposableReceipt, "bindReceiptToRun").mockImplementation(() => {})
  vi.spyOn(terminalOwnership, "ownedTerminalVerifiedFor").mockReturnValue(true)

  let paintedX = false
  let unknownOscSeen = false
  let progressActive = false
  let frameSeq = 0
  let clipboardRestored = false
  let sawClearAfterThrow = false
  const daemonLines: string[] = []

  const appendDaemon = (line: string) => {
    daemonLines.push(line)
    writeFileSync(daemonLog, `${daemonLines.join("\n")}\n`)
  }

  process.stdout.write = ((chunk: string | Uint8Array) => {
    const text = Buffer.from(chunk).toString("utf8")
    if (text.includes("\x1b[2;2HX") && !scenario.paintControlFails) paintedX = true
    if (text.includes("\x1b[2;2H ")) paintedX = false
    if (text.includes("\x1b]99999\x07") && scenario.unknownOscChangesWindow) unknownOscSeen = true
    if (text.includes("\x1b]9;4;1;50\x07")) {
      progressActive = true
      if (scenario.progressForwardedInLog) appendDaemon("desktop_notify 9 4;1;50")
    }
    if (text.includes("\x1b]9;4;0\x07")) {
      progressActive = false
      if (scenario.throwInClipboard) sawClearAfterThrow = true
    }
    const osc52 = /^\x1b\]52;c;([A-Za-z0-9+/=]+)\x07$/.exec(text)
    if (osc52) {
      if (scenario.throwInClipboard) throw new Error("simulated clipboard write failure")
      if (!scenario.omitClipboardInLog) appendDaemon(`clipboard_control 52 c;${osc52[1]!}`)
    }
    const printed = /^\r\n(tdv-prog-[0-9a-f]{24})\r\n$/.exec(text)
    if (printed && !scenario.omitPrintedInLog) {
      appendDaemon(`draw ${printed[1]!}`)
    }
    if (text.includes("\x1b[6n")) {
      if (!scenario.failFence) {
        queueMicrotask(() => process.stdin.emit("data", Buffer.from("\x1b[1;1R")))
      }
    } else if (text.includes("\x1b[5n")) {
      queueMicrotask(() => process.stdin.emit("data", Buffer.from("\x1b[0n")))
    }
    return true
  }) as typeof process.stdout.write

  const measured = {
    status: "measured" as const,
    at: "2026-12-31T08:30:00.000Z",
    rows: 24,
    cols: 80,
    stdout: "24 80\n",
    stderr: "",
    source: "stty size on a /proc/self/fd reopen of the verified output device" as const,
  }

  const batch = await runProbeBatch({
    ids: ["extensions.osc9-progress"],
    subject: { kind: "mux", id: "herdr", version: "0.9.5", os: "linux", outerTerminal: "kitty" },
    capture: async (request) => {
      const tag = paintedX
        ? "painted-x"
        : unknownOscSeen
          ? "unknown-osc"
          : progressActive && scenario.windowChangesOnProgress
            ? "progress-changed"
            : "baseline"
      return {
        frame: {
          kind: "pixels" as const,
          role: request.role,
          label: request.label,
          ref: digestOf(`ref:${++frameSeq}:${tag}`),
          capturedAt: Date.now(),
          pixelsDigest: digestOf(`whole:${tag}`),
        },
        bytes: Buffer.from("png"),
      }
    },
    ownedTerminal: {
      geometrySource: measured.source,
      geometryAtGrant: measured,
      summary: "{}",
      readGeometry: async () => measured,
      assertOwned: async () => {},
      dispose: async () => {},
      muxAttachmentProof: {
        platform: "linux",
        mux: "herdr",
        launchRunId: RUN_ID,
        collector: { pid: process.pid },
      } as never,
      ...(scenario.omitClipboardFixture
        ? {}
        : {
            clipboard: {
              profile: "default",
              assertOwned: async () => {},
              muxAttachmentProof: {
                platform: "linux",
                mux: "herdr",
                launchRunId: RUN_ID,
                collector: { pid: process.pid },
              },
              withClipboardFixture: async (work) => {
                try {
                  return await work({
                    baseline: "run-baseline-sentinel",
                    writeDeadlineMs: 100,
                    writePollMs: 5,
                    readText: async () => "run-baseline-sentinel",
                    writeText: async () => {},
                  })
                } finally {
                  clipboardRestored = true
                }
              },
            } as never,
          }),
    },
  })

  return { batch, clipboardRestored, sawClearAfterThrow }
}

describe("Piece 43 Step 6: Herdr 0.9.5 extensions.osc9-progress", () => {
  test(
    "through runProbeBatch grades Unsupported when whole window is unchanged and Kitty log shows same-run OSC 52 + printed text without OSC 9;4",
    { timeout: 20_000 },
    async () => {
      const { batch, clipboardRestored } = await runHerdrProgress()
      const res = batch.results.find((e) => e.featureId === "extensions.osc9-progress")
      expect(res?.status, String(res?.reason)).toBe("unsupported")
      const obs = batch.observations.find((e) => e.featureId === "extensions.osc9-progress")
      expect(obs?.outcome).toBe("unsupported")
      expect(obs?.note).toContain(HERDR_OSC9_PROGRESS_SOURCE_NOTE)
      expect(obs?.note).not.toContain("control run")
      expect(obs?.frames?.length).toBeGreaterThanOrEqual(6)
      expect(clipboardRestored).toBe(true)
    },
  )

  test(
    "every safeguard keeps the row Open (never Unsupported): forwarded OSC 9;4, missing OSC 52, missing printed text, unanswered fence, changed window, failed controls, or missing clipboard fixture",
    { timeout: 90_000 },
    async () => {
      const cases: Array<[string, Scenario, string]> = [
        ["OSC 9;4 forwarded to outer Kitty", { progressForwardedInLog: true }, "reached the outer terminal"],
        [
          "OSC 52 clipboard command missing from outer log",
          { omitClipboardInLog: true },
          "but not the OSC 52 clipboard command",
        ],
        ["printed marker missing from outer log", { omitPrintedInLog: true }, "text printed after"],
        ["cursor-position fence unanswered", { failFence: true }, "cursor-position answer"],
        ["whole window changed after OSC 9;4;1;50", { windowChangesOnProgress: true }, "normal 37/73/37"],
        ["plain paint control failed", { paintControlFails: true }, "paint/restore or made-up OSC controls failed"],
        [
          "made-up OSC 99999 changed window",
          { unknownOscChangesWindow: true },
          "paint/restore or made-up OSC controls failed",
        ],
        ["missing clipboard fixture", { omitClipboardFixture: true }, "owned clipboard fixture"],
      ]
      for (const [label, scenario, expectedReason] of cases) {
        const { batch } = await runHerdrProgress(scenario)
        const res = batch.results.find((e) => e.featureId === "extensions.osc9-progress")
        expect(res?.status, label).not.toBe("unsupported")
        expect(res?.status, label).not.toBe("supported")
        const why =
          batch.notTested.find((e) => e.featureId === "extensions.osc9-progress")?.noObservable ?? res?.reason ?? ""
        expect(why, label).toContain(expectedReason)
      }
    },
  )

  test("cleanup (Rule 9): restores clipboard fixture and sends OSC 9;4;0 clear even when clipboard write throws", async () => {
    const { batch, clipboardRestored, sawClearAfterThrow } = await runHerdrProgress({ throwInClipboard: true })
    expect(clipboardRestored).toBe(true)
    expect(sawClearAfterThrow).toBe(true)
    expect(batch.results.find((e) => e.featureId === "extensions.osc9-progress")?.status).not.toBe("unsupported")
  })

  test("muxOsc9ProgressGrade refuses Unsupported when wholeWindowUnchanged, fenceAnswered, or clipboardArrived is false", () => {
    const read = {
      status: "measured" as const,
      outer: { app: "kitty", version: "0.51.1" },
      target: "OSC 9;4",
      targetSent: false,
      trace: { sha256: "a".repeat(64), lines: 12 },
      findings: { clipboardArrived: true },
    }
    const baseSeen = {
      herdrProgressCheck: true,
      wholeWindowUnchanged: true,
      fenceAnswered: true,
    }
    expect(
      muxOsc9ProgressGrade(read, {
        pass: false,
        response: JSON.stringify({ ...baseSeen, wholeWindowUnchanged: false }),
      }).tests?.[0]?.reason,
    ).toContain("Whole-window capture did not prove")
    expect(
      muxOsc9ProgressGrade(read, { pass: false, response: JSON.stringify({ ...baseSeen, fenceAnswered: false }) })
        .tests?.[0]?.reason,
    ).toContain("cursor-position answer")
    expect(
      muxOsc9ProgressGrade(
        { ...read, findings: { clipboardArrived: false } },
        { pass: false, response: JSON.stringify(baseSeen) },
      ).tests?.[0]?.reason,
    ).toContain("OSC 52 clipboard command arrived")
  })
})
