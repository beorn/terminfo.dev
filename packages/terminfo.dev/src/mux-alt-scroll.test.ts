/**
 * @failure Zellij's wheel sends arrow keys whether mode 1007 is on or off. The row stayed open for good, because the
 *   terminal around a multiplexer may make such arrows, and nobody looked into that terminal's log (#34529).
 * @level l1
 * @consumer modes.alt-scroll-1007 in Zellij and GNU Screen
 * @testonly none
 */
import { createHash } from "node:crypto"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createCallLog, snapshotCallLog, withCallLog } from "viprobe"
import { afterEach, expect, test, vi } from "vitest"
import {
  ALL_PROBES,
  SCREEN_SINGLE_SCREEN_ALT_SCROLL_NOTE,
  type LinuxMuxAttachmentProof,
  type ProbeAssertion,
} from "@terminfo/probe-defs"
import { parseObservation, validateCurrentAssertions } from "../../run-parser/src/observations.ts"
import { beginMuxSgrCommandRead } from "./app-semantic-state.ts"
import * as disposableReceipt from "./disposable-receipt.ts"
import type { DisposableReceipt } from "./disposable-receipt.ts"
import * as terminalOwnership from "./owned-terminal.ts"
import { runProbeBatch } from "./probes/unified.ts"

afterEach(() => vi.unstubAllEnvs())
const RUN = "d".repeat(32)
const ARROWS = "\x1b[A\x1b[A\x1b[Aa"
const ID = "modes.alt-scroll-1007"

/** The wheel as Zellij 0.46.1 answered it in run 584e7058; `before` is Kitty's log from before the row. */
async function measure(before: string[], after: string[] = [], second = true, mux: "zellij" | "screen" = "zellij") {
  const definition = ALL_PROBES.find((probe) => probe.id === ID)!
  const replies = ["\x1b[<64;31;11Ma", ARROWS, ARROWS, ARROWS]
  const writes: string[] = []
  const log = createCallLog()
  const recorded = withCallLog(
    {
      kind: "live",
      ...(mux === "screen" && { mux: "screen" as const }),
      insideMultiplexer: true,
      outerCommandLog: true,
      now: () => Date.now(),
      cols: 107,
      rows: 20,
      randomUUID: () => "01234567-89ab-cdef-0123-456789abcdef",
      write: (bytes: string) => void writes.push(bytes),
      queryMode: async () => null,
      captureGeometry: {
        geometry: { cellWidth: 7, cellHeight: 15, textWidth: 749, textHeight: 300, originX: 0, originY: 0 },
      },
      input: { injectClick: async () => {}, injectKey: async () => {} },
      readInput: async (_pattern: RegExp, _timeout: number, act: () => Promise<void>) => {
        await act()
        return [replies.shift()!]
      },
      capture: async (request: { role: string; label: string }) => {
        const sent = writes.join("")
        const alternate = second && sent.lastIndexOf("\x1b[?1049h") > sent.lastIndexOf("\x1b[?1049l")
        const shown = `sha256:${createHash("sha256")
          .update(alternate ? "empty" : "main")
          .digest("hex")}`
        return {
          ...request,
          ref: "artifact:1",
          capturedAt: "2026-12-30T21:00:00.000Z",
          regionDigest: shown,
          pixelsDigest: shown,
        }
      },
    },
    { mode: "record", log },
  )
  const directory = mkdtempSync(join(tmpdir(), "mux-alt-scroll-"))
  try {
    const daemon = join(directory, "daemon.log")
    mkdirSync(join(directory, "artifacts"))
    writeFileSync(daemon, before.map((line) => line + "\n").join(""))
    vi.stubEnv("TERMINFO_CAPTURE_DIRECTORY", join(directory, "artifacts"))
    vi.stubEnv("TERMINFO_RUN_ID", RUN)
    vi.stubEnv("TERMINFO_MUX_KIND", mux)
    const version = { zellij: "0.46.1", screen: "5.0.3" }[mux]
    vi.stubEnv("TERMINFO_TARGET_ID", "kitty")
    vi.stubEnv("TERMINFO_TARGET_VERSION", "0.51.1")
    const read = beginMuxSgrCommandRead({
      featureId: ID,
      subject: { kind: "mux", id: mux, version, os: "linux", outerTerminal: "kitty", config: "empty" },
      proof: { platform: "linux", mux, launchRunId: RUN, collector: { pid: process.pid } } as never,
    })
    if (read.status !== "ready") throw new Error(read.reason)
    const result = await (definition.term as (ctx: unknown) => Promise<{ criterionBranch?: string }>)(recorded.context)
    recorded.finish()
    if (result.criterionBranch !== definition.outerCommands!.branch) return said(result)
    // The two controls are drawn on the main screen, so nothing takes them away again.
    const title = writes.findIndex((bytes) => bytes.includes("tdv-title-"))
    expect(writes.slice(title).join("")).not.toContain("1049")
    const name = /tdv-title-[0-9a-f]{24}/.exec(writes.join(""))![0]
    const lines = [...before, ...after, "draw " + name, `set_title terminfo-${RUN} | ${name}`]
    writeFileSync(daemon, lines.map((line) => line + "\n").join(""))
    return said(
      definition.outerCommands!.grade((await read.read(JSON.stringify(snapshotCallLog(log)))) as never, result as never),
    )
  } finally {
    rmSync(directory, { recursive: true })
  }
}
function said(result: object) {
  const { observation, tests, notTested, note } = result as {
    observation?: { outcome: string }
    tests?: { status: string; reason?: string }[]
    notTested?: { noObservable: string }
    note?: string
  }
  const status = observation?.outcome ?? tests?.[0]?.status ?? "open"
  return `${status}: ${tests?.[0]?.reason ?? notTested?.noObservable ?? note}`
}

