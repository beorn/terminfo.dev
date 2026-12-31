/**
 * Pure parser, validator, and constants for xterm's `--enable-trace` control build (#34529 Piece 54).
 *
 * When xterm 414 is built from the exact same source archive and configure options plus `--enable-trace`,
 * each OSC writes `CASE_ST: ...` or `CASE_BELL - bell`, followed by `do_osc <payload>`, and when xterm's
 * `do_osc` dispatch reaches its default arm (`misc.c`), the very next `do_osc` line is
 * `do_osc - unrecognized code`.
 */

/** Exact record wording required for xterm trace-control negatives (#34529 Piece 54). */
export const XTERM_TRACE_RECORD_NOTE =
  "xterm's own trace calls this command an unrecognized code. The trace comes from the same source built with its trace option, because the normal build leaves it out."

/** Known OSC 2 control payload expected to NOT be followed by `do_osc - unrecognized code`. */
export const XTERM_TRACE_KNOWN_OSC2 = "2;known-title-2"

/** Made-up OSC 7999 control payload expected to be followed by `do_osc - unrecognized code` for both endings. */
export const XTERM_TRACE_UNKNOWN_7999 = "7999;made-up"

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
  XTERM_TRACE_KNOWN_OSC2,
  XTERM_TRACE_UNKNOWN_7999,
  ...new Set(Object.values(XTERM_TRACE_ROW_COMMANDS).flat()),
]

export type XtermTraceEndingVerdict = "unrecognized" | "known" | "mixed"

export interface XtermTraceCommandVerdict {
  readonly payload: string
  readonly st?: XtermTraceEndingVerdict
  readonly bel?: XtermTraceEndingVerdict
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
const DA1_REPLY = /\x1b\[\?[0-9;]*c/
const EXACT_CPR = /^\x1b\[\d+;\d+R$/

interface ParsedOscEntry {
  payload: string
  terminator: "st" | "bel" | "unknown"
  unrecognized: boolean
}

function mergeEndingVerdict(
  current: XtermTraceEndingVerdict | undefined,
  next: "unrecognized" | "known",
): XtermTraceEndingVerdict {
  if (current === undefined) return next
  return current === next ? current : "mixed"
}

/**
 * Parse xterm's `Trace-parent.out` for the requested exact OSC payloads.
 *
 * Each `do_osc <payload>` line is paired with its immediately preceding terminator line
 * (`CASE_ST:...` -> ST, `CASE_BELL...` -> BEL) and with whether the very next `do_osc` line is
 * `do_osc - unrecognized code`.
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
      if (lastOsc !== undefined) {
        lastOsc.unrecognized = true
        lastOsc = undefined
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
      const entry: ParsedOscEntry = { payload, terminator, unrecognized: false }
      entries.push(entry)
      lastOsc = entry
      previousNonEmpty = line
      continue
    }
    if (line.length > 0) previousNonEmpty = line
  }
  const wanted = new Set(payloads)
  const buckets = new Map<string, { st?: XtermTraceEndingVerdict; bel?: XtermTraceEndingVerdict }>()
  for (const payload of wanted) buckets.set(payload, {})
  for (const entry of entries) {
    const bucket = buckets.get(entry.payload)
    if (!bucket) continue
    const verdict: "unrecognized" | "known" = entry.unrecognized ? "unrecognized" : "known"
    if (entry.terminator === "st") bucket.st = mergeEndingVerdict(bucket.st, verdict)
    else if (entry.terminator === "bel") bucket.bel = mergeEndingVerdict(bucket.bel, verdict)
  }
  const result: Record<string, XtermTraceCommandVerdict> = {}
  for (const payload of wanted) {
    const bucket = buckets.get(payload)!
    result[payload] = {
      payload,
      ...(bucket.st !== undefined && { st: bucket.st }),
      ...(bucket.bel !== undefined && { bel: bucket.bel }),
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

/**
 * Validate condition 3(b): in the control trace, OSC 2 is NOT unrecognized (both endings), made-up 7999 IS
 * unrecognized (both endings), and every command of this row IS unrecognized with both endings (ST and BEL).
 */
export function checkXtermTraceControlVerdict(
  control: XtermTraceControlRecord,
  commands: readonly string[],
): string | undefined {
  const { osc2, madeUp7999 } = control.controls
  if (osc2.st !== "known" || osc2.bel !== "known") {
    return `xterm trace control OSC 2 (${osc2.payload}) was not recognized on both endings (st=${osc2.st ?? "missing"}, bel=${osc2.bel ?? "missing"})`
  }
  if (madeUp7999.st !== "unrecognized" || madeUp7999.bel !== "unrecognized") {
    return `xterm trace control made-up OSC 7999 (${madeUp7999.payload}) was not unrecognized on both endings (st=${madeUp7999.st ?? "missing"}, bel=${madeUp7999.bel ?? "missing"})`
  }
  if (commands.length === 0) return "no command text declared for this row"
  for (const payload of commands) {
    const verdict = control.commands[payload]
    if (!verdict) return `xterm trace control lacks do_osc record for ${JSON.stringify(payload)}`
    if (verdict.st !== "unrecognized" || verdict.bel !== "unrecognized") {
      return `xterm trace control did not mark ${JSON.stringify(payload)} unrecognized on both endings (st=${verdict.st ?? "missing"}, bel=${verdict.bel ?? "missing"})`
    }
  }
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
