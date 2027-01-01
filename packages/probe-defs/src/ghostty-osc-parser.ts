/**
 * Pure validator and constants for Ghostty's offline OSC parser control (#34529 Piece 55 step 2).
 *
 * Follows Piece 54's xterm trace-control pattern (reusing `exactCprOnly` and `applyWholeSetPromptRule`):
 * Ghostty's own `vt.Parser` + `osc.Parser` compiled from the exact `pkgs.ghostty.src` with
 * `unknown_max_bytes = 1024` reports `.unknown` (with verbatim content and `truncated = false`) for
 * any OSC number the parser does not implement. The app itself runs with `unknown_max_bytes = 0` and
 * drops unknown OSCs silently, so the offline parser program provides the parser-side control record
 * while the delivered Ghostty run proves the command was sent, CPR answered cleanly, and no effect or
 * extra answer occurred.
 */

/** Exact record wording required for Ghostty parser-control negatives (#34529 Piece 55 step 2). */
export const GHOSTTY_PARSER_RECORD_NOTE =
  "Ghostty's own parser calls this a number it does not implement. We asked the parser from the same source directly, because the app drops such commands without a word."

/** Required `Parser.unknown_max_bytes` value configured in `native/ghostty-osc-parser`. */
export const GHOSTTY_PARSER_UNKNOWN_MAX_BYTES = 1024

/** Known OSC 2 control payload expected to parse as known on both endings. */
export const GHOSTTY_PARSER_KNOWN_OSC2 = "2;terminfo-osc2-control"

/** Known OSC 8 control payload expected to parse as known on both endings. */
export const GHOSTTY_PARSER_KNOWN_OSC8 = "8;;https://example.com"

/** Made-up OSC 7999 control payload expected to parse as `.unknown` (untruncated) on both endings. */
export const GHOSTTY_PARSER_UNKNOWN_7999 = "7999;terminfo-control"

/** Exact command payloads (without ESC ] or terminator) for each of the 12 Ghostty 1.4.0 Linux rows. */
export const GHOSTTY_PARSER_ROW_COMMANDS: Readonly<Record<string, readonly string[]>> = {
  "extensions.osc176-app-id": ["176;terminfo-test"],
  "extensions.osc440-audio": ["440;bell.wav"],
  "extensions.osc555-flash": ["555"],
  "extensions.osc666-termprop": ["666;test-prop=value"],
  "extensions.osc710-font-normal": ["710;monospace"],
  "extensions.osc633-a": ["633;A"],
  "extensions.osc633-b": ["633;B"],
  "extensions.osc633-c": ["633;C"],
  "extensions.osc633-d": ["633;D;0"],
  "extensions.osc633-e": ["633;E;ls -la;nonce123"],
  "extensions.osc633-p": ["633;P;Cwd=/tmp"],
  "extensions.osc-633-vscode": ["633;A", "633;C", "633;D;0"],
}

export interface GhosttyOscEndingResult {
  readonly tag: string
  readonly truncated: boolean
  readonly content?: string
}

export interface GhosttyOscCommandResult {
  readonly payload: string
  readonly st?: GhosttyOscEndingResult
  readonly bel?: GhosttyOscEndingResult
}

export interface GhosttyOscParserControlRecord {
  readonly terminalId: "ghostty"
  readonly version: string
  readonly sourceArchiveSha256: string
  readonly unknownMaxBytes: number
  readonly controls: {
    readonly osc2: GhosttyOscCommandResult
    readonly osc8: GhosttyOscCommandResult
    readonly madeUp7999: GhosttyOscCommandResult
  }
  readonly commands: Readonly<Record<string, GhosttyOscCommandResult>>
}

export interface GhosttyDeliveredBuild {
  readonly version: string
  readonly sourceArchiveSha256: string
}

const SHA256_HEX = /^[0-9a-f]{64}$/

function isKnownEnding(result: GhosttyOscEndingResult | undefined): boolean {
  return (
    result !== undefined &&
    result.tag.length > 0 &&
    result.tag !== "unknown" &&
    result.tag !== "invalid" &&
    result.tag !== "null" &&
    result.truncated === false
  )
}

function isUnknownUntruncatedEnding(result: GhosttyOscEndingResult | undefined, expectedPayload: string): boolean {
  return (
    result !== undefined &&
    result.tag === "unknown" &&
    result.truncated === false &&
    result.content === expectedPayload
  )
}