// Kitty's own lines when Zellij starts (run 34529-watching-35).
const START = ["screen_set_mode 1049 1", "screen_set_mode 1000 1", "screen_set_mode 1002 1", "screen_set_mode 1003 1"]
const OFF = START.slice(1).map((line) => line.replace("set_mode", "reset_mode"))

test(
  "the arrows are the multiplexer's own while the terminal around it sends it mouse reports",
  { timeout: 30_000 },
  async () => {
    expect(await measure(START)).toMatch(/^unsupported: The wheel sends arrow keys here whether the mode is on or off/)
    expect(await measure(START, ["screen_set_mode 1007 1"])).toMatch(
      /^probe-todo: Open: the multiplexer passed mode 1007 on/,
    )
    expect(await measure([])).toMatch(/^probe-todo: .*had mouse reports switched on/)
    expect(await measure([...START, ...OFF])).toMatch(/^probe-todo: .*had mouse reports switched on/)
  },
)

test(
  "in Screen the terminal around it makes the arrows once the row's mouse mode is off",
  { timeout: 30_000 },
  async () => {
    const [on, off] = ["screen_set_mode 1000 1", "screen_reset_mode 1000 1"]
    const logs = [[on, off], [on, off, "screen_set_mode 1007 1"], [], [on], [off]]
    const [quiet, passed, ...unclear] = await Promise.all(logs.map((after) => measure([], after, true, "screen")))
    expect(quiet).toMatch(/^unsupported: The wheel sends arrow keys here whether the mode is on or off/)
    expect(passed).toMatch(/^probe-todo: Open: the multiplexer passed mode 1007 on/)
    for (const said of unclear) expect(said).toMatch(/^probe-todo: .*who made the arrow keys is open/)
  },
)

test("without a second screen the wheel's arrows decide nothing", async () => {
  expect(await measure(START, [], false)).toMatch(/^open: .*alternate screen/)
})

