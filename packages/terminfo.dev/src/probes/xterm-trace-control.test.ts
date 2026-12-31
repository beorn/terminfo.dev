/**
 * @failure xterm 414's 22 OSC rows either fail to grade Unsupported with the exact required trace wording when a
 *   valid `--enable-trace` control run + `Trace-parent.out` and clean delivered CPR-only sends are supplied, OR
 *   grade Unsupported when any safeguard fails (missing control run, known command in trace, mismatched source
 *   archive SHA-256, configure flags differing by more than `--enable-trace`, failed OSC 2 or OSC 7999 control,
 *   unanswered CPR, unexpected reply in the delivered run, or missing A/C/D member on a whole-set row), OR a
 *   finished No/Open row fails the run's own reader (`parseObservation` / `parseRun` from `@terminfo/run-parser`),
 *   OR a control-only `--enable-trace` run slips through corpus placement (#34529 Piece 54).
 * @level l1
 * @consumer `runProbeBatch`, `extract_xterm_trace_control_record`, `readXtermTraceControlRecord`,
 *   `appSemanticDeclarations`, `prepareCollectedRun`, and `@terminfo/run-parser`.
 * @testonly none
 */
import { spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { afterEach, describe, expect, test, vi } from "vitest"
import {
  XTERM_TRACE_ALL_PAYLOADS,
  XTERM_TRACE_BARE_7999,
  XTERM_TRACE_BARE_KNOWN_4,
  XTERM_TRACE_CONTROL_PAYLOADS,
  XTERM_TRACE_KNOWN_OSC2,
  XTERM_TRACE_OSC555_RECORD_NOTE,
  XTERM_TRACE_OSC555_WITH_TEXT,
  XTERM_TRACE_RECORD_NOTE,
  XTERM_TRACE_ROW_COMMANDS,
  XTERM_TRACE_UNKNOWN_7999,
  configureFlagsDifferOnlyByEnableTrace,
  exactCprOnly,
  parseXtermTraceOsc,
  type ProbeSubject,
  type XtermDeliveredBuild,
  type XtermTraceControlRecord,
} from "@terminfo/probe-defs"
import { parseNonDefaultSetting, parseObservation, parseRun } from "@terminfo/run-parser"
import { derivedSuiteManifest, probeSuiteSnapshot } from "../../../admin/versions.ts"
import { prepareCollectedRun } from "../../../admin/corpus-placement.ts"
import { appSemanticDeclarations, declarations } from "../app-semantic-state.ts"
import * as terminalOwnership from "../owned-terminal.ts"
import { readXtermTraceControlRecord, runProbeBatch, sha256HexFromSri, type ProbeCapture } from "./unified.ts"

const ROOT = fileURLToPath(new URL("../../../../", import.meta.url))
const launcherScript = join(ROOT, "scripts", "linux-container-run.sh")
const originalWrite = process.stdout.write
const XTERM_414_ARCHIVE_SHA = "1c51b31fa05e07cc4d9f18d72b1ceb5cb7bebb6575118f99e6fe2539467ad2b4"
const XTERM_414_OTHER_ARCHIVE_SHA = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
const XTERM_414_DELIVERED_FLAGS = [
  "--enable-wide-chars",
  "--enable-256-color",
  "--enable-sixel-graphics",
  "--enable-regis-graphics",
  "--enable-load-vt-fonts",
  "--enable-i18n",
  "--enable-doublechars",
  "--enable-luit",
  "--enable-mini-luit",
  "--with-tty-group=tty",
  "--with-app-defaults=$(out)/lib/X11/app-defaults",
  "--enable-dec-locator",
] as const
const XTERM_414_TRACE_FLAGS = [...XTERM_414_DELIVERED_FLAGS, "--enable-trace"] as const

const DELIVERED_BUILD: XtermDeliveredBuild = {
  version: "414",
  sourceArchiveSha256: XTERM_414_ARCHIVE_SHA,
  configureFlags: [...XTERM_414_DELIVERED_FLAGS],
}

afterEach(() => {
  process.stdout.write = originalWrite
  process.stdin.removeAllListeners("data")
  vi.restoreAllMocks()
})

type TraceEndingOverride = "unrecognized" | "found-no-data" | "known" | "omit"

/** Build realistic xterm `--enable-trace` `Trace-parent.out` text for the given payloads. */
function makeTraceText(
  overrides: Readonly<
    Record<
      string,
      {
        st?: TraceEndingOverride
        bel?: TraceEndingOverride
        stCpr?: boolean
        belCpr?: boolean
      }
    >
  > = {},
  payloads: readonly string[] = XTERM_TRACE_ALL_PAYLOADS,
): string {
  const lines: string[] = ["Trace started", "params 0 (0)"]
  for (const payload of payloads) {
    const defaultVerdict: Exclude<TraceEndingOverride, "omit"> =
      payload === XTERM_TRACE_KNOWN_OSC2
        ? "known"
        : payload === "555" || payload === XTERM_TRACE_BARE_7999 || payload === XTERM_TRACE_BARE_KNOWN_4
          ? "found-no-data"
          : "unrecognized"
    const spec = overrides[payload]
    const stVerdict = spec?.st ?? defaultVerdict
    const belVerdict = spec?.bel ?? defaultVerdict
    const stCpr = spec?.stCpr ?? true
    const belCpr = spec?.belCpr ?? true
    if (stVerdict !== "omit") {
      lines.push(`CASE_ST: End of String (${payload.length} bytes) (mode=157)`)
      lines.push(`do_osc ${payload}`)
      if (stVerdict === "unrecognized") lines.push("do_osc - unrecognized code")
      else if (stVerdict === "found-no-data") lines.push("do_osc found no data")
      else lines.push("ChangeGroup: UTF-8 converted to ISO-8859-1")
      if (stCpr) {
        lines.push("...request CPR")
        lines.push("writePtyData 6:\\033[1;1R")
      }
    }
    if (belVerdict !== "omit") {
      lines.push("CASE_BELL - bell")
      lines.push(`do_osc ${payload}`)
      if (belVerdict === "unrecognized") lines.push("do_osc - unrecognized code")
      else if (belVerdict === "found-no-data") lines.push("do_osc found no data")
      else lines.push("ChangeGroup: UTF-8 converted to ISO-8859-1")
      if (belCpr) {
        lines.push("...request CPR")
        lines.push("writePtyData 6:\\033[1;1R")
      }
    }
  }
  return `${lines.join("\n")}\n`
}

function makeControlRecord(
  overrides: {
    version?: string
    sourceArchiveSha256?: string
    configureFlags?: readonly string[]
    traceOverrides?: Parameters<typeof makeTraceText>[0]
    payloads?: readonly string[]
  } = {},
): XtermTraceControlRecord {
  const traceText = makeTraceText(overrides.traceOverrides, overrides.payloads)
  const parsed = parseXtermTraceOsc(traceText)
  return {
    terminalId: "xterm",
    controlRunId: "24200000000000000000000000000242",
    version: overrides.version ?? "414",
    sourceArchiveSha256: overrides.sourceArchiveSha256 ?? XTERM_414_ARCHIVE_SHA,
    configureFlags: [...(overrides.configureFlags ?? XTERM_414_TRACE_FLAGS)],
    traceSha256: createHash("sha256").update(traceText).digest("hex"),
    controls: {
      osc2: parsed[XTERM_TRACE_KNOWN_OSC2]!,
      madeUp7999: parsed[XTERM_TRACE_UNKNOWN_7999]!,
      bareMadeUp7999: parsed[XTERM_TRACE_BARE_7999]!,
      bareKnown4: parsed[XTERM_TRACE_BARE_KNOWN_4]!,
      osc555WithText: parsed[XTERM_TRACE_OSC555_WITH_TEXT]!,
    },
    commands: parsed,
  }
}

function ownedGeometry(rows = 30, cols = 100) {
  const measured = {
    status: "measured" as const,
    at: "2026-12-31T10:20:00.000Z",
    rows,
    cols,
    stdout: `${rows} ${cols}\n`,
    stderr: "",
    source: "stty size on a /proc/self/fd reopen of the verified output device" as const,
  }
  return {
    geometrySource: measured.source,
    geometryAtGrant: measured,
    summary: "{}",
    readGeometry: async () => measured,
    dispose: async () => {},
  }
}

function stubOwnedXtermTty(
  options: {
    replyForWrite?: (chunk: string) => string | undefined
    written?: string[]
    cpr?: string
    da1?: string
  } = {},
) {
  vi.spyOn(terminalOwnership, "ownedTerminalVerifiedFor").mockReturnValue(true)
  vi.spyOn(terminalOwnership, "ownedTerminalProcessBasisFor").mockReturnValue("disposable")
  const cpr = options.cpr ?? "\x1b[1;1R"
  const da1 = options.da1 ?? "\x1b[?64;1;2;6;9;15;16;17;18;21;22;28;29c"
  const written = options.written ?? []
  const write = (chunk: string | Uint8Array): boolean => {
    const text = typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8")
    written.push(text)
    const custom = options.replyForWrite?.(text)
    if (custom !== undefined) {
      if (custom.length > 0) queueMicrotask(() => process.stdin.emit("data", Buffer.from(custom)))
      return true
    }
    if (text.includes("\x1b[6n") && text.includes("\x1b[c")) {
      queueMicrotask(() => process.stdin.emit("data", Buffer.from(`${cpr}${da1}`)))
    } else if (text.includes("\x1b[6n")) {
      queueMicrotask(() => process.stdin.emit("data", Buffer.from(cpr)))
    } else if (text.includes("\x1b[c")) {
      queueMicrotask(() => process.stdin.emit("data", Buffer.from(da1)))
    }
    return true
  }
  process.stdout.write = write as typeof process.stdout.write
  return written
}

async function runXtermBatch(options: {
  ids: string[]
  xtermTraceCapture?: boolean
  xtermTraceControl?: XtermTraceControlRecord
  xtermTraceControlRecordPath?: string
  xtermDeliveredBuild?: XtermDeliveredBuild
  capture?: ProbeCapture
  replyForWrite?: (chunk: string) => string | undefined
  written?: string[]
}) {
  stubOwnedXtermTty({
    ...(options.replyForWrite && { replyForWrite: options.replyForWrite }),
    ...(options.written && { written: options.written }),
  })
  const subject: Pick<ProbeSubject, "kind" | "id" | "version" | "os"> = {
    kind: "term",
    id: "xterm",
    version: "414",
    os: "linux",
  }
  const reviewedDeclarations = declarations.map((entry) => ({
    ...entry,
    reviewed: { on: "2026-12-31", build: `${entry.id} ${entry.version}` },
  }))
  return runProbeBatch({
    ids: options.ids,
    subject,
    askReader: true,
    appDeclarations: appSemanticDeclarations(subject, undefined, reviewedDeclarations),
    ownedTerminal: ownedGeometry(),
    captureRunId: "24300000000000000000000000000243",
    ...(options.capture && { capture: options.capture }),
    ...(options.xtermTraceCapture && { xtermTraceCapture: true }),
    ...(options.xtermTraceControl && { xtermTraceControl: options.xtermTraceControl }),
    ...(options.xtermTraceControlRecordPath && { xtermTraceControlRecordPath: options.xtermTraceControlRecordPath }),
    ...(options.xtermDeliveredBuild && { xtermDeliveredBuild: options.xtermDeliveredBuild }),
  })
}

describe("xterm --enable-trace control parser and build guards (#34529 Piece 54)", () => {
  test("parseXtermTraceOsc reads CASE_ST and CASE_BELL endings, unrecognized/found-no-data verdicts, and CPR answers", () => {
    const trace = makeTraceText({
      "133;A": { st: "unrecognized", bel: "unrecognized" },
      "133;B": { st: "known", bel: "known" },
      "133;C": { st: "unrecognized", bel: "omit" },
      "555": { st: "found-no-data", bel: "found-no-data" },
      "133;P": { st: "unrecognized", bel: "unrecognized", belCpr: false },
    })
    const parsed = parseXtermTraceOsc(trace)
    expect(parsed[XTERM_TRACE_KNOWN_OSC2]).toEqual({
      payload: XTERM_TRACE_KNOWN_OSC2,
      st: "known",
      bel: "known",
      stCpr: true,
      belCpr: true,
    })
    expect(parsed[XTERM_TRACE_UNKNOWN_7999]).toEqual({
      payload: XTERM_TRACE_UNKNOWN_7999,
      st: "unrecognized",
      bel: "unrecognized",
      stCpr: true,
      belCpr: true,
    })
    expect(parsed[XTERM_TRACE_BARE_7999]).toEqual({
      payload: XTERM_TRACE_BARE_7999,
      st: "found-no-data",
      bel: "found-no-data",
      stCpr: true,
      belCpr: true,
    })
    expect(parsed[XTERM_TRACE_BARE_KNOWN_4]).toEqual({
      payload: XTERM_TRACE_BARE_KNOWN_4,
      st: "found-no-data",
      bel: "found-no-data",
      stCpr: true,
      belCpr: true,
    })
    expect(parsed[XTERM_TRACE_OSC555_WITH_TEXT]).toEqual({
      payload: XTERM_TRACE_OSC555_WITH_TEXT,
      st: "unrecognized",
      bel: "unrecognized",
      stCpr: true,
      belCpr: true,
    })
    expect(parsed["555"]).toEqual({
      payload: "555",
      st: "found-no-data",
      bel: "found-no-data",
      stCpr: true,
      belCpr: true,
    })
    expect(parsed["133;A"]).toEqual({
      payload: "133;A",
      st: "unrecognized",
      bel: "unrecognized",
      stCpr: true,
      belCpr: true,
    })
    expect(parsed["133;B"]).toEqual({ payload: "133;B", st: "known", bel: "known", stCpr: true, belCpr: true })
    expect(parsed["133;C"]).toEqual({ payload: "133;C", st: "unrecognized", stCpr: true })
    expect(parsed["133;P"]).toEqual({
      payload: "133;P",
      st: "unrecognized",
      bel: "unrecognized",
      stCpr: true,
      belCpr: false,
    })
    expect(Object.keys(XTERM_TRACE_ROW_COMMANDS)).toHaveLength(22)
  })

  test("configureFlagsDifferOnlyByEnableTrace admits exact --enable-trace delta alone", () => {
    expect(configureFlagsDifferOnlyByEnableTrace(XTERM_414_DELIVERED_FLAGS, XTERM_414_TRACE_FLAGS)).toBe(true)
    expect(configureFlagsDifferOnlyByEnableTrace(XTERM_414_DELIVERED_FLAGS, XTERM_414_DELIVERED_FLAGS)).toBe(false)
    expect(
      configureFlagsDifferOnlyByEnableTrace(XTERM_414_DELIVERED_FLAGS, [...XTERM_414_TRACE_FLAGS, "--enable-logging"]),
    ).toBe(false)
    expect(configureFlagsDifferOnlyByEnableTrace(XTERM_414_TRACE_FLAGS, XTERM_414_TRACE_FLAGS)).toBe(false)
  })

  test("sha256HexFromSri converts Nix SRI for xterm-414.tgz accurately", () => {
    expect(sha256HexFromSri("sha256-HFGzH6BeB8xNnxjXKxzrXLe+u2V1EY+Z5v4lOUZ60rQ=")).toBe(XTERM_414_ARCHIVE_SHA)
    expect(sha256HexFromSri("not-an-sri")).toBeUndefined()
  })

  test("exactCprOnly accepts CPR + DA1 alone and rejects unanswered CPR or extra answer bytes", () => {
    expect(exactCprOnly("\x1b[1;1R\x1b[?64;1c")).toEqual({ ok: true, cpr: "\x1b[1;1R" })
    expect(exactCprOnly("\x1b[?64;1c").ok).toBe(false)
    expect(exactCprOnly("\x1b]133;A\x1b\\\x1b[1;1R\x1b[?64;1c").ok).toBe(false)
    expect(exactCprOnly("\x1b[1;1R\x1b[?64;1cextra").ok).toBe(false)
    expect(exactCprOnly("\x1b[1;1R").ok).toBe(false)
  })

  test("app-semantic-state removes xterm 414 Untestable (no way) entries for the 22 rows while keeping xterm 412 intact", () => {
    const reviewedDeclarations = declarations.map((entry) => ({
      ...entry,
      reviewed: { on: "2026-12-31", build: `${entry.id} ${entry.version}` },
    }))
    const bus = {
      observedAt: "2026-12-31T10:20:00.000Z",
      address: "absent" as const,
      socket: { path: "/fixture/bus", outcome: "absent" as const, code: "ENOENT" },
    }
    const decl414 = appSemanticDeclarations(
      { kind: "term", id: "xterm", version: "414", os: "linux" },
      bus,
      reviewedDeclarations,
    )
    const decl412 = appSemanticDeclarations(
      { kind: "term", id: "xterm", version: "412", os: "linux" },
      bus,
      reviewedDeclarations,
    )
    for (const id of Object.keys(XTERM_TRACE_ROW_COMMANDS)) {
      expect(decl414[id], `xterm 414 must not declare ${id} Untestable`).toBeUndefined()
    }
    expect(Object.keys(decl414).sort()).toEqual(["extensions.notifications", "extensions.osc777-notify"])
    expect(decl412["extensions.osc133-a"]).toContain("xterm 412")
    expect(decl412["extensions.osc8"]).toContain("xterm 412")
    expect(decl412["extensions.osc7-cwd"]).toContain("xterm 412")
    expect(Object.keys(decl412)).toHaveLength(23)
  })
})

describe("extract_xterm_trace_control_record + readXtermTraceControlRecord + placement refusal", () => {
  test("extracts a valid control record from stored control run + Trace-parent.out and refuses missing/invalid inputs", () => {
    const dir = mkdtempSync(join(tmpdir(), "xterm-trace-extract-"))
    try {
      const rawDir = join(dir, "raw")
      mkdirSync(rawDir, { recursive: true })
      const traceText = makeTraceText()
      const tracePath = join(rawDir, "Trace-parent.out")
      writeFileSync(tracePath, traceText, { mode: 0o600 })
      const runPath = join(rawDir, "v3-run.draft.json")
      const flagsJson = JSON.stringify(XTERM_414_TRACE_FLAGS)
      const validControlRun = {
        runId: "24200000000000000000000000000242",
        subject: { kind: "term", id: "xterm", version: "414", os: "linux", mux: null, outerTerminal: null },
        provenance: { sourceArtifact: { sha256: XTERM_414_ARCHIVE_SHA } },
        nonDefaultSetting: {
          setting: "configureFlag",
          value: "--enable-trace",
          default: "off",
          features: Object.keys(XTERM_TRACE_ROW_COMMANDS),
          launchEvidence: `configureFlag = --enable-trace, configureFlags = ${flagsJson}`,
        },
        rawReplies: {
          "collector.xtermBuild": JSON.stringify({ preset: "trace", configureFlags: XTERM_414_TRACE_FLAGS }),
        },
      }
      writeFileSync(runPath, JSON.stringify(validControlRun))
      const outPath = join(dir, "extracted.json")
      const extract = (input: string, out: string) =>
        spawnSync(
          "bash",
          ["-c", 'source "$1"; extract_xterm_trace_control_record "$2" "$3"', "_", launcherScript, input, out],
          {
            encoding: "utf8",
          },
        )
      const ok = extract(runPath, outPath)
      expect(ok.status, ok.stderr).toBe(0)
      const record = readXtermTraceControlRecord(outPath)
      expect(record).toBeDefined()
      expect(record?.controlRunId).toBe("24200000000000000000000000000242")
      expect(record?.sourceArchiveSha256).toBe(XTERM_414_ARCHIVE_SHA)
      expect(record?.controls.osc2).toEqual({
        payload: XTERM_TRACE_KNOWN_OSC2,
        st: "known",
        bel: "known",
        stCpr: true,
        belCpr: true,
      })
      expect(record?.controls.madeUp7999).toEqual({
        payload: XTERM_TRACE_UNKNOWN_7999,
        st: "unrecognized",
        bel: "unrecognized",
        stCpr: true,
        belCpr: true,
      })
      expect(record?.controls.bareMadeUp7999).toEqual({
        payload: XTERM_TRACE_BARE_7999,
        st: "found-no-data",
        bel: "found-no-data",
        stCpr: true,
        belCpr: true,
      })
      expect(record?.controls.bareKnown4).toEqual({
        payload: XTERM_TRACE_BARE_KNOWN_4,
        st: "found-no-data",
        bel: "found-no-data",
        stCpr: true,
        belCpr: true,
      })
      expect(record?.controls.osc555WithText).toEqual({
        payload: XTERM_TRACE_OSC555_WITH_TEXT,
        st: "unrecognized",
        bel: "unrecognized",
        stCpr: true,
        belCpr: true,
      })
      expect(record?.commands["555"]).toEqual({
        payload: "555",
        st: "found-no-data",
        bel: "found-no-data",
        stCpr: true,
        belCpr: true,
      })
      expect(record?.commands["133;A"]).toEqual({
        payload: "133;A",
        st: "unrecognized",
        bel: "unrecognized",
        stCpr: true,
        belCpr: true,
      })
      expect(record?.commands["8;id=terminfo;https://terminfo.dev/osc8"]).toEqual({
        payload: "8;id=terminfo;https://terminfo.dev/osc8",
        st: "unrecognized",
        bel: "unrecognized",
        stCpr: true,
        belCpr: true,
      })

      // Accepting the run root directory resolves raw/v3-run.draft.json + raw/Trace-parent.out too.
      const dirOut = join(dir, "from-dir.json")
      expect(extract(dir, dirOut).status).toBe(0)
      expect(readXtermTraceControlRecord(dirOut)).toEqual(record)

      // Missing Trace-parent.out beside run JSON yields {missing: ...} -> undefined.
      const noTraceDir = join(dir, "no-trace")
      mkdirSync(noTraceDir)
      const noTraceRun = join(noTraceDir, "v3-run.draft.json")
      writeFileSync(noTraceRun, JSON.stringify(validControlRun))
      const noTraceOut = join(dir, "no-trace.json")
      expect(extract(noTraceRun, noTraceOut).status).toBe(0)
      expect(readXtermTraceControlRecord(noTraceOut)).toBeUndefined()

      // Non-trace run (no --enable-trace nonDefaultSetting) is refused.
      const defaultDir = join(dir, "default-run")
      mkdirSync(defaultDir)
      writeFileSync(join(defaultDir, "Trace-parent.out"), traceText)
      const defaultRun = join(defaultDir, "v3-run.draft.json")
      writeFileSync(defaultRun, JSON.stringify({ ...validControlRun, nonDefaultSetting: undefined }))
      const defaultOut = join(dir, "default.json")
      expect(extract(defaultRun, defaultOut).status).toBe(0)
      expect(readXtermTraceControlRecord(defaultOut)).toBeUndefined()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test("corpus placement refuses an xterm --enable-trace control run as xterm's result", async () => {
    const dir = mkdtempSync(join(tmpdir(), "xterm-trace-place-"))
    try {
      const settings = JSON.parse(
        readFileSync(join(ROOT, "packages/admin/src/non-default-settings.json"), "utf8"),
      ) as Record<string, { setting: string; value: string; default: "off" | "asks-first"; features: string[] }>
      const traceSetting = parseNonDefaultSetting(
        {
          ...settings["xterm-trace"],
          launchEvidence: `configureFlag = --enable-trace, configureFlags = ${JSON.stringify(XTERM_414_TRACE_FLAGS)}`,
        },
        "xterm-trace",
      )
      const snapshot = probeSuiteSnapshot(ROOT)
      const suite = await derivedSuiteManifest(snapshot, ROOT)
      const runPath = join(dir, "v3-run.draft.json")
      const run = {
        schemaVersion: 4 as const,
        source: { kind: "live" as const },
        runId: "24200000000000000000000000000242",
        suiteId: suite.probeHash,
        probeHash: suite.probeHash,
        sourceRevision: "a".repeat(40),
        intendedSubject: {
          kind: "term" as const,
          id: "xterm",
          version: "414",
          os: "linux",
          osVersion: "6.12.0",
          outerTerminal: null,
          mux: null,
          config: null,
          permissions: null,
        },
        subject: {
          kind: "term" as const,
          id: "xterm",
          version: "414",
          os: "linux",
          osVersion: "6.12.0",
          outerTerminal: null,
          mux: null,
          config: null,
          permissions: null,
        },
        nonDefaultSetting: traceSetting,
        identity: "verified" as const,
        measuredAt: "2026-12-31T10:20:00.000Z",
        origin: { kind: "collector" as const },
        rawReplies: {},
        assertions: [],
        screenshotRefs: [],
        results: suite.catalogIds.map((featureId) => ({
          featureId,
          status: "probe-todo" as const,
          attempt: { scope: "none" as const },
          tests: [],
          reason: "Control run only",
        })),
      }
      writeFileSync(runPath, `${JSON.stringify(run, null, 2)}\n`)
      await expect(prepareCollectedRun(runPath, suite)).rejects.toThrow(
        /xterm --enable-trace run is a control-only build and can never be placed as xterm's result/,
      )
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe("real-caller runProbeBatch for xterm 414 trace control (#34529 Piece 54)", () => {
  test("grades No with exact wording and Open when a command is known, both passing parseObservation and parseRun, with zero pictures", async () => {
    const captureCalls: string[] = []
    const forbiddenCapture: ProbeCapture = async (request) => {
      captureCalls.push(request.label)
      throw new Error(`No pictures allowed in xterm trace runs; got ${request.label}`)
    }
    const control = makeControlRecord({
      traceOverrides: {
        // Leave OSC 176 as known in this mixed trace so the same batch yields BOTH a finished No and an Open row.
        "176;terminfo-test": { st: "known", bel: "known" },
      },
    })
    const ids = [
      "extensions.osc133-a",
      "extensions.osc133-c",
      "extensions.osc133-d",
      "extensions.semantic-prompts",
      "extensions.osc8",
      "extensions.osc9-progress",
      "extensions.osc555-flash",
      "extensions.osc710-font-normal",
      "extensions.osc176-app-id",
    ]
    const batch = await runXtermBatch({
      ids,
      xtermTraceControl: control,
      xtermDeliveredBuild: DELIVERED_BUILD,
      capture: forbiddenCapture,
    })

    // Zero pictures taken even on osc9-progress, osc555-flash, and osc710-font-normal.
    expect(captureCalls).toEqual([])
    expect(batch.screenshotRefs).toEqual([])
    expect(batch.ungradedDiagnostics).toEqual({})

    // Finished No rows: exact word-for-word record wording and accepted by parseObservation.
    for (const id of ids.filter((entry) => entry !== "extensions.osc176-app-id")) {
      const expectedNote = id === "extensions.osc555-flash" ? XTERM_TRACE_OSC555_RECORD_NOTE : XTERM_TRACE_RECORD_NOTE
      const row = batch.results.find((entry) => entry.featureId === id)!
      expect(row.status, `${id} should be unsupported`).toBe("unsupported")
      expect(row.reason).toBe(expectedNote)
      const obs = batch.observations.find((entry) => entry.featureId === id)!
      expect(obs).toBeDefined()
      const parsedObs = parseObservation(
        JSON.parse(JSON.stringify(obs)),
        `xterm-trace:${id}`,
        new Set([id]),
        batch.rawReplies,
        JSON.parse(JSON.stringify(batch.assertions.filter((a) => a.featureId === id))),
        batch.screenshotRefs,
        batch.textSnapshotRefs,
      )
      expect(parsedObs.outcome).toBe("unsupported")
      expect(parsedObs.note).toBe(expectedNote)
    }

    // Open row (when trace shows command as known): stays probe-todo with no observation.
    const openRow = batch.results.find((entry) => entry.featureId === "extensions.osc176-app-id")!
    expect(openRow.status).toBe("probe-todo")
    expect(openRow.reason).toMatch(/did not mark "176;terminfo-test" unrecognized on both endings/)
    expect(batch.observations.find((entry) => entry.featureId === "extensions.osc176-app-id")).toBeUndefined()

    // Full schema-4 run containing BOTH the finished No rows and the Open row passes the run's own reader (parseRun).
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
    const runDocument = {
      schemaVersion: 4 as const,
      source: { kind: "live" as const },
      runId: "24300000000000000000000000000243",
      suiteId: suite.probeHash,
      probeHash: suite.probeHash,
      sourceRevision: "a".repeat(40),
      intendedSubject: {
        kind: "term" as const,
        id: "xterm",
        version: "414",
        os: "linux",
        osVersion: "6.12.0",
        outerTerminal: null,
        mux: null,
        config: null,
        permissions: null,
      },
      subject: {
        kind: "term" as const,
        id: "xterm",
        version: "414",
        os: "linux",
        osVersion: "6.12.0",
        outerTerminal: null,
        mux: null,
        config: null,
        permissions: null,
      },
      identity: "verified" as const,
      measuredAt: "2026-12-31T10:25:00.000Z",
      origin: { kind: "collector" as const },
      rawReplies: batch.rawReplies,
      assertions: batch.assertions,
      screenshotRefs: batch.screenshotRefs,
      results: fullResults,
    }
    const loaded = parseRun(
      "xterm-414-delivered.json",
      JSON.stringify(runDocument),
      suite.catalogIds,
      new Map([[suite.probeHash, suite]]),
    )
    expect(loaded.results?.find((entry) => entry.featureId === "extensions.osc133-a")?.status).toBe("unsupported")
    expect(loaded.results?.find((entry) => entry.featureId === "extensions.osc176-app-id")?.status).toBe("probe-todo")
  })

  test("RED without control run: rows stay open (probe-todo)", async () => {
    const batch = await runXtermBatch({
      ids: ["extensions.osc133-a", "extensions.osc7-cwd", "extensions.osc8", "extensions.osc666-termprop"],
      xtermDeliveredBuild: DELIVERED_BUILD,
    })
    for (const id of ["extensions.osc133-a", "extensions.osc7-cwd", "extensions.osc8", "extensions.osc666-termprop"]) {
      expect(batch.results.find((entry) => entry.featureId === id)?.status).toBe("probe-todo")
    }
  })

  test("RED when trace shows the command as known (or only one ending unrecognized): row stays open", async () => {
    const knownBoth = await runXtermBatch({
      ids: ["extensions.osc7-cwd"],
      xtermTraceControl: makeControlRecord({
        traceOverrides: { "7;file://localhost/terminfo-cwd": { st: "known", bel: "known" } },
      }),
      xtermDeliveredBuild: DELIVERED_BUILD,
    })
    expect(knownBoth.results.find((entry) => entry.featureId === "extensions.osc7-cwd")?.status).toBe("probe-todo")

    const stOnly = await runXtermBatch({
      ids: ["extensions.osc7-cwd"],
      xtermTraceControl: makeControlRecord({
        traceOverrides: { "7;file://localhost/terminfo-cwd": { st: "unrecognized", bel: "omit" } },
      }),
      xtermDeliveredBuild: DELIVERED_BUILD,
    })
    expect(stOnly.results.find((entry) => entry.featureId === "extensions.osc7-cwd")?.status).toBe("probe-todo")
  })

  test("RED when source archives differ or configureFlags differ by more than --enable-trace: row stays open", async () => {
    const diffArchive = await runXtermBatch({
      ids: ["extensions.osc133-a"],
      xtermTraceControl: makeControlRecord({ sourceArchiveSha256: XTERM_414_OTHER_ARCHIVE_SHA }),
      xtermDeliveredBuild: DELIVERED_BUILD,
    })
    const rowArchive = diffArchive.results.find((entry) => entry.featureId === "extensions.osc133-a")!
    expect(rowArchive.status).toBe("probe-todo")
    expect(rowArchive.reason).toMatch(/source archive SHA-256/)

    const extraFlag = await runXtermBatch({
      ids: ["extensions.osc133-a"],
      xtermTraceControl: makeControlRecord({ configureFlags: [...XTERM_414_TRACE_FLAGS, "--enable-logging"] }),
      xtermDeliveredBuild: DELIVERED_BUILD,
    })
    const rowFlags = extraFlag.results.find((entry) => entry.featureId === "extensions.osc133-a")!
    expect(rowFlags.status).toBe("probe-todo")
    expect(rowFlags.reason).toMatch(/--enable-trace alone/)
  })

  test("RED when OSC 2 or made-up 7999 control fails in trace: row stays open", async () => {
    const badOsc2 = await runXtermBatch({
      ids: ["extensions.osc133-a"],
      xtermTraceControl: makeControlRecord({
        traceOverrides: { [XTERM_TRACE_KNOWN_OSC2]: { st: "unrecognized", bel: "unrecognized" } },
      }),
      xtermDeliveredBuild: DELIVERED_BUILD,
    })
    expect(badOsc2.results.find((entry) => entry.featureId === "extensions.osc133-a")?.status).toBe("probe-todo")

    const bad7999 = await runXtermBatch({
      ids: ["extensions.osc133-a"],
      xtermTraceControl: makeControlRecord({
        traceOverrides: { [XTERM_TRACE_UNKNOWN_7999]: { st: "known", bel: "known" } },
      }),
      xtermDeliveredBuild: DELIVERED_BUILD,
    })
    expect(bad7999.results.find((entry) => entry.featureId === "extensions.osc133-a")?.status).toBe("probe-todo")
  })

  test("delivered run wins: unexpected reply or unanswered CPR behind the command keeps the row open", async () => {
    const unexpectedReply = await runXtermBatch({
      ids: ["extensions.osc133-a"],
      xtermTraceControl: makeControlRecord(),
      xtermDeliveredBuild: DELIVERED_BUILD,
      replyForWrite: (chunk) => (chunk.includes("133;A") ? "\x1b]133;reply\x1b\\\x1b[1;1R\x1b[?64;1c" : undefined),
    })
    const rowReply = unexpectedReply.results.find((entry) => entry.featureId === "extensions.osc133-a")!
    expect(rowReply.status).toBe("probe-todo")
    expect(rowReply.reason).toMatch(/unexpected answer/)

    const noCpr = await runXtermBatch({
      ids: ["extensions.osc133-a"],
      xtermTraceControl: makeControlRecord(),
      xtermDeliveredBuild: DELIVERED_BUILD,
      replyForWrite: (chunk) => (chunk.includes("133;A") ? "\x1b[?64;1c" : undefined),
    })
    const rowNoCpr = noCpr.results.find((entry) => entry.featureId === "extensions.osc133-a")!
    expect(rowNoCpr.status).toBe("probe-todo")
    expect(rowNoCpr.reason).toMatch(/did not answer the cursor position question/)
  })

  test("whole-set rule: semantic-prompts and osc-633-vscode are No only if A, C, and D are each No in the same run", async () => {
    // Whole set alone without A, C, D -> stays open.
    const alone = await runXtermBatch({
      ids: ["extensions.semantic-prompts", "extensions.osc-633-vscode"],
      xtermTraceControl: makeControlRecord(),
      xtermDeliveredBuild: DELIVERED_BUILD,
    })
    expect(alone.results.find((entry) => entry.featureId === "extensions.semantic-prompts")?.status).toBe("probe-todo")
    expect(alone.results.find((entry) => entry.featureId === "extensions.osc-633-vscode")?.status).toBe("probe-todo")

    // A known (not No), C and D No -> old rule stays, whole set stays open.
    const missingA = await runXtermBatch({
      ids: ["extensions.osc633-a", "extensions.osc633-c", "extensions.osc633-d", "extensions.osc-633-vscode"],
      xtermTraceControl: makeControlRecord({ traceOverrides: { "633;A": { st: "known", bel: "known" } } }),
      xtermDeliveredBuild: DELIVERED_BUILD,
    })
    expect(missingA.results.find((entry) => entry.featureId === "extensions.osc633-a")?.status).toBe("probe-todo")
    expect(missingA.results.find((entry) => entry.featureId === "extensions.osc633-c")?.status).toBe("unsupported")
    expect(missingA.results.find((entry) => entry.featureId === "extensions.osc633-d")?.status).toBe("unsupported")
    expect(missingA.results.find((entry) => entry.featureId === "extensions.osc-633-vscode")?.status).toBe("probe-todo")

    // A No, D known (open) -> Piece 66 mark-A rule grades the whole set No because the set needs A.
    const missingD = await runXtermBatch({
      ids: ["extensions.osc633-a", "extensions.osc633-c", "extensions.osc633-d", "extensions.osc-633-vscode"],
      xtermTraceControl: makeControlRecord({ traceOverrides: { "633;D;0": { st: "known", bel: "known" } } }),
      xtermDeliveredBuild: DELIVERED_BUILD,
    })
    expect(missingD.results.find((entry) => entry.featureId === "extensions.osc633-a")?.status).toBe("unsupported")
    expect(missingD.results.find((entry) => entry.featureId === "extensions.osc633-c")?.status).toBe("unsupported")
    expect(missingD.results.find((entry) => entry.featureId === "extensions.osc633-d")?.status).toBe("probe-todo")
    expect(missingD.results.find((entry) => entry.featureId === "extensions.osc-633-vscode")?.status).toBe("unsupported")

    // A, C, D all No in the same run -> whole set is No.
    const complete633 = await runXtermBatch({
      ids: ["extensions.osc633-a", "extensions.osc633-c", "extensions.osc633-d", "extensions.osc-633-vscode"],
      xtermTraceControl: makeControlRecord(),
      xtermDeliveredBuild: DELIVERED_BUILD,
    })
    expect(complete633.results.find((entry) => entry.featureId === "extensions.osc-633-vscode")?.status).toBe(
      "unsupported",
    )
  })

  test("control-only capture mode sends OSC 2, 7999, and row commands with both ST and BEL, takes zero pictures, and never grades supported/unsupported", async () => {
    const written: string[] = []
    const batch = await runXtermBatch({
      ids: ["extensions.osc133-a", "extensions.osc9-progress"],
      xtermTraceCapture: true,
      written,
      capture: async () => {
        throw new Error("control run must take zero pictures")
      },
    })
    const combined = written.join("")
    for (const payload of XTERM_TRACE_CONTROL_PAYLOADS) {
      expect(combined).toContain(`\x1b]${payload}\x1b\\`)
      expect(combined).toContain(`\x1b]${payload}\x07`)
    }
    expect(combined).toContain("\x1b]133;A\x1b\\")
    expect(combined).toContain("\x1b]133;A\x07")
    expect(combined).toContain("\x1b]9;4;1;50\x1b\\")
    expect(combined).toContain("\x1b]9;4;1;50\x07")
    expect(batch.results.find((entry) => entry.featureId === "extensions.osc133-a")?.status).toBe("probe-todo")
    expect(batch.results.find((entry) => entry.featureId === "extensions.osc9-progress")?.status).toBe("probe-todo")
  })

  test("Piece 63 OSC 555: grades No with exact wording (parseObservation) and stays open on every single failing condition", async () => {
    // 1. Passing case: all Piece 63 control lines + CPR answers + clean delivered sends -> No with exact wording.
    const written: string[] = []
    const okBatch = await runXtermBatch({
      ids: ["extensions.osc555-flash"],
      xtermTraceControl: makeControlRecord(),
      xtermDeliveredBuild: DELIVERED_BUILD,
      written,
    })
    expect(written.join("")).toContain("\x1b]555\x1b\\")
    expect(written.join("")).toContain("\x1b]555\x07")
    const okRow = okBatch.results.find((entry) => entry.featureId === "extensions.osc555-flash")!
    expect(okRow.status).toBe("unsupported")
    expect(okRow.reason).toBe(XTERM_TRACE_OSC555_RECORD_NOTE)
    const okObs = okBatch.observations.find((entry) => entry.featureId === "extensions.osc555-flash")!
    const parsedOk = parseObservation(
      JSON.parse(JSON.stringify(okObs)),
      "xterm-trace-piece63:osc555",
      new Set(["extensions.osc555-flash"]),
      okBatch.rawReplies,
      JSON.parse(JSON.stringify(okBatch.assertions.filter((a) => a.featureId === "extensions.osc555-flash"))),
      okBatch.screenshotRefs,
      okBatch.textSnapshotRefs,
    )
    expect(parsedOk.outcome).toBe("unsupported")
    expect(parsedOk.note).toBe(XTERM_TRACE_OSC555_RECORD_NOTE)

    // 2. One failing case per Piece 63 condition (any missing/wrong line or missing CPR -> open).
    const traceFailureCases: Array<{
      name: string
      traceOverrides: Parameters<typeof makeTraceText>[0]
      expectedReason: RegExp
    }> = [
      {
        name: "bare 555 missing on BEL",
        traceOverrides: { "555": { st: "found-no-data", bel: "omit" } },
        expectedReason: /bare OSC 555/,
      },
      {
        name: "bare 555 marked known instead of found-no-data",
        traceOverrides: { "555": { st: "known", bel: "known" } },
        expectedReason: /bare OSC 555/,
      },
      {
        name: "bare 7999 missing",
        traceOverrides: { [XTERM_TRACE_BARE_7999]: { st: "omit", bel: "omit" } },
        expectedReason: /bare made-up OSC 7999/,
      },
      {
        name: "bare 7999 marked known instead of found-no-data",
        traceOverrides: { [XTERM_TRACE_BARE_7999]: { st: "known", bel: "known" } },
        expectedReason: /bare made-up OSC 7999/,
      },
      {
        name: "bare known 4 missing",
        traceOverrides: { [XTERM_TRACE_BARE_KNOWN_4]: { st: "omit", bel: "omit" } },
        expectedReason: /bare known OSC 4/,
      },
      {
        name: "bare known 4 marked known instead of found-no-data",
        traceOverrides: { [XTERM_TRACE_BARE_KNOWN_4]: { st: "known", bel: "known" } },
        expectedReason: /bare known OSC 4/,
      },
      {
        name: "555;made-up missing on ST",
        traceOverrides: { [XTERM_TRACE_OSC555_WITH_TEXT]: { st: "omit", bel: "unrecognized" } },
        expectedReason: /OSC 555 with text/,
      },
      {
        name: "555;made-up marked known instead of unrecognized",
        traceOverrides: { [XTERM_TRACE_OSC555_WITH_TEXT]: { st: "known", bel: "known" } },
        expectedReason: /OSC 555 with text/,
      },
      {
        name: "7999;made-up marked known instead of unrecognized",
        traceOverrides: { [XTERM_TRACE_UNKNOWN_7999]: { st: "known", bel: "known" } },
        expectedReason: /made-up OSC 7999/,
      },
      {
        name: "OSC 2 marked unrecognized instead of known",
        traceOverrides: { [XTERM_TRACE_KNOWN_OSC2]: { st: "unrecognized", bel: "unrecognized" } },
        expectedReason: /OSC 2/,
      },
      {
        name: "position answer (CPR) missing after bare 555 on BEL",
        traceOverrides: { "555": { belCpr: false } },
        expectedReason: /cursor position answer.*bare OSC 555/,
      },
      {
        name: "position answer (CPR) missing after bare 7999 on ST",
        traceOverrides: { [XTERM_TRACE_BARE_7999]: { stCpr: false } },
        expectedReason: /cursor position answer.*bare made-up OSC 7999/,
      },
      {
        name: "position answer (CPR) missing after bare known 4 on BEL",
        traceOverrides: { [XTERM_TRACE_BARE_KNOWN_4]: { belCpr: false } },
        expectedReason: /cursor position answer.*bare known OSC 4/,
      },
      {
        name: "position answer (CPR) missing after 555;made-up on ST",
        traceOverrides: { [XTERM_TRACE_OSC555_WITH_TEXT]: { stCpr: false } },
        expectedReason: /cursor position answer.*OSC 555 with text/,
      },
      {
        name: "position answer (CPR) missing after 7999;made-up on BEL",
        traceOverrides: { [XTERM_TRACE_UNKNOWN_7999]: { belCpr: false } },
        expectedReason: /cursor position answer.*made-up OSC 7999/,
      },
      {
        name: "position answer (CPR) missing after OSC 2 on ST",
        traceOverrides: { [XTERM_TRACE_KNOWN_OSC2]: { stCpr: false } },
        expectedReason: /cursor position answer.*OSC 2/,
      },
    ]

    for (const tc of traceFailureCases) {
      const batch = await runXtermBatch({
        ids: ["extensions.osc555-flash"],
        xtermTraceControl: makeControlRecord({ traceOverrides: tc.traceOverrides }),
        xtermDeliveredBuild: DELIVERED_BUILD,
      })
      const row = batch.results.find((entry) => entry.featureId === "extensions.osc555-flash")!
      expect(row.status, tc.name).toBe("probe-todo")
      expect(row.reason, tc.name).toMatch(tc.expectedReason)
      expect(
        batch.observations.find((entry) => entry.featureId === "extensions.osc555-flash"),
        tc.name,
      ).toBeUndefined()
    }

    // 3. Delivered run failing conditions for OSC 555: unexpected reply beside CPR, or unanswered CPR -> open.
    const extraReply = await runXtermBatch({
      ids: ["extensions.osc555-flash"],
      xtermTraceControl: makeControlRecord(),
      xtermDeliveredBuild: DELIVERED_BUILD,
      replyForWrite: (chunk) => (chunk.includes("555") ? "\x1b]555;ack\x1b\\\x1b[1;1R\x1b[?64;1c" : undefined),
    })
    expect(extraReply.results.find((entry) => entry.featureId === "extensions.osc555-flash")?.status).toBe("probe-todo")
    expect(extraReply.results.find((entry) => entry.featureId === "extensions.osc555-flash")?.reason).toMatch(
      /unexpected answer/,
    )

    const missingCpr = await runXtermBatch({
      ids: ["extensions.osc555-flash"],
      xtermTraceControl: makeControlRecord(),
      xtermDeliveredBuild: DELIVERED_BUILD,
      replyForWrite: (chunk) => (chunk.includes("555") ? "\x1b[?64;1c" : undefined),
    })
    expect(missingCpr.results.find((entry) => entry.featureId === "extensions.osc555-flash")?.status).toBe("probe-todo")
    expect(missingCpr.results.find((entry) => entry.featureId === "extensions.osc555-flash")?.reason).toMatch(
      /did not answer the cursor position question/,
    )

    // 4. Backward compatibility with a pre-Piece-63 control trace (like Run 242, lacking bare 7999 / bare 4 / 555;made-up):
    //    semicolon rows still grade No while extensions.osc555-flash stays open.
    const legacyPayloads = XTERM_TRACE_ALL_PAYLOADS.filter(
      (p) => p !== XTERM_TRACE_BARE_7999 && p !== XTERM_TRACE_BARE_KNOWN_4 && p !== XTERM_TRACE_OSC555_WITH_TEXT,
    )
    const legacyBatch = await runXtermBatch({
      ids: ["extensions.osc133-a", "extensions.osc555-flash"],
      xtermTraceControl: makeControlRecord({ payloads: legacyPayloads }),
      xtermDeliveredBuild: DELIVERED_BUILD,
    })
    expect(legacyBatch.results.find((entry) => entry.featureId === "extensions.osc133-a")?.status).toBe("unsupported")
    expect(legacyBatch.results.find((entry) => entry.featureId === "extensions.osc555-flash")?.status).toBe(
      "probe-todo",
    )
  })

  test("end-to-end control file hand-off: extract_xterm_trace_control_record -> xtermTraceControlRecordPath -> runProbeBatch grades all 22 rows No", async () => {
    const dir = mkdtempSync(join(tmpdir(), "xterm-trace-e2e-"))
    try {
      const rawDir = join(dir, "raw")
      mkdirSync(rawDir, { recursive: true })
      const traceText = makeTraceText()
      writeFileSync(join(rawDir, "Trace-parent.out"), traceText, { mode: 0o600 })
      const runPath = join(rawDir, "v3-run.draft.json")
      const flagsJson = JSON.stringify(XTERM_414_TRACE_FLAGS)
      writeFileSync(
        runPath,
        JSON.stringify({
          runId: "24200000000000000000000000000242",
          subject: { kind: "term", id: "xterm", version: "414", os: "linux", mux: null, outerTerminal: null },
          provenance: { sourceArtifact: { sha256: XTERM_414_ARCHIVE_SHA } },
          nonDefaultSetting: {
            setting: "configureFlag",
            value: "--enable-trace",
            default: "off",
            features: Object.keys(XTERM_TRACE_ROW_COMMANDS),
            launchEvidence: `configureFlag = --enable-trace, configureFlags = ${flagsJson}`,
          },
          rawReplies: {
            "collector.xtermBuild": JSON.stringify({ preset: "trace", configureFlags: XTERM_414_TRACE_FLAGS }),
          },
        }),
      )
      const recordPath = join(dir, "xterm-trace-control.json")
      const extracted = spawnSync(
        "bash",
        ["-c", 'source "$1"; extract_xterm_trace_control_record "$2" "$3"', "_", launcherScript, runPath, recordPath],
        { encoding: "utf8" },
      )
      expect(extracted.status, extracted.stderr).toBe(0)
      const all22 = Object.keys(XTERM_TRACE_ROW_COMMANDS)
      const batch = await runXtermBatch({
        ids: all22,
        xtermTraceControlRecordPath: recordPath,
        xtermDeliveredBuild: DELIVERED_BUILD,
      })
      expect(batch.ungradedDiagnostics).toEqual({})
      expect(batch.screenshotRefs).toEqual([])
      for (const id of all22) {
        const expectedNote = id === "extensions.osc555-flash" ? XTERM_TRACE_OSC555_RECORD_NOTE : XTERM_TRACE_RECORD_NOTE
        const row = batch.results.find((entry) => entry.featureId === id)!
        expect(row.status, `${id} should be unsupported`).toBe("unsupported")
        expect(row.reason).toBe(expectedNote)
        const obs = batch.observations.find((entry) => entry.featureId === id)!
        const parsedObs = parseObservation(
          JSON.parse(JSON.stringify(obs)),
          `xterm-trace-e2e:${id}`,
          new Set([id]),
          batch.rawReplies,
          JSON.parse(JSON.stringify(batch.assertions.filter((a) => a.featureId === id))),
          batch.screenshotRefs,
          batch.textSnapshotRefs,
        )
        expect(parsedObs.outcome).toBe("unsupported")
        expect(parsedObs.note).toBe(expectedNote)
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
