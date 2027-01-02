/**
 * @failure Piece 129 regressions: editing.decsace / sgr.underline-color-reset lose withConsoleFacts or CSI
 *   parser-log wiring, Ghostty 1.4.0 macOS unified-log OSC 113/114/117/119 reader breaks or leaks unrelated events,
 *   xterm.js OSC 10/11 annotations revert to false "not implemented", or CSI console-trace cards fail to render.
 * @level l1
 * @consumer Piece 129 (#34529) — macOS/Windows cells, Ghostty macOS unified log, annotations, and card rendering.
 * @testonly none
 */
import { readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, test } from "vitest"
import {
  ALACRITTY_LOG_NOT_HANDLED,
  ALACRITTY_MACOS_DEBUG_LOG_PROBES,
  ALL_PROBES,
  EDITOR_LOG_NOT_HANDLED,
  EDITOR_LOG_TRACED_PROBES,
  TRACED_COMMANDS,
  WARP_DEBUG_LOG_PROBES,
  WARP_LOG_NOT_HANDLED,
  type ParserTraceReading,
  type TermProbeSource,
} from "@terminfo/probe-defs"
import { gradeAppSemanticState, withAppSemanticObservation } from "../../probe-defs/src/app-semantic-state.ts"
import { gradeParserTrace, withConsoleFacts } from "../../probe-defs/src/console-facts.ts"
import { declaredUntestableResult, isDeclaredUntestable } from "../../probe-defs/src/helpers.ts"
import {
  ALACRITTY_LOG_SWITCH,
  ITERM2_DEBUG_LOG_PROBES,
  WARP_LOG_SWITCH,
  type ProbeDefinition,
} from "@terminfo/probe-defs"
import { alacrittyParserTraceReading, type AlacrittyParserLogLook } from "./alacritty-parser-log.ts"
import { editorParserTraceReading, type EditorParserLogLook } from "./editor-parser-log.ts"
import { iterm2ParserTraceReading, type ITerm2ParserLogLook } from "./iterm2-parser-log.ts"
import { warpParserTraceReading, type WarpParserLogLook } from "./warp-parser-log.ts"
import {
  GHOSTTY_MACOS_DYNAMIC_COLOR_ROWS,
  readHostedGhosttyDynamicColorLog,
  runGhosttyUnifiedLogCommand,
  type GhosttyUnifiedLogEvent,
} from "./owned-terminal.ts"
import { evidenceFacts, evidenceSentences } from "../../../docs/data/evidence-messages.ts"
import { editorLogNamesItsFailure, type CardModel } from "../../../docs/.vitepress/theme/card-explain.ts"

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..")