test(
  "PIECE 50 step 2: Screen single-screen mode 1007 through runProbeBatch (Yes, No, missing/differing picture, Zellij unchanged; Yes and No through parseObservation)",
  { timeout: 45_000 },
  async () => {
    const receipt = {
      kind: "linux-xvfb-container",
      runId: RUN,
      collectedAt: "2026-12-31T18:00:00Z",
      sha256: `sha256:${"a".repeat(64)}`,
    } satisfies DisposableReceipt

    const runThroughBatch = async (opts: {
      readonly mux: "screen" | "zellij"
      readonly replies: readonly [string, string, string, string]
      readonly pictureMode: "same" | "switches" | "missing-second" | "drifted-restored" | "no-capture"
      readonly outerLogLines?: (name: string) => string[]
    }) => {
      const directory = mkdtempSync(join(tmpdir(), `mux-piece50-1007-${opts.mux}-`))
      const origWrite = process.stdout.write
      try {
        const daemon = join(directory, "daemon.log")
        const artifacts = join(directory, "artifacts")
        mkdirSync(artifacts)
        writeFileSync(daemon, "")
        vi.stubEnv("TERMINFO_CAPTURE_DIRECTORY", artifacts)
        vi.stubEnv("TERMINFO_RUN_ID", RUN)
        vi.stubEnv("TERMINFO_MUX_KIND", opts.mux)
        vi.stubEnv("TERMINFO_TARGET_ID", "kitty")
        vi.stubEnv("TERMINFO_TARGET_VERSION", "0.51.1")
        vi.stubEnv("TERMINFO_DISPOSABLE_RECEIPT", join(directory, "receipt.json"))
        vi.spyOn(disposableReceipt, "readDisposableReceipt").mockReturnValue(receipt)
        vi.spyOn(disposableReceipt, "bindReceiptToRun").mockImplementation(() => {})
        vi.spyOn(terminalOwnership, "ownedTerminalVerifiedFor").mockReturnValue(true)

        let written = ""
        const queue = [...opts.replies]
        let shotCount = 0
        process.stdout.write = ((chunk: string | Uint8Array) => {
          const text = typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8")
          written += text
          if (text.includes("\x1b[6n")) {
            queueMicrotask(() => process.stdin.emit("data", Buffer.from("\x1b[1;1R")))
          }
          const match = /tdv-title-[0-9a-f]{24}/.exec(written)
          if (match && opts.outerLogLines) {
            writeFileSync(daemon, [...opts.outerLogLines(match[0]), ""].join("\n"))
          }
          return true
        }) as typeof process.stdout.write

        const version = opts.mux === "screen" ? "5.0.3" : "0.46.1"
        const batch = await runProbeBatch({
          ids: [ID],
          subject: { kind: "mux", id: opts.mux, version, os: "linux", outerTerminal: "kitty", config: "empty" },
          ownedTerminal: {
            geometrySource: "stty size on test PTY",
            geometryAtGrant: { status: "measured" as const, rows: 20, cols: 107, source: "stty size on test PTY" },
            summary: "{}",
            readGeometry: async () => ({
              status: "measured" as const,
              rows: 20,
              cols: 107,
              source: "stty size on test PTY",
            }),
            dispose: async () => {},
            muxAttachmentProof: {
              platform: "linux",
              mux: opts.mux,
              bootId: "fixture-boot",
              receiptSha256: `sha256:${"a".repeat(64)}`,
              launchRunId: RUN,
              captureRunId: RUN,
              preflightCollector: { pid: process.pid, startTicks: "1" },
              outerShell: { pid: process.pid, startTicks: "1", ttyRdev: 0 },
              outerTerminal: { pid: process.pid, startTicks: "1" },
              collector: { pid: process.pid, startTicks: "1", ttyRdev: 0 },
              attachedClient: { pid: process.pid, startTicks: "1", ttyRdev: 0 },
              chain: [],
            } satisfies LinuxMuxAttachmentProof,
          },
          input: {
            mechanism: "XTEST",
            injectClick: async () => {},
            injectKey: async () => {
              const next = queue.shift()
              if (next) queueMicrotask(() => process.stdin.emit("data", Buffer.from(next)))
            },
          },
          ...(opts.pictureMode === "no-capture"
            ? {}
            : {
                capture: async (request) => {
                  shotCount += 1
                  const isMain = shotCount === 1
                  const isAlt = shotCount === 2
                  const label =
                    opts.pictureMode === "switches"
                      ? isAlt
                        ? "empty"
                        : "main"
                      : opts.pictureMode === "drifted-restored"
                        ? isMain || isAlt
                          ? "main"
                          : "drifted"
                        : "main"
                  const digest = `sha256:${createHash("sha256").update(label).digest("hex")}`
                  return {
                    frame: {
                      role: request.role,
                      label: request.label,
                      ref: `sha256:${String(shotCount).padStart(64, "0")}`,
                      capturedAt: Date.now() + shotCount,
                      pixelsDigest: digest,
                      ...(opts.pictureMode === "missing-second" && isAlt ? {} : { regionDigest: digest }),
                    },
                  }
                },
                prepareCapture: async ({ source }) => {
                  source.captureGeometry = {
                    geometry: { cellWidth: 7, cellHeight: 15, textWidth: 749, textHeight: 300 },
                    source: "measured by complete raster calibration",
                  }
                },
              }),
        })
        return batch
      } finally {
        process.stdout.write = origWrite
        vi.restoreAllMocks()
        vi.unstubAllEnvs()
        rmSync(directory, { recursive: true })
      }
    }

    const verifyParsed = (
      batch: Awaited<ReturnType<typeof runThroughBatch>>,
      expectedOutcome: "supported" | "unsupported",
    ) => {
      const row = batch.results.find((r) => r.featureId === ID)
      const obs = batch.observations.find((o) => o.featureId === ID)
      expect(row?.status, JSON.stringify({ reason: row?.reason, tests: row?.tests })).toBe(expectedOutcome)
      const assertions: ProbeAssertion[] = batch.assertions.filter((a) => a.featureId === ID)
      expect(assertions).toHaveLength(1)
      const parsed = parseObservation(
        {
          featureId: ID,
          outcome: expectedOutcome,
          assertionType: row!.assertionType,
          rawReplyRef: row!.rawReplyRef,
          ...(obs?.note !== undefined && { note: obs.note }),
        },
        "mux-alt-scroll.test",
        new Set([ID]),
        batch.rawReplies,
        assertions,
        batch.screenshotRefs,
        batch.textSnapshotRefs,
        4,
      )
      expect(parsed.outcome).toBe(expectedOutcome)
      expect(() =>
        validateCurrentAssertions(assertions, batch.rawReplies, batch.results, "mux", "mux-alt-scroll.test"),
      ).not.toThrow()
      return { row, obs }
    }

    // 1) Screen Yes (arrows only when mode 1007 is on) -> Supported + passes parseObservation
    const screenYes = await runThroughBatch({
      mux: "screen",
      replies: ["\x1b[<64;31;11Ma", "a", ARROWS, "a"],
      pictureMode: "same",
    })
    verifyParsed(screenYes, "supported")

    // 2) Screen No (all 3 pictures equal, wheel sends same arrows off/on/off, mouse reports toggled in Kitty log, no 1007)
    const screenNo = await runThroughBatch({
      mux: "screen",
      replies: ["\x1b[<64;31;11Ma", ARROWS, ARROWS, ARROWS],
      pictureMode: "same",
      outerLogLines: (name) => ["screen_set_mode 1000 1", "screen_reset_mode 1000 1", `draw ${name}`, `set_title ${name}`],
    })
    const { obs: screenNoObs } = verifyParsed(screenNo, "unsupported")
    expect(screenNoObs?.note).toContain(SCREEN_SINGLE_SCREEN_ALT_SCROLL_NOTE)

    // 3) Screen missing picture (missing regionDigest or no capture at all) -> Open (never Yes or No)
    const screenMissingPic = await runThroughBatch({
      mux: "screen",
      replies: ["\x1b[<64;31;11Ma", ARROWS, ARROWS, ARROWS],
      pictureMode: "missing-second",
      outerLogLines: (name) => ["screen_set_mode 1000 1", "screen_reset_mode 1000 1", `draw ${name}`, `set_title ${name}`],
    })
    const missingStatus = screenMissingPic.results.find((r) => r.featureId === ID)?.status
    expect(missingStatus).not.toBe("supported")
    expect(missingStatus).not.toBe("unsupported")
    expect(["probe-todo", "probe-invalid"]).toContain(missingStatus)

    const screenNoCapture = await runThroughBatch({
      mux: "screen",
      replies: ["\x1b[<64;31;11Ma", ARROWS, ARROWS, ARROWS],
      pictureMode: "no-capture",
      outerLogLines: (name) => ["screen_set_mode 1000 1", "screen_reset_mode 1000 1", `draw ${name}`, `set_title ${name}`],
    })
    expect(screenNoCapture.results.find((r) => r.featureId === ID)?.status).toBe("probe-todo")

    // 4) Screen pictures differ in another way (restored != main) -> Open (never No)
    const screenDrifted = await runThroughBatch({
      mux: "screen",
      replies: ["\x1b[<64;31;11Ma", ARROWS, ARROWS, ARROWS],
      pictureMode: "drifted-restored",
      outerLogLines: (name) => ["screen_set_mode 1000 1", "screen_reset_mode 1000 1", `draw ${name}`, `set_title ${name}`],
    })
    expect(screenDrifted.results.find((r) => r.featureId === ID)?.status).toBe("probe-todo")

    // 5) Zellij unchanged: equal pictures (no second screen) STILL stays Open!
    const zellijNoAlt = await runThroughBatch({
      mux: "zellij",
      replies: ["\x1b[<64;31;11Ma", ARROWS, ARROWS, ARROWS],
      pictureMode: "same",
      outerLogLines: (name) => [...START, `draw ${name}`, `set_title terminfo-${RUN} | ${name}`],
    })
    expect(zellijNoAlt.results.find((r) => r.featureId === ID)?.status).toBe("probe-todo")

    // 6) Zellij unchanged: switching pictures -> No WITHOUT Screen's single-screen note, passes parseObservation
    const zellijSwitches = await runThroughBatch({
      mux: "zellij",
      replies: ["\x1b[<64;31;11Ma", ARROWS, ARROWS, ARROWS],
      pictureMode: "switches",
      outerLogLines: (name) => [...START, `draw ${name}`, `set_title terminfo-${RUN} | ${name}`],
    })
    const { obs: zellijNoObs } = verifyParsed(zellijSwitches, "unsupported")
    expect(zellijNoObs?.note).not.toContain(SCREEN_SINGLE_SCREEN_ALT_SCROLL_NOTE)
  },
)
