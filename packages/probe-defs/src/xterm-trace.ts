/**
 * Pure parser, validator, and constants for xterm's `--enable-trace` control build (#34529 Pieces 54 & 63).
 *
 * When xterm 414 is built from the exact same source archive and configure options plus `--enable-trace`,
 * each OSC writes `CASE_ST: ...` or `CASE_BELL - bell`, followed by `do_osc <payload>`, and either:
 * - `do_osc - unrecognized code` when xterm's `do_osc` dispatch reaches its default arm (`misc.c`),
 * - `do_osc found no data` when an OSC has no `;` data separator (`misc.c:4170-4186`), or
 * - normal known handling.
 * Each control send is followed by `CSI 6 n`, which xterm logs as `...request CPR` and `writePtyData <n>:\033[<r>;<c>R`.
 */

/** Exact record wording required for xterm trace-control negatives (#34529 Piece 54). */
export const XTERM_TRACE_RECORD_NOTE =
  "xterm's own trace calls this command an unrecognized code. The trace comes from the same source built with its trace option, because the normal build leaves it out."

/** Exact record wording required for xterm OSC 555 trace-control negative (#34529 Piece 63). */
export const XTERM_TRACE_OSC555_RECORD_NOTE =
  "xterm's own trace drops this command for having no text, and calls its number an unrecognized code when it has some. The trace comes from the same source built with its trace option, because the normal build leaves it out."

/** Known OSC 2 control payload expected to NOT be followed by `do_osc - unrecognized code`. */
export const XTERM_TRACE_KNOWN_OSC2 = "2;known-title-2"

/** Made-up OSC 7999 control payload expected to be followed by `do_osc - unrecognized code` for both endings. */
export const XTERM_TRACE_UNKNOWN_7999 = "7999;made-up"

/** Bare made-up OSC 7999 control payload expected to be followed by `do_osc found no data` for both endings (#34529 Piece 63). */
export const XTERM_TRACE_BARE_7999 = "7999"

/** Bare known OSC 4 (needs text) control payload expected to be followed by `do_osc found no data` for both endings (#34529 Piece 63). */
export const XTERM_TRACE_BARE_KNOWN_4 = "4"

/** OSC 555 with made-up text expected to be followed by `do_osc - unrecognized code` for both endings (#34529 Piece 63). */
export const XTERM_TRACE_OSC555_WITH_TEXT = "555;made-up"

/** Control payloads sent at the start of an xterm `--enable-trace` control run (each with ST and BEL). */
export const XTERM_TRACE_CONTROL_PAYLOADS: readonly string[] = [
  XTERM_TRACE_KNOWN_OSC2,
  XTERM_TRACE_UNKNOWN_7999,
  XTERM_TRACE_BARE_7999,
  XTERM_TRACE_BARE_KNOWN_4,
  XTERM_TRACE_OSC555_WITH_TEXT,
]

/** Exact command payloads (without ESC ] or terminator) for each of the 22 xterm 414 rows. */
export const XTERM_TRACE_ROW_COMMANDS: Readonly<Record<string, readonly string[]>> = {
  "extensions.osc133-a": ["133;A"],
  "extensions.osc133-b": ["133;B"],
  "extensions.osc133-c": ["133;C"],
  "extensions.osc133-d": ["133;D;0"],
  "extensions.osc133-p": ["133;P"],
  "extensions.semantic-prompts": ["133;A", "133;C", "133;D;0"],
  "extensions.osc633-a": ["633;A"],
  "extensions.osc633-b": ["633;B"],
  "extensions.osc633-c": ["633;C"],
  "extensions.osc633-d": ["633;D;0"],
  "extensions.osc633-e": ["633;E;ls -la;nonce123"],
  "extensions.osc633-p": ["633;P;Cwd=/tmp"],
  "extensions.osc-633-vscode": ["633;A", "633;C", "633;D;0"],
  "extensions.osc7-cwd": ["7;file://localhost/terminfo-cwd"],
  "extensions.osc8": ["8;id=terminfo;https://terminfo.dev/osc8", "8;;"],
  "extensions.osc9-progress": ["9;4;1;50"],
  "extensions.osc176-app-id": ["176;terminfo-test"],
  "extensions.osc440-audio": ["440;bell.wav"],
  "extensions.osc555-flash": ["555"],
  "extensions.osc666-termprop": ["666;test-prop=value"],
  "extensions.osc710-font-normal": ["710;monospace"],
  "extensions.osc3008-context": ["3008;start=terminfo-probe;type=command"],
}