describe("Piece 129 points 1-2: CSI rows registered in console-facts and wrapped by withConsoleFacts", () => {
  test("editing.decsace and sgr.underline-color-reset are registered for Warp, and editing.decsace for editors", () => {
    expect(TRACED_COMMANDS["editing.decsace"]).toEqual(["CSI 2 * x"])
    expect(TRACED_COMMANDS["sgr.underline-color-reset"]).toEqual(["CSI 59 m"])
    expect(WARP_DEBUG_LOG_PROBES).toContain("editing.decsace")
    expect(WARP_DEBUG_LOG_PROBES).toContain("sgr.underline-color-reset")
    expect(EDITOR_LOG_TRACED_PROBES).toContain("editing.decsace")
    expect(EDITOR_LOG_TRACED_PROBES).not.toContain("sgr.underline-color-reset")
  })

  test("ALL_PROBES editing.decsace and sgr.underline-color-reset fall back to readParserTrace when open", async () => {
    const decsace = ALL_PROBES.find((p) => p.id === "editing.decsace")!
    const sgr59 = ALL_PROBES.find((p) => p.id === "sgr.underline-color-reset")!
    const seen: string[][] = []
    const ctxFor = (source: "Warp" | "VS Code", cardNote: string): TermProbeSource =>
      ({
        rows: 24,
        cols: 80,
        write: () => {},
        queryCursorPosition: async () => ({ row: 1, col: 1 }),
        queryWithSentinelOutcome: async () => ({
          reason: "sentinel",
          raw: "\x1b[?62c",
          match: null,
          sentinel: { atMs: 1, graceMs: 100 },
        }),
        readParserTrace: async (commands: readonly string[]): Promise<ParserTraceReading> => {
          seen.push([...commands])
          return {
            source,
            cardNote,
            known: { body: "CSI 0 m", csi: "OK", effect: true },
            unknown: { body: "CSI 9999 * z", csi: "FAIL" },
            commands: commands.map((body) => ({ body, csi: "FAIL" as const })),
          }
        },
      }) as unknown as TermProbeSource

    const decsaceRes = await decsace.term!(ctxFor("VS Code", EDITOR_LOG_NOT_HANDLED))
    expect(decsaceRes.observation?.outcome).toBe("unsupported")
    expect(decsaceRes.note).toBe(EDITOR_LOG_NOT_HANDLED)

    const sgr59Res = await sgr59.term!(ctxFor("Warp", WARP_LOG_NOT_HANDLED))
    expect(sgr59Res.observation?.outcome).toBe("unsupported")
    expect(sgr59Res.note).toBe(WARP_LOG_NOT_HANDLED)

    expect(seen).toEqual([["CSI 2 * x"], ["CSI 59 m"]])
  })

  test("gradeParserTrace grades CSI commands cleanly and keeps missing/OK/bad-control CSI readings open", () => {
    const good: ParserTraceReading = {
      source: "Warp",
      cardNote: WARP_LOG_NOT_HANDLED,
      known: { body: "CSI 0 m", csi: "OK", effect: true },
      unknown: { body: "CSI 9999 * z & CSI 9999 m", csi: "FAIL" },
      commands: [{ body: "CSI 2 * x", csi: "FAIL" }],
    }
    expect(gradeParserTrace(good).observation?.outcome).toBe("unsupported")
    expect(
      gradeParserTrace({ ...good, known: { body: "CSI 0 m", csi: "FAIL", effect: true } }).observation,
    ).toBeUndefined()
    expect(
      gradeParserTrace({ ...good, known: { body: "CSI 0 m", csi: "OK", effect: false } }).observation,
    ).toBeUndefined()
    expect(gradeParserTrace({ ...good, unknown: { body: "CSI 9999 * z", csi: "OK" } }).observation).toBeUndefined()
    expect(gradeParserTrace({ ...good, commands: [{ body: "CSI 2 * x", csi: "OK" }] }).observation).toBeUndefined()
    expect(gradeParserTrace({ ...good, commands: [{ body: "CSI 2 * x" }] }).observation).toBeUndefined()
  })

  test("docs/data/evidence-messages renders CSI console-trace records for Warp and editors without OSC brackets", () => {
    const warpReading: ParserTraceReading = {
      source: "Warp",
      cardNote: WARP_LOG_NOT_HANDLED,
      known: { body: "CSI 0 m", csi: "OK", effect: true },
      unknown: { body: "CSI 9999 * z & CSI 9999 m", csi: "FAIL" },
      commands: [{ body: "CSI 59 m", csi: "FAIL" }],
    }
    const warpFacts = evidenceFacts({
      featureId: "sgr.underline-color-reset",
      subjectKind: "term",
      subjectId: "warp",
      status: "unsupported",
      assertionType: "buffer_state",
      writes: [],
      queries: [],
      callback: warpReading,
      exchangeExtra: {},
      frameKinds: [],
      assertions: [],
    })
    const warpLines = evidenceSentences("sgr.underline-color-reset", warpFacts)
    expect(warpLines.join(" ")).toContain("ESC [59 m")
    expect(warpLines.join(" ")).not.toContain("ESC ]CSI")
    expect(warpLines.join(" ")).toContain("a known command isn't listed.")
    expect(warpLines.join(" ")).not.toContain("known CSI command")

    const editorReading: ParserTraceReading = {
      source: "Cursor",
      cardNote: EDITOR_LOG_NOT_HANDLED,
      known: { body: "CSI 0 m", csi: "OK", effect: true },
      unknown: { body: "CSI 9999 * z", csi: "FAIL" },
      commands: [{ body: "CSI 2 * x", csi: "FAIL" }],
    }
    const editorFacts = evidenceFacts({
      featureId: "editing.decsace",
      subjectKind: "term",
      subjectId: "cursor",
      status: "unsupported",
      assertionType: "buffer_state",
      writes: [],
      queries: [],
      callback: editorReading,
      exchangeExtra: {},
      frameKinds: [],
      assertions: [],
    })
    const editorLines = evidenceSentences("editing.decsace", editorFacts)
    expect(editorLines.join(" ")).toContain("ESC [2 * x")
    expect(editorLines.join(" ")).not.toContain("ESC ]CSI")

    const alacrittyReading: ParserTraceReading = {
      source: "Alacritty",
      cardNote: ALACRITTY_LOG_NOT_HANDLED,
      known: { body: "2", bel: "OK", st: "OK", effect: true },
      unknown: { body: "7999", bel: "FAIL", st: "FAIL" },
      commands: [{ body: "113", bel: "FAIL", st: "FAIL" }],
    }
    const alacrittyFacts = evidenceFacts({
      featureId: "extensions.osc113-reset-pointer-fg",
      subjectKind: "term",
      subjectId: "alacritty",
      status: "unsupported",
      assertionType: "buffer_state",
      writes: [],
      queries: [],
      callback: alacrittyReading,
      exchangeExtra: {},
      frameKinds: [],
      assertions: [],
    })
    const alacrittyLines = evidenceSentences("extensions.osc113-reset-pointer-fg", alacrittyFacts)
    expect(alacrittyLines.join(" ")).toContain("Alacritty's own debug log")
    expect(alacrittyLines.join(" ")).toContain("ESC ]113 BEL")

    const baseModel: CardModel = {
      measured: true,
      steps: [{ num: 1, words: "Send the command", code: "", underTest: true, result: "fail" }],
      expected: { words: "expected" },
      received: { words: "received" },
      verdict: { tone: "no", text: "No." },
      readouts: [],
      closing: "No.",
      truncated: false,
    }
    expect(editorLogNamesItsFailure(baseModel, warpLines).steps[0]?.code).toBe("ESC [59 m")
    expect(editorLogNamesItsFailure(baseModel, editorLines).steps[0]?.code).toBe("ESC [2 * x")
    const alacrittyCard = editorLogNamesItsFailure(baseModel, alacrittyLines)
    expect(alacrittyCard.steps[0]?.code).toBe("ESC ]113 BEL")
    expect(alacrittyCard.verdict?.text).toContain("Alacritty")
    expect(ALACRITTY_MACOS_DEBUG_LOG_PROBES).toHaveLength(4)
  })
})