/**
 * Validate condition 2(a): parser program's source archive SHA-256 and Ghostty version equal the delivered build's,
 * and `unknownMaxBytes` is positive (1024). Returns `undefined` when valid, or an open reason.
 */
export function validateGhosttyParserControlBuild(
  control: GhosttyOscParserControlRecord,
  delivered: GhosttyDeliveredBuild,
): string | undefined {
  if (control.terminalId !== "ghostty") {
    return `Ghostty parser control names terminal ${JSON.stringify(control.terminalId)} instead of "ghostty"`
  }
  if (!control.version || !delivered.version || control.version !== delivered.version) {
    return `Ghostty parser control version ${JSON.stringify(control.version)} differs from delivered build ${JSON.stringify(delivered.version)}`
  }
  if (!SHA256_HEX.test(control.sourceArchiveSha256) || !SHA256_HEX.test(delivered.sourceArchiveSha256)) {
    return "Ghostty parser control or delivered build lacks a valid source archive SHA-256"
  }
  if (control.sourceArchiveSha256 !== delivered.sourceArchiveSha256) {
    return `Ghostty parser control source archive SHA-256 ${control.sourceArchiveSha256} differs from delivered build ${delivered.sourceArchiveSha256}`
  }
  if (!Number.isSafeInteger(control.unknownMaxBytes) || control.unknownMaxBytes <= 0) {
    return `Ghostty parser control unknownMaxBytes (${String(control.unknownMaxBytes)}) is not a positive integer`
  }
  return undefined
}

/**
 * Validate condition 2(b): in the parser control record, OSC 2 and OSC 8 are known (both endings), made-up 7999 is
 * `.unknown` and untruncated (both endings), and every command of this row is `.unknown`, untruncated, with exact
 * content on both ST and BEL endings.
 */
export function checkGhosttyParserControlVerdict(
  control: GhosttyOscParserControlRecord,
  commands: readonly string[],
): string | undefined {
  const { osc2, osc8, madeUp7999 } = control.controls
  if (osc2.payload !== GHOSTTY_PARSER_KNOWN_OSC2 || !isKnownEnding(osc2.st) || !isKnownEnding(osc2.bel)) {
    return `Ghostty parser control OSC 2 (${osc2.payload}) was not recognized on both endings (st=${osc2.st?.tag ?? "missing"}, bel=${osc2.bel?.tag ?? "missing"})`
  }
  if (osc8.payload !== GHOSTTY_PARSER_KNOWN_OSC8 || !isKnownEnding(osc8.st) || !isKnownEnding(osc8.bel)) {
    return `Ghostty parser control OSC 8 (${osc8.payload}) was not recognized on both endings (st=${osc8.st?.tag ?? "missing"}, bel=${osc8.bel?.tag ?? "missing"})`
  }
  if (
    madeUp7999.payload !== GHOSTTY_PARSER_UNKNOWN_7999 ||
    !isUnknownUntruncatedEnding(madeUp7999.st, GHOSTTY_PARSER_UNKNOWN_7999) ||
    !isUnknownUntruncatedEnding(madeUp7999.bel, GHOSTTY_PARSER_UNKNOWN_7999)
  ) {
    return `Ghostty parser control made-up OSC 7999 (${madeUp7999.payload}) was not unknown+untruncated on both endings (st=${madeUp7999.st?.tag ?? "missing"}/${String(madeUp7999.st?.truncated)}, bel=${madeUp7999.bel?.tag ?? "missing"}/${String(madeUp7999.bel?.truncated)})`
  }
  if (commands.length === 0) return "no command text declared for this row"
  for (const payload of commands) {
    const verdict = control.commands[payload]
    if (!verdict) return `Ghostty parser control lacks record for ${JSON.stringify(payload)}`
    if (!verdict.st || !verdict.bel) {
      return `Ghostty parser control is missing an ending for ${JSON.stringify(payload)} (st=${verdict.st?.tag ?? "missing"}, bel=${verdict.bel?.tag ?? "missing"})`
    }
    if (verdict.st.truncated || verdict.bel.truncated) {
      return `Ghostty parser control truncated ${JSON.stringify(payload)} (st=${String(verdict.st.truncated)}, bel=${String(verdict.bel.truncated)})`
    }
    if (!isUnknownUntruncatedEnding(verdict.st, payload) || !isUnknownUntruncatedEnding(verdict.bel, payload)) {
      return `Ghostty parser control did not mark ${JSON.stringify(payload)} unknown with exact content on both endings (st=${verdict.st.tag}, bel=${verdict.bel.tag})`
    }
  }
  return undefined
}