/** Whole-set rows that are No only when A, C, and D are each No in the same run. */
export const XTERM_TRACE_WHOLE_SET_MEMBERS: Readonly<Record<string, readonly [string, string, string]>> = {
  "extensions.semantic-prompts": ["extensions.osc133-a", "extensions.osc133-c", "extensions.osc133-d"],
  "extensions.osc-633-vscode": ["extensions.osc633-a", "extensions.osc633-c", "extensions.osc633-d"],
}

/** All distinct OSC payloads sent in the xterm trace control run (controls + all 22 rows). */
export const XTERM_TRACE_ALL_PAYLOADS: readonly string[] = [
  ...XTERM_TRACE_CONTROL_PAYLOADS,
  ...new Set(Object.values(XTERM_TRACE_ROW_COMMANDS).flat()),
]

export type XtermTraceEndingVerdict = "unrecognized" | "found-no-data" | "known" | "mixed"

export interface XtermTraceCommandVerdict {
  readonly payload: string
  readonly st?: XtermTraceEndingVerdict
  readonly bel?: XtermTraceEndingVerdict
  readonly stCpr?: boolean
  readonly belCpr?: boolean
}

export interface XtermTraceControlRecord {
  readonly terminalId: "xterm"
  readonly controlRunId: string
  readonly version: string
  readonly sourceArchiveSha256: string
  readonly configureFlags: readonly string[]
  readonly traceSha256: string
  readonly controls: {
    readonly osc2: XtermTraceCommandVerdict
    readonly madeUp7999: XtermTraceCommandVerdict
    readonly bareMadeUp7999?: XtermTraceCommandVerdict
    readonly bareKnown4?: XtermTraceCommandVerdict
    readonly osc555WithText?: XtermTraceCommandVerdict
  }
  readonly commands: Readonly<Record<string, XtermTraceCommandVerdict>>
}

export interface XtermDeliveredBuild {
  readonly version: string
  readonly sourceArchiveSha256: string
  readonly configureFlags: readonly string[]
}