describe("Piece 129 point 3: Ghostty 1.4.0 macOS default unified log reader (OSC 113/114/117/119)", () => {
  const RUN_ID = "0123456789abcdef0123456789abcdef"

  function makeGhosttySim(opts?: {
    readonly pid?: number
    readonly refuseOsc110?: boolean
    readonly dropSentinel?: boolean
    readonly dropTarget?: boolean
  }) {
    const pid = opts?.pid ?? 54321
    const events: GhosttyUnifiedLogEvent[] = [
      // Unrelated PID / subsystem / category events must be ignored (including wrong category "stream" from run 53337217518).
      {
        processID: 99999,
        subsystem: "com.mitchellh.ghostty",
        category: "io_handler",
        eventMessage: "io_handler: resetting dynamic color pointer_foreground not implemented",
      },
      {
        processID: pid,
        subsystem: "com.apple.other",
        category: "io_handler",
        eventMessage: "io_handler: resetting dynamic color foreground not implemented",
      },
      {
        processID: pid,
        subsystem: "com.mitchellh.ghostty",
        category: "stream",
        eventMessage: "stream: resetting dynamic color foreground not implemented",
      },
    ]
    const emit = (name: string) =>
      events.push({
        processID: pid,
        subsystem: "com.mitchellh.ghostty",
        category: "io_handler",
        eventMessage: `io_handler: resetting dynamic color ${name} not implemented`,
      })
    const map: Record<string, string> = {
      "113": "pointer_foreground",
      "114": "pointer_background",
      "116": "tektronix_background",
      "117": "highlight_background",
      "119": "highlight_foreground",
    }
    const write = (text: string) => {
      for (const m of text.matchAll(/\x1b\](\d+)\x07/g)) {
        const code = m[1]!
        if (code === "110") {
          if (opts?.refuseOsc110) emit("foreground")
          continue
        }
        if (opts?.dropSentinel && (code === "116" || (code === "113" && !text.startsWith("\x1b]113\x07")))) continue
        if (opts?.dropTarget && text.startsWith(`\x1b]${code}\x07`)) continue
        const name = map[code]
        if (name) emit(name)
      }
    }
    return { pid, events, write }
  }

  test.each(Object.keys(GHOSTTY_MACOS_DYNAMIC_COLOR_ROWS))(
    "%s grades Unsupported from Ghostty 1.4.0 macOS unified log using OSC 110 + sentinel controls",
    async (featureId) => {
      const sim = makeGhosttySim()
      const reading = await readHostedGhosttyDynamicColorLog({
        featureId,
        write: sim.write,
        appPid: sim.pid,
        expectedLaunchRunId: RUN_ID,
        muxAttachmentProof: undefined,
        isOwnerLive: () => true,
        targetVersion: "1.4.0",
        envRunId: RUN_ID,
        envMuxKind: "",
        readUnifiedLog: () => sim.events,
        sleepMs: async () => {},
        waitMs: 50,
        pollMs: 5,
      })
      expect(reading.status).toBe("measured")
      const graded = gradeAppSemanticState(reading)
      expect(graded.observation?.outcome).toBe("unsupported")
      expect(graded.observation?.assertionType).toBe("buffer_state")
      expect(graded.note).toContain("another unimplemented reset command")
      expect(graded.note).not.toContain("made-up OSC")
    },
  )

  test("refuses invalid when OSC 110 control logs a refusal, unavailable when sentinel misses, and open when target misses", async () => {
    const bad110 = makeGhosttySim({ refuseOsc110: true })
    const r110 = await readHostedGhosttyDynamicColorLog({
      featureId: "extensions.osc117-reset-highlight-bg",
      write: bad110.write,
      appPid: bad110.pid,
      expectedLaunchRunId: RUN_ID,
      muxAttachmentProof: undefined,
      isOwnerLive: () => true,
      targetVersion: "1.4.0",
      envRunId: RUN_ID,
      envMuxKind: "",
      readUnifiedLog: () => bad110.events,
      sleepMs: async () => {},
      waitMs: 20,
      pollMs: 5,
    })
    expect(r110.status).toBe("invalid")

    const noSentinel = makeGhosttySim({ dropSentinel: true })
    let tick = 1_000_000
    const rNoSentinel = await readHostedGhosttyDynamicColorLog({
      featureId: "extensions.osc113-reset-pointer-fg",
      write: noSentinel.write,
      appPid: noSentinel.pid,
      expectedLaunchRunId: RUN_ID,
      muxAttachmentProof: undefined,
      isOwnerLive: () => true,
      targetVersion: "1.4.0",
      envRunId: RUN_ID,
      envMuxKind: "",
      readUnifiedLog: () => noSentinel.events,
      now: () => (tick += 10),
      sleepMs: async () => {},
      waitMs: 20,
      pollMs: 5,
    })
    expect(rNoSentinel.status).toBe("unavailable")

    const noTarget = makeGhosttySim({ dropTarget: true })
    const rNoTarget = await readHostedGhosttyDynamicColorLog({
      featureId: "extensions.osc119-reset-highlight-fg",
      write: noTarget.write,
      appPid: noTarget.pid,
      expectedLaunchRunId: RUN_ID,
      muxAttachmentProof: undefined,
      isOwnerLive: () => true,
      targetVersion: "1.4.0",
      envRunId: RUN_ID,
      envMuxKind: "",
      readUnifiedLog: () => noTarget.events,
      sleepMs: async () => {},
      waitMs: 20,
      pollMs: 5,
    })
    expect(rNoTarget.status).toBe("measured")
    expect(gradeAppSemanticState(rNoTarget).observation?.outcome).not.toBe("unsupported")
    expect(gradeAppSemanticState(rNoTarget).observation?.outcome).not.toBe("supported")
  })

  test("Piece 139 B: unreadable Ghostty log or missing control stays Open, while readable log + good controls + silent target keeps untestable", async () => {
    // Reproduces run 53337217518 (macos-ghostty-53337217518-1/run.json): own probe returns declaredUntestableResult
    // ("Untestable (no setup): OSC 13/14/17/19 colour setup does not work on this app...").
    const baseProbe = {
      id: "extensions.osc113-reset-pointer-fg",
      term: async () =>
        declaredUntestableResult(
          "Untestable (no setup): OSC 13/14/17/19 colour setup does not work on this app, so this command has nothing to act on.",
          { colorSetup: false },
        ),
    } as unknown as ProbeDefinition
    const wrapped = withAppSemanticObservation(baseProbe)

    // 1. Unified log read throws text containing a secret -> Open with fixed reason & closed code, secret nowhere in result.
    const secret = "INVENTED-SECRET-LOG-FRAGMENT-9f8e7d6c"
    const readFailed = await wrapped.term!({
      write: () => {},
      readAppSemanticState: (featureId: string, write: (s: string) => void) =>
        readHostedGhosttyDynamicColorLog({
          featureId,
          write,
          appPid: 54321,
          expectedLaunchRunId: RUN_ID,
          muxAttachmentProof: undefined,
          isOwnerLive: () => true,
          targetVersion: "1.4.0",
          envRunId: RUN_ID,
          envMuxKind: "",
          readUnifiedLog: () => {
            throw new Error(`log show failed near ${secret}`)
          },
          sleepMs: async () => {},
          waitMs: 10,
          pollMs: 5,
        }),
    } as unknown as TermProbeSource)
    expect(isDeclaredUntestable(readFailed)).toBe(false)
    expect(readFailed.tests?.[0]?.status).toBe("probe-todo")
    expect(readFailed.note).toBe("Ghostty's system log could not be read")
    expect(JSON.stringify(readFailed)).not.toContain(secret)
    expect(JSON.parse(readFailed.response ?? "{}")).toMatchObject({
      status: "unavailable",
      detail: { errorCode: "read-failed" },
    })

    // 1b. Real failing child command that writes an invented secret to stderr -> Open with command-failed,
    // stdio: ["ignore", "pipe", "ignore"] discards child stderr so secret is nowhere in result or output.
    const stderrSecret = "INVENTED-STDERR-SECRET-4c3b2a19"
    const cmdFailed = await wrapped.term!({
      write: () => {},
      readAppSemanticState: (featureId: string, write: (s: string) => void) =>
        readHostedGhosttyDynamicColorLog({
          featureId,
          write,
          appPid: 54321,
          expectedLaunchRunId: RUN_ID,
          muxAttachmentProof: undefined,
          isOwnerLive: () => true,
          targetVersion: "1.4.0",
          envRunId: RUN_ID,
          envMuxKind: "",
          readUnifiedLog: () =>
            runGhosttyUnifiedLogCommand("/bin/sh", ["-c", `printf '%s\\n' '${stderrSecret}' >&2; exit 1`]),
          sleepMs: async () => {},
          waitMs: 10,
          pollMs: 5,
        }),
    } as unknown as TermProbeSource)
    expect(isDeclaredUntestable(cmdFailed)).toBe(false)
    expect(cmdFailed.tests?.[0]?.status).toBe("probe-todo")
    expect(cmdFailed.note).toBe("Ghostty's system log could not be read")
    expect(JSON.stringify(cmdFailed)).not.toContain(stderrSecret)
    expect(JSON.parse(cmdFailed.response ?? "{}")).toMatchObject({
      status: "unavailable",
      detail: { errorCode: "command-failed" },
    })
    const ownedSrc = readFileSync(join(ROOT, "packages", "terminfo.dev", "src", "owned-terminal.ts"), "utf8")
    expect(ownedSrc).toContain('stdio: ["ignore", "pipe", "ignore"]')

    // 2. Control sentinel missing (e.g. run 53337217518) -> Open with exact sentinel reason, never untestable.
    const noSentinel = makeGhosttySim({ dropSentinel: true })
    let tick = 1_000_000
    const missingControl = await wrapped.term!({
      write: noSentinel.write,
      readAppSemanticState: (featureId: string, write: (s: string) => void) =>
        readHostedGhosttyDynamicColorLog({
          featureId,
          write,
          appPid: noSentinel.pid,
          expectedLaunchRunId: RUN_ID,
          muxAttachmentProof: undefined,
          isOwnerLive: () => true,
          targetVersion: "1.4.0",
          envRunId: RUN_ID,
          envMuxKind: "",
          readUnifiedLog: () => noSentinel.events,
          now: () => (tick += 10),
          sleepMs: async () => {},
          waitMs: 20,
          pollMs: 5,
        }),
    } as unknown as TermProbeSource)
    expect(isDeclaredUntestable(missingControl)).toBe(false)
    expect(missingControl.tests?.[0]?.status).toBe("probe-todo")
    expect(missingControl.note).toContain("did not emit sentinel OSC 116")

    // 3. Readable log + good controls + silent target -> keeps declared "can't be tested" (untestable).
    const noTarget = makeGhosttySim({ dropTarget: true })
    const silentTarget = await wrapped.term!({
      write: noTarget.write,
      readAppSemanticState: (featureId: string, write: (s: string) => void) =>
        readHostedGhosttyDynamicColorLog({
          featureId,
          write,
          appPid: noTarget.pid,
          expectedLaunchRunId: RUN_ID,
          muxAttachmentProof: undefined,
          isOwnerLive: () => true,
          targetVersion: "1.4.0",
          envRunId: RUN_ID,
          envMuxKind: "",
          readUnifiedLog: () => noTarget.events,
          sleepMs: async () => {},
          waitMs: 20,
          pollMs: 5,
        }),
    } as unknown as TermProbeSource)
    expect(isDeclaredUntestable(silentTarget)).toBe(true)
    expect(silentTarget.tests?.[0]?.status).toBe("untestable")
  })
})

describe("Piece 129 point 4: content/annotations.json xterm.js OSC 10 & 11 accuracy", () => {
  test("xtermjs OSC 10 and OSC 11 notes explain browser vs headless in plain words", () => {
    const annotations = JSON.parse(readFileSync(join(ROOT, "content", "annotations.json"), "utf8")) as Record<
      string,
      { note: string }
    >
    for (const key of ["xtermjs:extensions.osc10-fg-color", "xtermjs:extensions.osc11-bg-color"]) {
      expect(annotations[key]?.note, key).toBe(
        "The browser version of xterm.js answers this question. The headless version we test has no colors to report.",
      )
    }
  })
})

describe("Piece 139: rows outside an app's debug-log list keep declared untestable word for word", () => {
  const untestableOwn = declaredUntestableResult(
    "Untestable (no setup): OSC 13/14/17/19 colour setup does not work on this app, so this command has nothing to act on.",
    { colorSetup: false },
  )

  test("VS Code working log asked only about editing.decsace keeps OSC 117 untestable word for word (and identical without a log)", async () => {
    expect(EDITOR_LOG_TRACED_PROBES).toContain("editing.decsace")
    expect(EDITOR_LOG_TRACED_PROBES).not.toContain("extensions.osc117-reset-highlight-bg")

    const nonce = "a1b2c3d4"
    const base = 70000
    const fence = (k: number) => ({
      identifier: base + 1 + k,
      match: "text" as const,
      data: `${nonce}-m${k}`,
      completed: true,
    })
    const look: EditorParserLogLook = {
      app: "VS Code",
      logSwitch: ["--log", "debug"],
      logLevel: "debug",
      logFile: "terminal.log",
      payloadMatch: "text",
      known: {
        nonce,
        markerBase: base,
        index: 200,
        original: "rgb:ffff/0000/d7d7",
        sentBel: "rgb:11/22/33",
        afterBel: "rgb:1111/2222/3333",
        sentSt: "rgb:44/55/66",
        afterSt: "rgb:4444/5555/6666",
        restored: "rgb:ffff/0000/d7d7",
        effect: true,
      },
      entries: [
        fence(0),
        fence(1),
        fence(2),
        { identifier: base, match: "text", data: nonce, completed: true },
        fence(3),
        { identifier: base, match: "text", data: nonce, completed: true },
        fence(4),
        fence(5),
        fence(6),
        fence(7),
      ],
      slots: [],
      csiControls: {
        known: { body: "CSI 0 m", identifier: "m", params: [0], start: base + 5, end: base + 6 },
        unknown: { body: "CSI 9999 * z", identifier: "*z", params: [9999], start: base + 6, end: base + 7 },
      },
      csiSlots: [{ body: "CSI 2 * x", identifier: "*x", params: [2], start: base + 7, end: base + 8 }],
      csiSlotEntries: {
        known: [],
        unknown: [{ kind: "csi", match: "text", identifier: "*z", params: [9999] }],
        "CSI 2 * x": [{ kind: "csi", match: "text", identifier: "*x", params: [2] }],
      },
    }

    // Confirm the working log genuinely decides its asked row (editing.decsace) and marks the unasked row asked: false.
    expect(gradeParserTrace(editorParserTraceReading(look, ["CSI 2 * x"])).observation?.outcome).toBe("unsupported")
    const unaskedReading = editorParserTraceReading(look, ["117"])
    expect("unavailable" in unaskedReading && unaskedReading.asked).toBe(false)

    const row = withConsoleFacts({
      id: "extensions.osc117-reset-highlight-bg",
      term: async () => untestableOwn,
    } as unknown as ProbeDefinition)
    const withLog = await row.term!({
      readParserTrace: async (cmds: readonly string[]) => editorParserTraceReading(look, cmds),
    } as unknown as TermProbeSource)
    const withoutLog = await row.term!({} as unknown as TermProbeSource)
    expect(withLog).toEqual(untestableOwn)
    expect(withoutLog).toEqual(untestableOwn)

    // Contrast: an asked row whose entry is missing from the log (not asked: false) becomes Open.
    const missingLineLook: EditorParserLogLook = {
      ...look,
      csiSlotEntries: { ...look.csiSlotEntries!, "CSI 2 * x": undefined as unknown as [] },
    }
    const askedRow = withConsoleFacts({
      id: "editing.decsace",
      term: async () => untestableOwn,
    } as unknown as ProbeDefinition)
    const askedMissing = await askedRow.term!({
      readParserTrace: async (cmds: readonly string[]) => editorParserTraceReading(missingLineLook, cmds),
    } as unknown as TermProbeSource)
    expect(isDeclaredUntestable(askedMissing)).toBe(false)
    expect(askedMissing.notTested?.noObservable).toContain("lacks CSI 2 * x")

    // Missing CSI controls on a sent CSI row is a collection failure -> Open, never untestable.
    const noCsiControlsLook: EditorParserLogLook = {
      ...look,
      csiControls: undefined,
      csiSlots: undefined,
      csiSlotEntries: undefined,
    }
    const askedNoControls = await askedRow.term!({
      readParserTrace: async (cmds: readonly string[]) => editorParserTraceReading(noCsiControlsLook, cmds),
    } as unknown as TermProbeSource)
    expect(isDeclaredUntestable(askedNoControls)).toBe(false)
    expect(askedNoControls.notTested?.noObservable).toContain("CSI controls were not collected")
  })

  test("iTerm2 working log asked only about OSC 176 keeps OSC 117 untestable word for word (and identical without a log)", async () => {
    expect(ITERM2_DEBUG_LOG_PROBES).toContain("extensions.osc176-app-id")
    expect(ITERM2_DEBUG_LOG_PROBES).not.toContain("extensions.osc117-reset-highlight-bg")

    const look: ITerm2ParserLogLook = {
      app: "iTerm2",
      nonce: "n1",
      logSwitch: "StartDebugLoggingAutomatically",
      logFile: "debuglog.txt",
      startFence: "f0",
      finalFence: "f6",
      known: {
        nonce: "n1",
        markerBase: 71000,
        index: 200,
        original: "rgb:0000/0000/0000",
        sentBel: "rgb:11/22/33",
        afterBel: "rgb:1111/2222/3333",
        sentSt: "rgb:44/55/66",
        afterSt: "rgb:4444/5555/6666",
        restored: "rgb:0000/0000/0000",
        effect: true,
        belStart: "f0",
        belEnd: "f1",
        stStart: "f1",
        stEnd: "f2",
      },
      unknownSlot: {
        id: 71000,
        payload: "n1-unknown",
        belStart: "f2",
        belEnd: "f3",
        stStart: "f3",
        stEnd: "f4",
      },
      slots: [
        { body: "176;terminfo-test", payload: "terminfo-test", belStart: "f4", belEnd: "f5", stStart: "f5", stEnd: "f6" },
      ],
      entries: [
        { type: "VT100_NOTSUPPORT", payload: "f0" },
        { type: "XTERMCC_SET_RGB", payload: "200;rgb:11/22/33" },
        { type: "VT100_NOTSUPPORT", payload: "f1" },
        { type: "XTERMCC_SET_RGB", payload: "200;rgb:44/55/66" },
        { type: "VT100_NOTSUPPORT", payload: "f2" },
        { type: "VT100_NOTSUPPORT", payload: "n1-unknown" },
        { type: "VT100_NOTSUPPORT", payload: "f3" },
        { type: "VT100_NOTSUPPORT", payload: "n1-unknown" },
        { type: "VT100_NOTSUPPORT", payload: "f4" },
        { type: "VT100_NOTSUPPORT", payload: "terminfo-test" },
        { type: "VT100_NOTSUPPORT", payload: "f5" },
        { type: "VT100_NOTSUPPORT", payload: "terminfo-test" },
        { type: "VT100_NOTSUPPORT", payload: "f6" },
      ],
    }

    expect(gradeParserTrace(iterm2ParserTraceReading(look, ["176;terminfo-test"])).observation?.outcome).toBe(
      "unsupported",
    )
    const unaskedReading = iterm2ParserTraceReading(look, ["117"])
    expect("unavailable" in unaskedReading && unaskedReading.asked).toBe(false)

    const row = withConsoleFacts({
      id: "extensions.osc117-reset-highlight-bg",
      term: async () => untestableOwn,
    } as unknown as ProbeDefinition)
    const withLog = await row.term!({
      readParserTrace: async (cmds: readonly string[]) => iterm2ParserTraceReading(look, cmds),
    } as unknown as TermProbeSource)
    const withoutLog = await row.term!({} as unknown as TermProbeSource)
    expect(withLog).toEqual(untestableOwn)
    expect(withoutLog).toEqual(untestableOwn)
  })

  test("Warp working log asked only about OSC 176 keeps OSC 117 untestable word for word (and identical without a log)", async () => {
    expect(WARP_DEBUG_LOG_PROBES).toContain("extensions.osc176-app-id")
    expect(WARP_DEBUG_LOG_PROBES).not.toContain("extensions.osc117-reset-highlight-bg")

    const f = (k: number) => ({ id: 72001 + k, label: `w-m${k}` })
    const fe = (k: number) => ({ kind: "unhandled" as const, params: [String(72001 + k), `w-m${k}`] })
    const look: WarpParserLogLook = {
      app: "Warp",
      nonce: "w",
      logSwitch: WARP_LOG_SWITCH,
      logFile: "stderr",
      positionAnswersOk: true,
      startFence: f(0),
      finalFence: f(10),
      controls: {
        osc133A: { body: "133;A", params: ["133", "A"], belStart: f(0), belEnd: f(1), stStart: f(1), stEnd: f(2) },
        osc2: {
          belBody: "2;bel",
          belParams: ["2", "bel"],
          stBody: "2;st",
          stParams: ["2", "st"],
          belStart: f(2),
          belEnd: f(3),
          stStart: f(3),
          stEnd: f(4),
        },
        osc133Z: { body: "133;Z", params: ["133", "Z"], belStart: f(4), belEnd: f(5), stStart: f(5), stEnd: f(6) },
        osc7999: { body: "7999", params: ["7999"], belStart: f(6), belEnd: f(7), stStart: f(7), stEnd: f(8) },
      },
      slots: [
        {
          body: "176;terminfo-test",
          params: ["176", "terminfo-test"],
          belStart: f(8),
          belEnd: f(9),
          stStart: f(9),
          stEnd: f(10),
        },
      ],
      entries: [
        fe(0),
        { kind: "prompt-marker", marker: "StartPrompt { kind: Initial }" },
        fe(1),
        { kind: "prompt-marker", marker: "StartPrompt { kind: Initial }" },
        fe(2),
        fe(3),
        fe(4),
        { kind: "unhandled", params: ["133", "Z"] },
        fe(5),
        { kind: "unhandled", params: ["133", "Z"] },
        fe(6),
        { kind: "unhandled", params: ["7999"] },
        fe(7),
        { kind: "unhandled", params: ["7999"] },
        fe(8),
        { kind: "unhandled", params: ["176", "terminfo-test"] },
        fe(9),
        { kind: "unhandled", params: ["176", "terminfo-test"] },
        fe(10),
      ],
    }

    expect(gradeParserTrace(warpParserTraceReading(look, ["176;terminfo-test"])).observation?.outcome).toBe(
      "unsupported",
    )
    const unaskedReading = warpParserTraceReading(look, ["117"])
    expect("unavailable" in unaskedReading && unaskedReading.asked).toBe(false)

    const row = withConsoleFacts({
      id: "extensions.osc117-reset-highlight-bg",
      term: async () => untestableOwn,
    } as unknown as ProbeDefinition)
    const withLog = await row.term!({
      readParserTrace: async (cmds: readonly string[]) => warpParserTraceReading(look, cmds),
    } as unknown as TermProbeSource)
    const withoutLog = await row.term!({} as unknown as TermProbeSource)
    expect(withLog).toEqual(untestableOwn)
    expect(withoutLog).toEqual(untestableOwn)

    // Missing CSI controls or missing CSI slot on a sent CSI row is a failure -> Open, never untestable.
    const decsaceRow = withConsoleFacts({
      id: "editing.decsace",
      term: async () => untestableOwn,
    } as unknown as ProbeDefinition)
    const warpNoCsiControls = await decsaceRow.term!({
      readParserTrace: async (cmds: readonly string[]) => warpParserTraceReading(look, cmds),
    } as unknown as TermProbeSource)
    expect(isDeclaredUntestable(warpNoCsiControls)).toBe(false)
    expect(warpNoCsiControls.notTested?.noObservable).toContain("was not asked about CSI commands")

    const warpMissingCsiSlot = await decsaceRow.term!({
      readParserTrace: async (cmds: readonly string[]) =>
        warpParserTraceReading(
          {
            ...look,
            csiControls: {
              knownCsi: { body: "CSI 0 m", action: "m", params: "0", intermediates: [], start: f(0), end: f(1) },
              unknownIntermediateCsi: {
                body: "CSI 9999 * z",
                action: "z",
                params: "9999",
                intermediates: [42],
                start: f(1),
                end: f(2),
              },
              unknownSgrCsi: {
                body: "CSI 9999 m",
                action: "m",
                params: "9999",
                intermediates: [],
                start: f(2),
                end: f(3),
              },
            },
            csiSlots: [],
          },
          cmds,
        ),
    } as unknown as TermProbeSource)
    expect(isDeclaredUntestable(warpMissingCsiSlot)).toBe(false)
    expect(warpMissingCsiSlot.notTested?.noObservable).toContain("was not asked about this command")
  })

  test("Alacritty working log asked only about OSC 113 keeps editing.decsace untestable word for word (and identical without a log)", async () => {
    expect(ALACRITTY_MACOS_DEBUG_LOG_PROBES).toContain("extensions.osc113-reset-pointer-fg")
    expect(ALACRITTY_MACOS_DEBUG_LOG_PROBES).not.toContain("editing.decsace")

    const f = (k: number) => ({ id: 73001 + k, label: `a-m${k}` })
    const fe = (k: number) => ({ kind: "unhandled" as const, params: [String(73001 + k), `a-m${k}`] })
    const look: AlacrittyParserLogLook = {
      app: "Alacritty",
      nonce: "a",
      logSwitch: ALACRITTY_LOG_SWITCH,
      logFile: "stdout",
      positionAnswersOk: true,
      startFence: f(0),
      finalFence: f(6),
      controls: {
        osc2: {
          belBody: "2;bel",
          belParams: ["2", "bel"],
          stBody: "2;st",
          stParams: ["2", "st"],
          belStart: f(0),
          belEnd: f(1),
          stStart: f(1),
          stEnd: f(2),
        },
        osc7999: { body: "7999", params: ["7999"], belStart: f(2), belEnd: f(3), stStart: f(3), stEnd: f(4) },
      },
      slots: [{ body: "113", params: ["113"], belStart: f(4), belEnd: f(5), stStart: f(5), stEnd: f(6) }],
      entries: [
        fe(0),
        fe(1),
        fe(2),
        { kind: "unhandled", params: ["7999"] },
        fe(3),
        { kind: "unhandled", params: ["7999"] },
        fe(4),
        { kind: "unhandled", params: ["113"] },
        fe(5),
        { kind: "unhandled", params: ["113"] },
        fe(6),
      ],
    }

    expect(gradeParserTrace(alacrittyParserTraceReading(look, ["113"])).observation?.outcome).toBe("unsupported")
    const unaskedReading = alacrittyParserTraceReading(look, ["CSI 2 * x"])
    expect("unavailable" in unaskedReading && unaskedReading.asked).toBe(false)

    const row = withConsoleFacts({
      id: "editing.decsace",
      term: async () => untestableOwn,
    } as unknown as ProbeDefinition)
    const withLog = await row.term!({
      readParserTrace: async (cmds: readonly string[]) => alacrittyParserTraceReading(look, cmds),
    } as unknown as TermProbeSource)
    const withoutLog = await row.term!({} as unknown as TermProbeSource)
    expect(withLog).toEqual(untestableOwn)
    expect(withoutLog).toEqual(untestableOwn)
  })
})