const SHA256_HEX = /^[0-9a-f]{64}$/
const DO_OSC_PREFIX = "do_osc "
const DO_OSC_UNRECOGNIZED = "do_osc - unrecognized code"
const DO_OSC_FOUND_NO_DATA = "do_osc found no data"
const TRACE_REQUEST_CPR = "...request CPR"
const TRACE_WRITE_CPR = /^writePtyData \d+:\\033\[\d+;\d+R$/
const DA1_REPLY = /\x1b\[\?[0-9;]*c/
const EXACT_CPR = /^\x1b\[\d+;\d+R$/

type SingleOscVerdict = "unrecognized" | "found-no-data" | "known"

interface ParsedOscEntry {
  payload: string
  terminator: "st" | "bel" | "unknown"
  verdict: SingleOscVerdict
  verdictOpen: boolean
  sawCprReq: boolean
  cpr: boolean
}

function mergeEndingVerdict(
  current: XtermTraceEndingVerdict | undefined,
  next: SingleOscVerdict,
): XtermTraceEndingVerdict {
  if (current === undefined) return next
  return current === next ? current : "mixed"
}

function mergeCpr(current: boolean | undefined, next: boolean): boolean {
  return current === undefined ? next : current && next
}

/**
 * Parse xterm's `Trace-parent.out` for the requested exact OSC payloads.
 *
 * Each `do_osc <payload>` line is paired with its immediately preceding terminator line
 * (`CASE_ST:...` -> ST, `CASE_BELL...` -> BEL), with whether xterm logged `do_osc - unrecognized code`
 * or `do_osc found no data` before the following CPR request, and with whether `...request CPR` was
 * followed by `writePtyData <n>:\033[<row>;<col>R` before the next `do_osc`.
 */
export function parseXtermTraceOsc(
  traceText: string,
  payloads: readonly string[] = XTERM_TRACE_ALL_PAYLOADS,
): Readonly<Record<string, XtermTraceCommandVerdict>> {
  const entries: ParsedOscEntry[] = []
  let previousNonEmpty = ""
  let lastOsc: ParsedOscEntry | undefined
  for (const rawLine of traceText.split(/\r?\n/)) {
    const line = rawLine.trimEnd()
    if (line === DO_OSC_UNRECOGNIZED) {
      if (lastOsc !== undefined && lastOsc.verdictOpen) {
        lastOsc.verdict = "unrecognized"
        lastOsc.verdictOpen = false
      }
      previousNonEmpty = line
      continue
    }
    if (line === DO_OSC_FOUND_NO_DATA) {
      if (lastOsc !== undefined && lastOsc.verdictOpen) {
        lastOsc.verdict = "found-no-data"
        lastOsc.verdictOpen = false
      }
      previousNonEmpty = line
      continue
    }
    if (line === TRACE_REQUEST_CPR) {
      if (lastOsc !== undefined) {
        lastOsc.verdictOpen = false
        lastOsc.sawCprReq = true
      }
      previousNonEmpty = line
      continue
    }
    if (TRACE_WRITE_CPR.test(line)) {
      if (lastOsc !== undefined && lastOsc.sawCprReq) {
        lastOsc.cpr = true
        lastOsc.sawCprReq = false
      }
      previousNonEmpty = line
      continue
    }
    if (line.startsWith(DO_OSC_PREFIX)) {
      const payload = line.slice(DO_OSC_PREFIX.length)
      const terminator: ParsedOscEntry["terminator"] = previousNonEmpty.startsWith("CASE_ST:")
        ? "st"
        : previousNonEmpty.startsWith("CASE_BELL")
          ? "bel"
          : "unknown"
      const entry: ParsedOscEntry = {
        payload,
        terminator,
        verdict: "known",
        verdictOpen: true,
        sawCprReq: false,
        cpr: false,
      }
      entries.push(entry)
      lastOsc = entry
      previousNonEmpty = line
      continue
    }
    if (line.length > 0) previousNonEmpty = line
  }
  const wanted = new Set(payloads)
  const buckets = new Map<
    string,
    { st?: XtermTraceEndingVerdict; bel?: XtermTraceEndingVerdict; stCpr?: boolean; belCpr?: boolean }
  >()
  for (const payload of wanted) buckets.set(payload, {})
  for (const entry of entries) {
    const bucket = buckets.get(entry.payload)
    if (!bucket) continue
    if (entry.terminator === "st") {
      bucket.st = mergeEndingVerdict(bucket.st, entry.verdict)
      bucket.stCpr = mergeCpr(bucket.stCpr, entry.cpr)
    } else if (entry.terminator === "bel") {
      bucket.bel = mergeEndingVerdict(bucket.bel, entry.verdict)
      bucket.belCpr = mergeCpr(bucket.belCpr, entry.cpr)
    }
  }
  const result: Record<string, XtermTraceCommandVerdict> = {}
  for (const payload of wanted) {
    const bucket = buckets.get(payload)!
    result[payload] = {
      payload,
      ...(bucket.st !== undefined && { st: bucket.st }),
      ...(bucket.bel !== undefined && { bel: bucket.bel }),
      ...(bucket.stCpr !== undefined && { stCpr: bucket.stCpr }),
      ...(bucket.belCpr !== undefined && { belCpr: bucket.belCpr }),
    }
  }
  return result
}

/**
 * True only when `controlFlags` equals `deliveredFlags` with `--enable-trace` added once and nothing else changed,
 * and `deliveredFlags` itself does not carry `--enable-trace`.
 */
export function configureFlagsDifferOnlyByEnableTrace(
  deliveredFlags: readonly string[],
  controlFlags: readonly string[],
): boolean {
  if (deliveredFlags.includes("--enable-trace")) return false
  if (controlFlags.length !== deliveredFlags.length + 1) return false
  const remaining = [...controlFlags]
  const traceIndex = remaining.indexOf("--enable-trace")
  if (traceIndex < 0) return false
  remaining.splice(traceIndex, 1)
  if (remaining.includes("--enable-trace")) return false
  const expected = [...deliveredFlags].sort()
  remaining.sort()
  return expected.every((flag, index) => flag === remaining[index])
}

/**
 * Validate condition 3(a): control build uses the exact same source archive SHA-256 and version as the delivered build,
 * and its configure options differ by `--enable-trace` alone. Returns `undefined` when valid, or an open reason.
 */
export function validateXtermTraceControlBuild(
  control: XtermTraceControlRecord,
  delivered: XtermDeliveredBuild,
): string | undefined {
  if (control.terminalId !== "xterm") {
    return `xterm trace control names terminal ${JSON.stringify(control.terminalId)} instead of "xterm"`
  }
  if (!control.version || !delivered.version || control.version !== delivered.version) {
    return `xterm trace control version ${JSON.stringify(control.version)} differs from delivered build ${JSON.stringify(delivered.version)}`
  }
  if (!SHA256_HEX.test(control.sourceArchiveSha256) || !SHA256_HEX.test(delivered.sourceArchiveSha256)) {
    return "xterm trace control or delivered build lacks a valid source archive SHA-256"
  }
  if (control.sourceArchiveSha256 !== delivered.sourceArchiveSha256) {
    return `xterm trace control source archive SHA-256 ${control.sourceArchiveSha256} differs from delivered build ${delivered.sourceArchiveSha256}`
  }
  if (!configureFlagsDifferOnlyByEnableTrace(delivered.configureFlags, control.configureFlags)) {
    return "xterm trace control configure options do not differ from the delivered build by --enable-trace alone"
  }
  return undefined
}

function checkVerdictAndCpr(
  verdict: XtermTraceCommandVerdict | undefined,
  label: string,
  expected: "known" | "unrecognized" | "found-no-data",
): string | undefined {
  if (!verdict) return `xterm trace control lacks do_osc record for ${label}`
  if (verdict.st !== expected || verdict.bel !== expected) {
    return `xterm trace control did not mark ${label} ${expected} on both endings (st=${verdict.st ?? "missing"}, bel=${verdict.bel ?? "missing"})`
  }
  if (verdict.stCpr !== true || verdict.belCpr !== true) {
    return `xterm trace control did not record the cursor position answer after ${label} on both endings (stCpr=${verdict.stCpr ?? "missing"}, belCpr=${verdict.belCpr ?? "missing"})`
  }
  return undefined
}

/**
 * Validate condition 3(b): in the control trace, OSC 2 is NOT unrecognized (both endings), made-up 7999 IS
 * unrecognized (both endings), and every command of this row IS unrecognized with both endings (ST and BEL),
 * with the cursor position answer after each.
 */
export function checkXtermTraceControlVerdict(
  control: XtermTraceControlRecord,
  commands: readonly string[],
): string | undefined {
  const { osc2, madeUp7999 } = control.controls
  if (osc2.st !== "known" || osc2.bel !== "known") {
    return `xterm trace control OSC 2 (${osc2.payload}) was not recognized on both endings (st=${osc2.st ?? "missing"}, bel=${osc2.bel ?? "missing"})`
  }
  if (osc2.stCpr !== true || osc2.belCpr !== true) {
    return `xterm trace control OSC 2 (${osc2.payload}) lacked the cursor position answer on both endings (stCpr=${osc2.stCpr ?? "missing"}, belCpr=${osc2.belCpr ?? "missing"})`
  }
  if (madeUp7999.st !== "unrecognized" || madeUp7999.bel !== "unrecognized") {
    return `xterm trace control made-up OSC 7999 (${madeUp7999.payload}) was not unrecognized on both endings (st=${madeUp7999.st ?? "missing"}, bel=${madeUp7999.bel ?? "missing"})`
  }
  if (madeUp7999.stCpr !== true || madeUp7999.belCpr !== true) {
    return `xterm trace control made-up OSC 7999 (${madeUp7999.payload}) lacked the cursor position answer on both endings (stCpr=${madeUp7999.stCpr ?? "missing"}, belCpr=${madeUp7999.belCpr ?? "missing"})`
  }
  if (commands.length === 0) return "no command text declared for this row"
  for (const payload of commands) {
    const verdict = control.commands[payload]
    if (!verdict) return `xterm trace control lacks do_osc record for ${JSON.stringify(payload)}`
    if (verdict.st !== "unrecognized" || verdict.bel !== "unrecognized") {
      return `xterm trace control did not mark ${JSON.stringify(payload)} unrecognized on both endings (st=${verdict.st ?? "missing"}, bel=${verdict.bel ?? "missing"})`
    }
    if (verdict.stCpr !== true || verdict.belCpr !== true) {
      return `xterm trace control did not record the cursor position answer after ${JSON.stringify(payload)} on both endings (stCpr=${verdict.stCpr ?? "missing"}, belCpr=${verdict.belCpr ?? "missing"})`
    }
  }
  return undefined
}

/**
 * Validate xterm trace control for `extensions.osc555-flash` (#34529 Piece 63).
 *
 * OSC 555 has no `;` data separator, so xterm 414 (`misc.c:4170-4186`) drops every bare number with
 * `do_osc found no data` before dispatching the code. Therefore OSC 555 is No only if in the same control run
 * (each with both ST and BEL, and the cursor position answer after each):
 * 1. bare `555`, bare made-up `7999`, and bare known `4` all stand with `found-no-data`,
 * 2. `555;made-up` stands as `unrecognized` just like `7999;made-up`, and
 * 3. `2;known-title-2` stands as `known`.
 * Any line missing or differing keeps the row open.
 */
export function checkXtermTraceOsc555Verdict(control: XtermTraceControlRecord): string | undefined {
  const osc2Err = checkVerdictAndCpr(control.controls.osc2, `OSC 2 (${control.controls.osc2.payload})`, "known")
  if (osc2Err) return osc2Err
  const madeUp7999Err = checkVerdictAndCpr(
    control.controls.madeUp7999,
    `made-up OSC 7999 (${control.controls.madeUp7999.payload})`,
    "unrecognized",
  )
  if (madeUp7999Err) return madeUp7999Err
  const bare555Err = checkVerdictAndCpr(control.commands["555"], 'bare OSC 555 ("555")', "found-no-data")
  if (bare555Err) return bare555Err
  const bare7999 = control.controls.bareMadeUp7999 ?? control.commands[XTERM_TRACE_BARE_7999]
  const bare7999Err = checkVerdictAndCpr(
    bare7999,
    `bare made-up OSC 7999 (${JSON.stringify(XTERM_TRACE_BARE_7999)})`,
    "found-no-data",
  )
  if (bare7999Err) return bare7999Err
  const bareKnown4 = control.controls.bareKnown4 ?? control.commands[XTERM_TRACE_BARE_KNOWN_4]
  const bareKnown4Err = checkVerdictAndCpr(
    bareKnown4,
    `bare known OSC 4 (${JSON.stringify(XTERM_TRACE_BARE_KNOWN_4)})`,
    "found-no-data",
  )
  if (bareKnown4Err) return bareKnown4Err
  const osc555WithText = control.controls.osc555WithText ?? control.commands[XTERM_TRACE_OSC555_WITH_TEXT]
  const osc555TextErr = checkVerdictAndCpr(
    osc555WithText,
    `OSC 555 with text (${JSON.stringify(XTERM_TRACE_OSC555_WITH_TEXT)})`,
    "unrecognized",
  )
  if (osc555TextErr) return osc555TextErr
  return undefined
}

/**
 * Validate condition 3(c) on one delivered-run send: the cursor question (`CSI 6 n`) behind the command was answered
 * before the DA1 sentinel, and ZERO other bytes arrived before or after the CPR or after DA1.
 */
export function exactCprOnly(
  replyRaw: string,
): { readonly ok: true; readonly cpr: string } | { readonly ok: false; readonly reason: string; readonly raw: string } {
  const da1 = DA1_REPLY.exec(replyRaw)
  if (!da1) {
    return {
      ok: false,
      reason: "delivered xterm run did not receive the DA1 fence behind the cursor question",
      raw: replyRaw,
    }
  }
  const before = replyRaw.slice(0, da1.index)
  const after = replyRaw.slice(da1.index + da1[0].length)
  if (after.length > 0) {
    return {
      ok: false,
      reason: `delivered xterm run returned unexpected bytes after DA1: ${JSON.stringify(after)}`,
      raw: replyRaw,
    }
  }
  if (before.length === 0) {
    return {
      ok: false,
      reason: "delivered xterm run did not answer the cursor position question (CSI 6 n)",
      raw: replyRaw,
    }
  }
  if (!EXACT_CPR.test(before)) {
    return {
      ok: false,
      reason: `delivered xterm run returned an unexpected answer beside the cursor question: ${JSON.stringify(before)}`,
      raw: replyRaw,
    }
  }
  return { ok: true, cpr: before }
}
