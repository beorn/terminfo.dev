/**
 * Plain-English card presenter for terminfo.dev 2.7.4 result cards (#38269, mock v12).
 *
 * Implements the operator-approved v12 card layout (/hh/var/@cpo/term/operator-feedback/card-mock-v12.html)
 * and @cpo/term's product calls (e61c3c04):
 *   - Top row: feature title (+ optional vendor extension tag, Item 8) + verdict pill top right.
 *   - Who line: terminal version (or spelled-out "X library (no window)") · OS · date (no kernel version).
 *   - Steps (single surface, no inner background): numbered rows with left-aligned bytes in col 2 and
 *     plain words in col 3. Long byte payloads are cut with "…" (full bytes live in Details).
 *   - Blue ← readout row: "Reply:", "Library says:", "TERM_FEATURES:", "Window title:", "Notification:",
 *     "Working folder:", "Clipboard:", or "Terminal sent:" — with a small ✓ / ✕ / ≠ mark beside the words.
 *   - Screen results: steps, then top-aligned pictures ("Expected" + "<Terminal>'s screen <mark>", or
 *     "<Terminal>'s screen <mark>" alone when no Expected picture exists, with expected described in the
 *     closing sentence). Text-cell captures show the captured cells as text in the picture box.
 *   - Derived unsupported: no evidence block; one sentence linking to the unsupported parent feature.
 *   - Closing row: plain sentence only (no pill), carrying any caveat.
 */
import type { AppCellStatus } from "../../data/app-cells.ts"
import {
  ENVIRONMENT_READS,
  describeOsc7501DetectionReply,
  formatControlBytes,
  type TraceAssertion,
  type TraceCaptures,
  type TraceEvent,
  type TraceQuery,
} from "../../data/evidence-reader.ts"
import { categoryOf } from "../../data/result-categories.ts"

/** The variable a process_environment card reads, and whether its value is a secret no card may parse or show. */
function environmentRead(featureId: string): { variable: string; secret: boolean } {
  const declared = ENVIRONMENT_READS[featureId] ?? ENVIRONMENT_READS["device.term-features"]!
  return { variable: declared.variable, secret: "secret" in declared }
}

export interface CardStepRow {
  readonly num: number
  readonly code: string
  /** Full un-shortened bytes for the hover title when `code` is shortened with "…" (v16). */
  readonly fullCode?: string
  /** Muted italic placeholder in the bytes column when a step sends no bytes (v16). */
  readonly codeMuted?: "no bytes" | "not recorded"
  /** True for short setup/seed rows styled grey (Style 5, #38269). */
  readonly setup?: boolean
  /** True for a row that sends the command under test; the full-list view marks these. */
  readonly underTest?: boolean
  readonly words: string
}

export interface CardReadoutRow {
  readonly label: string
  readonly text: string
  readonly code: string
  /** Full un-shortened bytes for the hover title when `code` is shortened with "…" (v16). */
  readonly fullCode?: string
  /** Muted italic placeholder when a readout has no reply bytes ("nothing" or "read directly", v16). */
  readonly codeMuted?: "nothing" | "read directly"
  /**
   * Verdict mark in column 4 (v16). Set ONLY when this single readout row is the decisive verdict proof
   * (or carries its own context's grade on Differs). Omitted when multiple replies exist and we cannot
   * prove which one decided the verdict (never guess).
   */
  readonly mark?: "ok" | "no"
}

/** Style 5 EXPECTED row inside the result panel (#38269). Bytes only for reply families; never fake bytes. */
export interface CardExpectedRow {
  readonly code?: string
  readonly fullCode?: string
  readonly words: string
}

/** Style 5 RECEIVED row inside the result panel (#38269). Bytes only for reply families; verbatim log line for report kinds. */
export interface CardReceivedRow {
  readonly code?: string
  readonly fullCode?: string
  /** Set ONLY for reply families when the terminal sent nothing back. */
  readonly codeMuted?: "nothing"
  readonly words: string
  /** True when `words` is a verbatim parser/app log line (rendered monospace blue). */
  readonly isLog?: boolean
  /** True when `words` is the test's own sentence for its verdict, so a Supported card can give it as the reason. */
  readonly ownSentence?: boolean
  /** True when the reply answered only our own control questions (DA1 or cursor position): the test's went unanswered. */
  readonly silent?: boolean
  /** The mode value the run stored in a DECRPM-shaped reply (0–4), when the question asked about a mode. */
  readonly modeValue?: string
  /** True when the run stored an answer the card may not print (bytes that are not text the test sent). */
  readonly withheld?: boolean
  /** True when the run stored that nothing arrived (a notification test that saw no notification). */
  readonly nothingArrived?: boolean
  /** True when the run stored that the command changed nothing. */
  readonly unchanged?: boolean
  /** The cursor the run read back, in 1-based row and column, when that read is the card's result. */
  readonly cursor?: { readonly row: number; readonly column: number }
}

/** Style 5 bottom result line: centered, 3–6 words, green ✓ on pass or red ✕ on fail (#38269). */
export interface CardVerdict {
  readonly tone: "ok" | "no"
  readonly text: string
}

export interface CardModel {
  /** True for measured Supported/Unsupported cards (rendered with the Style 5 panel); false for Untestable/Derived/Differs/No result. */
  readonly measured: boolean
  /** The sentence the card prints at the top: the test's own words where it has them, otherwise the verdict. */
  readonly topLine?: string
  /** The run's own report that the command was unknown: a library's unhandled state, a mux's no-pass, or its log. */
  readonly unknownCommand?: "library" | "multiplexer" | "terminal-unknown" | "terminal-ignored"
  /** True for reply-family cards (query_reply & input_bytes) where Received must use bytes | words columns. */
  readonly replyFamily?: boolean
  readonly steps: readonly CardStepRow[]
  readonly expected?: CardExpectedRow
  readonly received?: CardReceivedRow
  readonly verdict?: CardVerdict
  readonly readouts: readonly CardReadoutRow[]
  /** Convenience alias for the first readout row when present. */
  readonly readout?: CardReadoutRow
  /** One-line explanation for non-measured kinds (Untestable, Derived, Differs, No result yet). */
  readonly closing: string
  readonly contextNote?: string
  /** A note that belongs under the step list, when rows the probe sent are not listed. */
  readonly stepsNote?: string
  readonly truncated: boolean
  /**
   * Shown in the Expected picture slot instead of the captured expected frame when that frame is the command under
   * test painted a second time (a colour repaint proves a stable paint, not the requested colour, #38777).
   */
  readonly expectedPicture?: ExpectedVisual
}

export interface ExpectedVisual {
  readonly text: string
  readonly style: Record<string, string>
  readonly caption?: string
}

export interface ExchangeInput {
  readonly writes?: readonly string[]
  readonly queries?: readonly TraceQuery[]
  readonly events?: readonly TraceEvent[]
  /** The trace cell's assertions: what the probe graded, used for the value Expected names (#38777). */
  readonly assertions?: readonly TraceAssertion[]
  /** The reply the status was decided from, when the stored assertion names it. */
  readonly decidingReply?: string
  /** True when the run stored that the command left the screen or the app state as it was. */
  readonly unchanged?: boolean
  /** True when the run stored an answer the card may not print: bytes that are not text the test sent. */
  readonly withheldReply?: boolean
}

const MAX_CODE_CHARS = 40
const DEC_MODE_QUERY = /^\x1b\[(\??)(\d+)\$p$/
const DEC_MODE_REPORT = /^\x1b\[(\??)(\d+);(\d+)\$y$/

/** Truncate long inline escape payloads with "…" so every ESC stays aligned in the byte column. */
export function truncateCode(code: string, max = MAX_CODE_CHARS): { text: string; truncated: boolean } {
  if (code.length <= max) return { text: code, truncated: false }
  const tailMatch = /\s+(BEL|ESC \\|ESC \[ 201 ?~)$/.exec(code)
  if (tailMatch) {
    const suffix = `… ${tailMatch[1]}`
    const headLen = Math.max(8, max - suffix.length)
    return { text: `${code.slice(0, headLen).trimEnd()}${suffix}`, truncated: true }
  }
  return { text: `${code.slice(0, max - 1).trimEnd()}…`, truncated: true }
}

const DEC_PRIVATE_MODES: Readonly<Record<string, string>> = {
  "1": "application cursor keys",
  "3": "132-column mode",
  "4": "smooth scroll",
  "5": "reverse video",
  "6": "origin mode",
  "7": "auto-wrap",
  "12": "blinking cursor",
  "25": "visible cursor",
  "45": "reverse wrap",
  "47": "legacy alternate screen",
  "66": "application keypad",
  "69": "left/right margins",
  "1000": "mouse click tracking",
  "1002": "button-event mouse",
  "1003": "all-motion mouse",
  "1004": "focus tracking",
  "1005": "UTF-8 mouse mode",
  "1006": "SGR mouse mode",
  "1007": "alternate scroll wheel",
  "1015": "urxvt mouse mode",
  "1016": "pixel mouse mode",
  "1047": "alternate screen",
  "1048": "save/restore cursor",
  "1049": "alternate screen with saved cursor",
  "2004": "bracketed paste",
  "2026": "synchronized output",
  "2027": "grapheme cluster mode",
  "2031": "color scheme reporting",
}

const SGR_NAMES: Readonly<Record<string, string>> = {
  "0": "Reset text style",
  "1": "Turn on bold",
  "2": "Turn on faint (dim)",
  "3": "Turn on italic",
  "4": "Turn on underline",
  "4:0": "Turn off underline",
  "4:1": "Turn on single underline",
  "4:2": "Turn on double underline",
  "4:3": "Turn on curly underline",
  "4:4": "Turn on dotted underline",
  "4:5": "Turn on dashed underline",
  "5": "Turn on blink",
  "7": "Turn on reverse video",
  "8": "Turn on hidden text",
  "9": "Turn on strikethrough",
  "21": "Turn on double underline",
  "22": "Turn off bold and faint",
  "23": "Turn off italic",
  "24": "Turn off underline",
  "25": "Turn off blink",
  "27": "Turn off reverse video",
  "28": "Turn off hidden text",
  "29": "Turn off strikethrough",
  "39": "Reset text color",
  "49": "Reset background color",
  "53": "Turn on overline",
  "55": "Turn off overline",
  "59": "Reset underline color",
}

const BASIC_COLOR_NAMES = ["black", "red", "green", "yellow", "blue", "magenta", "cyan", "white"] as const

/** One reported SGR parameter as a reader's word (`5` → "blink", `24` → "underline off", `31` → "red text"). */
function sgrParameterName(token: string): string {
  const named = SGR_NAMES[token]
  if (named) {
    if (named.startsWith("Turn on ")) return named.slice("Turn on ".length)
    if (named.startsWith("Turn off ")) return `${named.slice("Turn off ".length)} off`
    if (named.startsWith("Reset ")) return `default ${named.slice("Reset ".length)}`
    return named.toLowerCase()
  }
  const n = Number(token)
  if (Number.isInteger(n)) {
    if (n >= 30 && n <= 37) return `${BASIC_COLOR_NAMES[n - 30]} text`
    if (n >= 40 && n <= 47) return `${BASIC_COLOR_NAMES[n - 40]} background`
    if (n >= 90 && n <= 97) return `bright ${BASIC_COLOR_NAMES[n - 90]} text`
    if (n >= 100 && n <= 107) return `bright ${BASIC_COLOR_NAMES[n - 100]} background`
  }
  return `SGR ${token}`
}

/**
 * Name the SGR parameters a DECRQSS `$ r … m` reply reports, so a reply reads as styles rather than raw numbers
 * (#38757): `0;5` → "blink (after a reset)", `1;4:3` → "bold, curly underline", `` / `0` → "plain".
 */
export function describeSgrParameters(params: string): string {
  const tokens = params.split(";")
  let names: string[] = []
  let reset = false
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i] ?? ""
    if (token === "" || token === "0") {
      // A reset clears everything reported before it; what follows it is what is on.
      names = []
      reset = true
      continue
    }
    const selector = token.split(":")[0]
    if (selector === "38" || selector === "48" || selector === "58") {
      let parts = token.split(":")
      if (parts.length === 1) {
        const mode = tokens[i + 1]
        const operands = mode === "2" ? 3 : mode === "5" ? 1 : 0
        parts = [token, ...tokens.slice(i + 1, i + 2 + operands)]
        i += mode === undefined ? 0 : 1 + operands
      }
      const target = selector === "38" ? "text color" : selector === "48" ? "background color" : "underline color"
      const values = parts.slice(2)
      if (parts[1] === "5" && values.length === 1) names.push(`${target} ${values[0]}`)
      else if (parts[1] === "2" && values.length >= 3) names.push(`${target} rgb(${values.slice(-3).join(", ")})`)
      else names.push(`${target} (SGR ${parts.join(":")})`)
      continue
    }
    names.push(sgrParameterName(token))
  }
  if (names.length === 0) return "plain"
  return `${names.join(", ")}${reset ? " (after a reset)" : ""}`
}

const VENDOR_BY_FEATURE: Readonly<Record<string, string>> = {
  "extensions.osc776-cell-size": "rxvt-unicode extension",
  "extensions.osc701-locale": "rxvt-unicode extension",
  "extensions.osc702-version": "rxvt-unicode extension",
  "extensions.osc710-font-normal": "rxvt-unicode extension",
  "extensions.osc720-scroll-up": "rxvt-unicode extension",
  "extensions.osc777-notify": "rxvt-unicode extension",
  "extensions.osc7770-font-size": "Mintty extension",
  "extensions.osc7777-font-window-size": "Mintty extension",
  "extensions.osc440-audio": "Mintty extension",
  "extensions.osc555-flash": "Foot extension",
  "extensions.osc176-app-id": "Foot extension",
  "extensions.osc666-termprop": "VTE extension",
  "extensions.osc3008-context": "systemd extension",
  "extensions.osc9-progress": "ConEmu extension",
  "extensions.iterm2-images": "iTerm2 extension",
  "extensions.osc1337-cellsize": "iTerm2 extension",
  "extensions.osc1337-capabilities": "iTerm2 extension",
  "device.term-features": "iTerm2 extension",
  "device.env-lc-terminal": "iTerm2 extension",
  "extensions.osc-633-vscode": "VS Code extension",
  "extensions.osc633-a": "VS Code extension",
  "extensions.osc633-b": "VS Code extension",
  "extensions.osc633-c": "VS Code extension",
  "extensions.osc633-d": "VS Code extension",
  "extensions.osc633-e": "VS Code extension",
  "extensions.osc633-p": "VS Code extension",
  "extensions.osc99-kitty-notify": "Kitty extension",
  "extensions.osc66-text-sizing": "Kitty extension",
  "extensions.osc21-kitty-color": "Kitty extension",
  "extensions.osc5522-clipboard": "Kitty extension",
  "extensions.osc30001-color-stack-push": "Kitty extension",
  "extensions.osc30101-color-stack-pop": "Kitty extension",
  "input.urxvt-mouse": "rxvt-unicode extension",
}

export function vendorExtensionOrigin(
  featureId: string,
  tags?: readonly string[],
  testedTerminal?: string,
): string | undefined {
  let origin: string | undefined = VENDOR_BY_FEATURE[featureId]
  if (!origin) {
    if (featureId.startsWith("extensions.kitty-") || featureId.startsWith("input.kitty-")) origin = "Kitty extension"
    else if (tags?.includes("vscode-extensions")) origin = "VS Code extension"
    else if (tags?.includes("iterm2")) origin = "iTerm2 extension"
    else if (tags?.includes("conemu")) origin = "ConEmu extension"
    else if (tags?.includes("kitty-extensions") && !tags.includes("ecma-48")) origin = "Kitty extension"
  }
  if (!origin) return undefined
  const target = testedTerminal?.trim()
  if (target) {
    const vendor = origin.replace(/\s+extension$/iu, "").trim()
    if (vendor && target.toLowerCase() !== vendor.toLowerCase()) {
      return `${vendor}'s command, tested in ${target}`
    }
  }
  return origin
}

export function shortTerminalName(subjectName: string, subjectKind?: string): string {
  let clean = subjectName
    .replace(/\s*\((?:Linux|macOS|Windows|lib|library)\)\s*$/iu, "")
    .replace(/\s+library(?:\s*\(no window\))?$/iu, "")
    .trim()
  if (subjectKind === "lib" && /\blib\b/i.test(subjectName) && !clean) clean = subjectName
  return clean || subjectName
}

/**
 * The card's who line in parts (#38757): the short name, the platform (the card draws its icon, as the home list
 * does, with these words as the hover), the version, then what follows the name: the library note and the date.
 */
export function whoLineParts(input: {
  readonly subjectName: string
  readonly version?: string
  readonly subjectKind?: string
  readonly os?: string
  readonly osName?: string
  readonly measuredDate?: string
}): {
  readonly name: string
  readonly os?: string
  readonly osName?: string
  readonly version?: string
  readonly details: readonly string[]
} {
  const isLib = input.subjectKind === "lib" || /\(lib\)\s*$/iu.test(input.subjectName)
  const datePart = input.measuredDate
    ? /^tested\s+/iu.test(input.measuredDate)
      ? input.measuredDate
      : `tested ${input.measuredDate}`
    : undefined
  return {
    name: shortTerminalName(input.subjectName, input.subjectKind),
    os: input.os,
    osName: input.osName,
    version: input.version,
    details: [isLib ? "library (no window)" : undefined, datePart].filter((part): part is string => Boolean(part)),
  }
}

function isCollectorScaffoldingWrite(raw: string): boolean {
  if (
    /^(?:\x1b7)?\x1b\[\d+;\d+H\x1b\[0m(?:\x1b\[45m)?\s+\x1b\[\d+;\d+H(?:\x1b\[45m)?\s+\x1b\[0m(?:\x1b8|\x1b\[\d+;\d+H)$/u.test(
      raw,
    )
  ) {
    return true
  }
  if (/^\x1b\[1;1H(?:\d+-[0-9a-f]{16,}|\s+)$/u.test(raw)) return true
  if (raw === "\x1b[?25l" || raw === "\x1b[?25h" || raw === "\x1b[2J\x1b[H") return true
  return false
}

export function splitRawCommands(raw: string, replies = false): Array<{ raw: string; isText: boolean }> {
  const normalized = raw.replace(/\\x1b/gi, "\x1b")
  const out: Array<{ raw: string; isText: boolean }> = []
  let i = 0
  while (i < normalized.length) {
    const ch = normalized.charCodeAt(i)
    if (ch === 0x1b) {
      const next = normalized[i + 1]
      if (next === "[") {
        // An X10 mouse report is CSI M followed by three bytes, not a CSI command with M as its final byte.
        const x10 = normalized.slice(i + 3, i + 6)
        if (replies && normalized[i + 2] === "M" && x10.length === 3 && /^[\x20-\x7e]{3}$/.test(x10)) {
          out.push({ raw: normalized.slice(i, i + 6), isText: false })
          i += 6
          continue
        }
        const m = /^\x1b\[[?>=<]?[0-9:;]*[ -/]*[@-~]/.exec(normalized.slice(i))
        if (m) {
          out.push({ raw: m[0], isText: false })
          i += m[0].length
          continue
        }
      } else if (next === "]") {
        const belIdx = normalized.indexOf("\x07", i + 2)
        const stIdx = normalized.indexOf("\x1b\\", i + 2)
        const endIdx = belIdx !== -1 && (stIdx === -1 || belIdx < stIdx) ? belIdx + 1 : stIdx !== -1 ? stIdx + 2 : -1
        if (endIdx !== -1) {
          out.push({ raw: normalized.slice(i, endIdx), isText: false })
          i = endIdx
          continue
        }
      } else if (next === "P" || next === "_" || next === "^") {
        const stIdx = normalized.indexOf("\x1b\\", i + 2)
        if (stIdx !== -1) {
          out.push({ raw: normalized.slice(i, stIdx + 2), isText: false })
          i = stIdx + 2
          continue
        }
      } else if (next && /[78cDEHM=>NO\\]/.test(next)) {
        out.push({ raw: normalized.slice(i, i + 2), isText: false })
        i += 2
        continue
      } else if (next && /[()*/+-]/.test(next) && normalized[i + 2]) {
        out.push({ raw: normalized.slice(i, i + 3), isText: false })
        i += 3
        continue
      }
      out.push({ raw: "\x1b", isText: false })
      i += 1
      continue
    }
    if (ch < 0x20 || ch === 0x7f) {
      let end = i + 1
      while (end < normalized.length && normalized.charCodeAt(end) === ch) end++
      out.push({ raw: normalized.slice(i, end), isText: false })
      i = end
      continue
    }
    let end = i + 1
    while (end < normalized.length && normalized.charCodeAt(end) >= 0x20 && normalized.charCodeAt(end) !== 0x7f) {
      end++
    }
    const text = normalized.slice(i, end)
    if (text.trim().length > 0) out.push({ raw: text, isText: true })
    i = end
  }
  return out
}

const ESCAPED_LITERAL = /[.*+?^${}()|[\]\\]/g
function literal(text: string): string {
  return text.replace(ESCAPED_LITERAL, "\\$&")
}

/** `30–37` → `(?:30|31|…|37)`; anything else → undefined. */
function rangeAlternation(token: string): string | undefined {
  const m = /^(\d+)[–-](\d+)$/.exec(token)
  if (!m) return undefined
  const lo = Number(m[1])
  const hi = Number(m[2])
  if (!(hi >= lo) || hi - lo > 64) return undefined
  return `(?:${Array.from({ length: hi - lo + 1 }, (_, i) => String(lo + i)).join("|")})`
}

/** One CSI parameter token: digits and punctuation are literal, a word (`N`, `Ps`, `row`, `R`) is a number slot. */
function csiParamPattern(token: string): string {
  if (token === "SP") return " "
  const range = rangeAlternation(token)
  if (range) return range
  return token
    .split(/([A-Za-z][A-Za-z-]*)/)
    .map((part) => (/^[A-Za-z]/.test(part) ? "[0-9]*" : literal(part)))
    .join("")
}

function declaredAlternativePattern(alt: string): string | undefined {
  const tokens = alt.trim().split(/\s+/).filter(Boolean)
  let kind: "csi" | "osc" | "dcs" | undefined
  let rest: string[]
  if (tokens[0] === "CSI") {
    kind = "csi"
    rest = tokens.slice(1)
  } else if (tokens[0] === "OSC") {
    kind = "osc"
    rest = tokens.slice(1)
  } else if (tokens[0] === "DCS") {
    kind = "dcs"
    rest = tokens.slice(1)
  } else if (tokens[0] === "ESC") {
    const next = tokens[1]
    if (next === "[") kind = "csi"
    else if (next === "]") kind = "osc"
    else if (next === "P" && tokens.length > 2) kind = "dcs"
    if (!kind) {
      const tail = tokens.slice(1).join("")
      return tail && tail.length <= 2 ? `\\x1b${literal(tail)}` : undefined
    }
    rest = tokens.slice(2)
  } else {
    return undefined
  }
  const terminator = (t: string | undefined, prev: string | undefined) =>
    t === "BEL" || t === "ST" || (t === "\\" && prev === "ESC") || t === "ESC\\"
  // Drop a trailing BEL / ST / `ESC \` terminator: OSC and DCS end with either form.
  while (rest.length > 0 && terminator(rest[rest.length - 1], rest[rest.length - 2])) {
    if (rest[rest.length - 1] === "\\") rest = rest.slice(0, -2)
    else rest = rest.slice(0, -1)
  }
  if (kind === "csi") {
    const final = rest[rest.length - 1]
    if (!final) return undefined
    const finalPattern = final === "h/l" ? "[hl]" : final.length === 1 ? literal(final) : undefined
    if (!finalPattern) return undefined
    const params = rest.slice(0, -1).map(csiParamPattern).join("")
    // A literal `0` parameter is also the default, which a probe may send as nothing (`ESC [ K` for EL 0).
    const paramPattern = params === "0" ? "0?" : params
    return `\\x1b\\[${paramPattern}${finalPattern}`
  }
  if (kind === "osc") {
    const code = rest[0]
    if (!code || !/^\d+$/.test(code)) return undefined
    // A first argument that is a literal selector (`133 ; A`, `702 ; ?`) is part of the command; a lowercase word
    // (`title`, `spec`, `c`) is a value slot.
    const arg = rest[1] === ";" ? rest[2] : undefined
    const fixedArg = arg && /^(?:[A-Z]|\d+|\?)$/.test(arg) ? `;${literal(arg)}` : ""
    return `\\x1b\\]${code}${fixedArg}(?:;[^\\x07\\x1b]*)?(?:\\x07|\\x1b\\\\)`
  }
  // DCS: the fixed prefix up to the first value word.
  let prefix = ""
  for (const t of rest) {
    if (/^[A-Za-z][A-Za-z-]+$/.test(t)) break
    prefix += t
  }
  return prefix ? `\\x1bP${literal(prefix)}[\\s\\S]*\\x1b\\\\` : undefined
}

/**
 * The command a feature declares (features.json `sequence`, e.g. `ESC [ N B`, `CSI Ps SP A`, `ESC ] 133 ; A BEL`,
 * `ESC 7 / ESC 8`) as a matcher for one sent command, so a card can name the command under test among the probe's
 * setup and readback writes (#38777). Undefined when the declaration is not an escape sequence.
 */
export function declaredCommandPattern(declared: string | undefined): RegExp | undefined {
  if (!declared) return undefined
  const head = declared.split("→")[0] ?? ""
  const alternatives = head
    .split(/\s+\/\s+/)
    .map(declaredAlternativePattern)
    .filter((p): p is string => Boolean(p))
  if (alternatives.length === 0) return undefined
  return new RegExp(`^(?:${alternatives.join("|")})$`)
}

function isDa1Fence(raw: string): boolean {
  return /^\x1b\[0?c$/.test(raw)
}

function isDa1Reply(raw: string): boolean {
  return /^\x1b\[\?[0-9;]+c$/.test(raw)
}

/** A cursor-position report: our own control question, never an answer to the test. */
function isCursorPositionReply(raw: string): boolean {
  return /^\x1b\[\d+;\d+R$/.test(raw)
}

/** A stored cursor record as 1-based row and column; a harness record carries x / y and counts from 0. */
function cursorRecordOf(rec: Record<string, unknown>): { row: number; column: number } | undefined {
  const at = (value: { row: number; col: number; x?: unknown; y?: unknown }) => {
    const zeroBased = typeof value.x === "number" || typeof value.y === "number" || value.row === 0 || value.col === 0
    return zeroBased ? { row: value.row + 1, column: value.col + 1 } : { row: value.row, column: value.col }
  }
  if (isCursorRecord(rec)) return at(rec)
  for (const key of ["final", "restored", "cursor", "after", "target"]) {
    const value = rec[key]
    if (isCursorRecord(value)) return at(value)
  }
  return undefined
}

/** The value a DECRPM-shaped reply stored (`CSI ? mode ; value $ y`), if the run kept one. */
function storedModeValue(raw: string): string | undefined {
  return /\x1b\[\?\d+;([0-4])\$y/.exec(raw)?.[1]
}

/** The last cursor-position reply among our own control bytes, in 1-based row and column. */
function cursorOfControlReply(raws: readonly string[]): { row: number; column: number } | undefined {
  let last: RegExpExecArray | undefined
  for (const raw of raws) {
    const all = /\x1b\[(\d+);(\d+)R/g
    let match: RegExpExecArray | null
    while ((match = all.exec(raw)) !== null) last = match
  }
  return last ? { row: Number(last[1]), column: Number(last[2]) } : undefined
}

function isResetOrClearCommand(raw: string): boolean {
  return (
    raw === "\x1b[0m" ||
    raw === "\x1b[m" ||
    raw === "\x1b[2J" ||
    raw === "\x1b[0J" ||
    raw === "\x1b[J" ||
    raw === "\x1b[H" ||
    raw === "\x1b[?25l" ||
    raw === "\x1b[?25h"
  )
}

function featureTestsReset(featureId?: string): boolean {
  if (!featureId) return false
  return (
    featureId.includes("reset") ||
    featureId.includes("clear") ||
    featureId.includes("erase") ||
    featureId.includes("default") ||
    featureId.includes("cursor.visibility") ||
    featureId.includes("cursor.show") ||
    featureId.includes("cursor.hide")
  )
}

function featureTestsCursorPosition(featureId?: string): boolean {
  if (!featureId) return false
  return (
    featureId.startsWith("cursor.") ||
    featureId.startsWith("scroll.") ||
    featureId.startsWith("scrollback.") ||
    featureId.startsWith("editing.") ||
    featureId.startsWith("erase.") ||
    featureId.startsWith("text.") ||
    featureId.startsWith("unicode.") ||
    featureId.startsWith("charsets.") ||
    featureId === "extensions.osc66-text-sizing" ||
    featureId.includes("margin") ||
    featureId.includes("wrap")
  )
}

function isSaveRestoreFeature(featureId?: string): boolean {
  return featureId === "cursor.save-restore" || featureId === "cursor.ansi-save" || featureId === "cursor.ansi-restore"
}

/**
 * Reply-typed features whose verdict rests on a picture comparison, not on the replies: the probe's own criterion
 * compares frames, and the replies only acknowledge the command. Named one by one so a row is added deliberately.
 */
const SCREEN_GRADED_REPLY_FEATURES: ReadonlySet<string> = new Set([
  "extensions.kitty-graphics.unicode-placeholders",
  "extensions.kitty-graphics.animation",
])

function isDa1Feature(featureId?: string): boolean {
  return featureId === "device.da1" || featureId === "device.primary-da" || featureId === "extensions.sixel-da1"
}

/** Decode one sent command into plain words (never empty; falls back to family name). */
export function explainSentCommand(
  raw: string,
  isText: boolean,
  hasCaptures = false,
): { words: string; fallback: boolean } {
  if (isText) return { words: "Draw text", fallback: false }
  if (raw === "\x1b7") return { words: "Save the cursor", fallback: false }
  if (raw === "\x1b8") return { words: "Restore", fallback: false }
  if (raw === "\x1bc") return { words: "Full terminal reset", fallback: false }
  if (raw === "\x1b=") return { words: "Turn on application keypad", fallback: false }
  if (raw === "\x1b>") return { words: "Back to normal keypad", fallback: false }
  if (raw === "\x1bH") return { words: "Set a tab stop here", fallback: false }
  if (raw === "\x1bD") return { words: "Move down (index)", fallback: false }
  if (raw === "\x1bM") return { words: "Move up (reverse index)", fallback: false }
  if (raw === "\x1bE") return { words: "Move to next line", fallback: false }
  if (raw === "\x1b(0") return { words: "Select line-drawing charset (G0)", fallback: false }
  if (raw === "\x1b(B") return { words: "Select ASCII charset (G0)", fallback: false }
  if (raw === "\x1b)0") return { words: "Select line-drawing charset (G1)", fallback: false }
  if (raw === "\x1b)B") return { words: "Select ASCII charset (G1)", fallback: false }
  if (raw === "\x0e") return { words: "Switch to G1 charset", fallback: false }
  if (raw === "\x0f") return { words: "Switch to G0 charset", fallback: false }
  if (/^\x08+$/.test(raw)) {
    return { words: raw.length === 1 ? "Backspace" : `${raw.length} backspaces`, fallback: false }
  }
  if (raw === "\n") return { words: "New line", fallback: false }
  if (raw === "\r") return { words: "Carriage return", fallback: false }
  if (raw === "\t") return { words: "Tab", fallback: false }

  const decrqm = DEC_MODE_QUERY.exec(raw)
  if (decrqm) return { words: `Ask: do you know mode ${decrqm[2]}?`, fallback: false }

  const decset = /^\x1b\[\?(\d+)([hl])$/.exec(raw)
  if (decset) {
    const mode = decset[1]!
    if (mode === "25") return { words: decset[2] === "h" ? "Show the cursor" : "Hide the cursor", fallback: false }
    const label = DEC_PRIVATE_MODES[mode]
    const verb = decset[2] === "h" ? "Turn on" : "Turn off"
    return { words: label ? `${verb} ${label}` : `${verb} mode ${mode}`, fallback: false }
  }

  const sm = /^\x1b\[(\d+)([hl])$/.exec(raw)
  if (sm) {
    const verb = sm[2] === "h" ? "Turn on" : "Turn off"
    return { words: sm[1] === "4" ? `${verb} insert mode` : `${verb} mode ${sm[1]}`, fallback: false }
  }

  if (isDa1Fence(raw)) return { words: "Ask terminal ID", fallback: false }
  if (/^\x1b\[>0?c$/.test(raw)) return { words: "Ask secondary terminal ID", fallback: false }
  if (/^\x1b\[>0?q$/.test(raw)) return { words: "Ask terminal name and version", fallback: false }
  if (raw === "\x1b[6n") return { words: "Ask where the cursor is", fallback: false }
  if (raw === "\x1b[5n") return { words: "Ask if terminal is ready", fallback: false }
  if (raw === "\x1b[?996n") return { words: "Ask light or dark theme", fallback: false }
  if (raw === "\x1b[s") return { words: "Save the cursor", fallback: false }
  if (raw === "\x1b[u") return { words: "Restore", fallback: false }
  if (raw === "\x1b[H" || raw === "\x1b[1;1H") return { words: "Move to 1;1", fallback: false }

  const cup = /^\x1b\[(\d+);(\d+)H$/.exec(raw)
  if (cup) return { words: `Move to ${cup[1]};${cup[2]}`, fallback: false }

  const move = /^\x1b\[(\d*)([ABCD])$/.exec(raw)
  if (move) {
    const n = move[1] || "1"
    const dir = { A: "up", B: "down", C: "right", D: "left" }[move[2]!]!
    return { words: `Move ${dir} ${n}`, fallback: false }
  }

  const cpl = /^\x1b\[(\d*)([EF])$/.exec(raw)
  if (cpl) return { words: `${cpl[2] === "E" ? "Next" : "Previous"} line ×${cpl[1] || "1"}`, fallback: false }
  const cha = /^\x1b\[(\d*)G$/.exec(raw)
  if (cha) return { words: `Move to column ${cha[1] || "1"}`, fallback: false }
  const vpa = /^\x1b\[(\d*)d$/.exec(raw)
  if (vpa) return { words: `Move to row ${vpa[1] || "1"}`, fallback: false }
  const tbc = /^\x1b\[(\d*)g$/.exec(raw)
  if (tbc) return { words: tbc[1] === "3" ? "Clear all tab stops" : "Clear tab stop here", fallback: false }
  const tabMove = /^\x1b\[(\d*)([IZ])$/.exec(raw)
  if (tabMove) return { words: `Tab ${tabMove[2] === "I" ? "forward" : "back"} ${tabMove[1] || "1"}`, fallback: false }
  const decstbm = /^\x1b\[(\d*);?(\d*)r$/.exec(raw)
  if (decstbm) {
    return {
      words: decstbm[1] && decstbm[2] ? `Set scroll region rows ${decstbm[1]}–${decstbm[2]}` : "Reset scroll region",
      fallback: false,
    }
  }
  const scroll = /^\x1b\[(\d*)([ST])$/.exec(raw)
  if (scroll) return { words: `Scroll ${scroll[2] === "S" ? "up" : "down"} ${scroll[1] || "1"}`, fallback: false }
  const edit = /^\x1b\[(\d*)([@PLMX])$/.exec(raw)
  if (edit) {
    const n = edit[1] || "1"
    const verb = { "@": "Insert chars", P: "Delete chars", L: "Insert lines", M: "Delete lines", X: "Erase chars" }[
      edit[2]!
    ]!
    return { words: `${verb} (${n})`, fallback: false }
  }
  const rep = /^\x1b\[(\d*)b$/.exec(raw)
  if (rep) return { words: `Repeat last char ×${rep[1] || "1"}`, fallback: false }

  if (raw === "\x1b[2J") return { words: "Clear screen", fallback: false }
  if (raw === "\x1b[0J" || raw === "\x1b[J") return { words: "Clear below cursor", fallback: false }
  if (raw === "\x1b[1J") return { words: "Clear above cursor", fallback: false }
  if (raw === "\x1b[3J") return { words: "Clear scrollback", fallback: false }
  if (/^\x1b\[[012]?K$/.test(raw)) return { words: "Clear line", fallback: false }

  if (/^\x1b\[\?2;1;0S$/.test(raw)) return { words: "Ask Sixel pixel geometry", fallback: false }
  if (/^\x1b\[#P$/.test(raw)) return { words: "Push palette onto stack", fallback: false }
  if (/^\x1b\[#Q$/.test(raw)) return { words: "Pop palette from stack", fallback: false }
  if (/^\x1b\[#R$/.test(raw)) return { words: "Ask palette stack status", fallback: false }
  if (/^\x1b\[#\{$/.test(raw)) return { words: "Push text attributes", fallback: false }
  if (/^\x1b\[#\}$/.test(raw)) return { words: "Pop text attributes", fallback: false }
  const hpa = /^\x1b\[(\d*)`$/.exec(raw)
  if (hpa) return { words: `Move to column ${hpa[1] || "1"}`, fallback: false }
  const decsscls = /^\x1b\[(\d*) p$/.exec(raw)
  if (decsscls) {
    // VT510 DECSSCLS: default or 0–3 is 9 lines per second, 4–8 is 18, 9 is jump scrolling.
    const ps = decsscls[1] || "0"
    const n = Number(ps)
    const speed = n === 9 ? "jump" : n >= 4 && n <= 8 ? "18 lines per second" : n <= 3 ? "9 lines per second" : ""
    return {
      words: speed ? `Set scroll speed: ${speed} (DECSSCLS ${ps})` : `Set scroll speed (DECSSCLS ${ps})`,
      fallback: false,
    }
  }
  const cursorShape = /^\x1b\[(\d*) q$/.exec(raw)
  if (cursorShape) return { words: `Set cursor shape (${cursorShape[1] || "default"})`, fallback: false }
  if (/^\x1b\[=0?c$/.test(raw)) return { words: "Ask tertiary terminal ID (DA3)", fallback: false }
  const decsca = /^\x1b\[(\d*)"q$/.exec(raw)
  if (decsca) {
    return { words: decsca[1] === "1" ? "Protect cells from selective erase" : "Unprotect cells", fallback: false }
  }
  const decsace = /^\x1b\[(\d*)\*x$/.exec(raw)
  if (decsace) return { words: "Set rectangular edit mode (DECSACE)", fallback: false }
  const rectOp = /^\x1b\[([0-9;]*)\$([rzvtx\{])$/.exec(raw)
  if (rectOp) {
    const params = (rectOp[1] ?? "").split(";")
    const op = rectOp[2] ?? ""
    // DECFRA leads with the fill character (CSI Pch ; Pt ; Pl ; Pb ; Pr $ x); the rectangle follows it.
    const fillCode = op === "x" ? Number(params.shift()) : undefined
    const fillChar = fillCode && fillCode >= 0x20 && fillCode < 0x7f ? ` with “${String.fromCharCode(fillCode)}”` : ""
    const [pt, pl, pb, pr, ...rest] = params
    const rectDesc = pt && pl && pb && pr ? `rows ${pt}–${pb}, cols ${pl}–${pr}` : "rectangle"
    if (op === "r" || op === "t") {
      const rectAttrNames: Record<string, string> = {
        "0": "plain",
        "1": "bold",
        "4": "underline",
        "5": "blink",
        "7": "inverse",
        "22": "not bold",
        "24": "not underlined",
        "25": "not blinking",
        "27": "not inverse",
      }
      const attrLabels = rest
        .filter((code) => code !== "")
        .map((code) => (rectAttrNames[code] ? `${rectAttrNames[code]} (${code})` : `SGR ${code}`))
      const attrText = attrLabels.length > 0 ? attrLabels.join(", ") : "attributes"
      if (op === "t") {
        const swapped = rest
          .filter((code) => code !== "")
          .map((code) => (code === "7" ? "reverse video" : (rectAttrNames[code] ?? `SGR ${code}`)))
        return {
          words: `Swap ${swapped.length > 0 ? swapped.join(", ") : "attributes"} in rows ${pt}–${pb}, columns ${pl}–${pr} (DECRARA)`,
          fallback: false,
        }
      }
      return { words: `Set ${attrText} in ${rectDesc} (DECCARA)`, fallback: false }
    }
    const names: Record<string, string> = {
      v: "Copy rectangular area (DECCRA)",
      x: `Fill ${rectDesc}${fillChar} (DECFRA)`,
      z: `Erase ${rectDesc} (DECERA)`,
      "{": `Selectively erase ${rectDesc} (DECSERA)`,
    }
    return { words: names[op] ?? "Edit rectangular region", fallback: false }
  }
  const rectCksum = /^\x1b\[[0-9;]*\*y$/.exec(raw)
  if (rectCksum) return { words: "Ask rectangle checksum (DECRQCRA)", fallback: false }
  const decic = /^\x1b\[(\d*)'([}~])$/.exec(raw)
  if (decic) {
    return {
      words: decic[2] === "}" ? `Insert columns (${decic[1] || "1"})` : `Delete columns (${decic[1] || "1"})`,
      fallback: false,
    }
  }
  const slsr = /^\x1b\[(\d*) ([ @A])$/.exec(raw)
  if (slsr && (slsr[2] === "@" || slsr[2] === "A")) {
    return {
      words: slsr[2] === "@" ? `Shift left (${slsr[1] || "1"})` : `Shift right (${slsr[1] || "1"})`,
      fallback: false,
    }
  }

  const sgr = /^\x1b\[([0-9;:]*)m$/.exec(raw)
  if (sgr) {
    const p = sgr[1] || "0"
    const base = SGR_NAMES[p]
      ? SGR_NAMES[p]!
      : /^38[;:]2/.test(p)
        ? "Set 24-bit text color"
        : /^48[;:]2/.test(p)
          ? "Set 24-bit background"
          : /^58[;:]2/.test(p)
            ? "Set 24-bit underline color"
            : /^38[;:]5/.test(p)
              ? "Set 256-color text"
              : /^48[;:]5/.test(p)
                ? "Set 256-color background"
                : /^58[;:]5/.test(p)
                  ? "Set underline color"
                  : /^(?:3[0-7]|9[0-7])$/.test(p)
                    ? "Set text color"
                    : /^(?:4[0-7]|10[0-7])$/.test(p)
                      ? "Set background color"
                      : `Set style (SGR ${p})`
    return { words: hasCaptures && p !== "0" ? `${base} and draw text` : base, fallback: false }
  }

  const winops = /^\x1b\[(\d+(?:;\d+)*)t$/.exec(raw)
  if (winops) {
    const code = winops[1]!.split(";")[0]
    if (code === "14") return { words: "Ask window size in pixels", fallback: false }
    if (code === "16") return { words: "Ask cell size in pixels", fallback: false }
    if (code === "18") return { words: "Ask grid size", fallback: false }
    if (code === "22") return { words: "Save window title", fallback: false }
    if (code === "23") return { words: "Restore window title", fallback: false }
    return { words: `Window op (CSI ${winops[1]} t)`, fallback: false }
  }

  if (raw === "\x1b[?u") return { words: "Ask Kitty keyboard flags", fallback: false }
  if (/^\x1b\[>[0-9;]*u$/.test(raw)) return { words: "Enable Kitty keyboard flags", fallback: false }
  if (/^\x1b\[<[0-9]*u$/.test(raw)) return { words: "Pop Kitty keyboard flags", fallback: false }
  if (/^\x1bP\$qm(?:\x1b\\)?$/.test(raw)) return { words: "Ask the current text style", fallback: false }
  if (/^\x1bP\$q/.test(raw)) return { words: "Ask current setting (DECRQSS)", fallback: false }
  if (/^\x1bP\+q/.test(raw)) return { words: "Ask terminfo capability", fallback: false }
  if (/^\x1bP\+Q/.test(raw)) return { words: "Ask xterm resource", fallback: false }

  const osc = /^\x1b\](\d+)(?:;([\s\S]*?))?(?:\x07|\x1b\\)$/.exec(raw)
  if (osc) {
    const code = osc[1]!
    const arg = osc[2] ?? ""
    if (code === "0" || code === "2") return { words: "Set window title", fallback: false }
    if (code === "1") return { words: "Set icon title", fallback: false }
    if (code === "4") return { words: arg.endsWith("?") ? "Ask palette color" : "Set palette color", fallback: false }
    if (code === "5") return { words: arg.endsWith("?") ? "Ask special color" : "Set special color", fallback: false }
    if (code === "7") return { words: "Report working folder", fallback: false }
    if (code === "8") return { words: arg.includes("://") ? "Start hyperlink" : "End hyperlink", fallback: false }
    if (code === "9") {
      return { words: arg.startsWith("4;") ? "Set progress bar" : "Send notification (OSC 9)", fallback: false }
    }
    if (code === "10") return { words: arg === "?" ? "Ask text color" : "Set text color", fallback: false }
    if (code === "11") return { words: arg === "?" ? "Ask background color" : "Set background color", fallback: false }
    if (code === "12") return { words: arg === "?" ? "Ask cursor color" : "Set cursor color", fallback: false }
    if (/^(?:13|14|15|16|17|18|19)$/.test(code)) {
      return { words: arg === "?" ? `Ask OSC ${code} color` : `Set OSC ${code} color`, fallback: false }
    }
    if (/^1(?:04|10|11|12|13|14|15|16|17|18|19)$/.test(code)) {
      return { words: `Reset color (OSC ${code})`, fallback: false }
    }
    if (code === "21") return { words: "Query/set Kitty color (OSC 21)", fallback: false }
    if (code === "22") return { words: arg === "?" ? "Ask pointer shape" : "Set pointer shape", fallback: false }
    if (code === "50") return { words: arg === "?" ? "Ask font name" : "Set font name", fallback: false }
    if (code === "52") {
      return { words: arg.endsWith("?") ? "Read the clipboard" : "Put test text on the clipboard", fallback: false }
    }
    if (code === "99") return { words: "Send Kitty notification", fallback: false }
    if (code === "133") return { words: "Send prompt mark", fallback: false }
    if (code === "176") return { words: "Set app ID (OSC 176)", fallback: false }
    if (code === "440") return { words: "Play audio bell (OSC 440)", fallback: false }
    if (code === "555") return { words: "Flash screen (OSC 555)", fallback: false }
    if (code === "633") return { words: "Send VS Code shell mark", fallback: false }
    if (code === "776") return { words: "Ask: how big is a cell?", fallback: false }
    if (code === "777") return { words: "Send notification (OSC 777)", fallback: false }
    if (code === "1337") return { words: "Send iTerm2 command", fallback: false }
    if (code === "3008") return { words: "Send shell context (OSC 3008)", fallback: false }
    if (code === "7501") {
      return {
        words: arg === "?" ? "Ask program status support (OSC 7501)" : "Send program status report (OSC 7501)",
        fallback: false,
      }
    }
    if (code === "7654") return { words: "Send unknown OSC control (negative check)", fallback: false }
    if (code === "30001") return { words: "Push color stack (OSC 30001)", fallback: false }
    if (code === "30101") return { words: "Pop color stack (OSC 30101)", fallback: false }
    return { words: `OSC ${code} command`, fallback: true }
  }

  if (raw.startsWith("\x1b_G")) return { words: "Send Kitty graphics command", fallback: false }
  if (raw.startsWith("\x1b[")) return { words: "CSI sequence", fallback: true }
  if (raw.startsWith("\x1bP")) return { words: "DCS sequence", fallback: true }
  if (raw.startsWith("\x1b_")) return { words: "APC sequence", fallback: true }
  return { words: "Escape sequence", fallback: true }
}

/** Decode one reply command into plain words (never empty; falls back to family name). */
function describeMouseReport(button: number, column: number, row: number): string {
  const where = `at ${column};${row}`
  if (button & 64) return `mouse wheel ${["up", "down", "left", "right"][button & 3] ?? "event"} ${where}`
  const held = ["left", "middle", "right"][button & 3] ?? "left"
  if (button & 32) return `mouse moved with the ${held} button held ${where}`
  return `mouse ${(button & 3) === 3 ? "release" : `${held} press`} ${where}`
}

export function explainReplyCommand(raw: string): { words: string; fallback: boolean } {
  const decrpm = DEC_MODE_REPORT.exec(raw)
  if (decrpm) {
    const pm = decrpm[3]!
    if (pm === "0") return { words: "“Not recognized”", fallback: false }
    if (pm === "1") return { words: "“Yes, it is on right now”", fallback: false }
    if (pm === "2") return { words: "“Yes, it is off right now”", fallback: false }
    if (pm === "3") return { words: "“Yes, always on”", fallback: false }
    if (pm === "4") return { words: "“No, always off”", fallback: false }
    return { words: `“Mode status ${pm}”`, fallback: false }
  }
  const cpr = /^\x1b\[(\d+);(\d+)R$/.exec(raw)
  if (cpr) return { words: `“At ${cpr[1]};${cpr[2]}”`, fallback: false }
  if (isDa1Reply(raw)) return { words: "terminal ID", fallback: false }
  if (/^\x1b\[>[0-9;]+c$/.test(raw)) return { words: "secondary terminal ID", fallback: false }
  if (raw === "\x1b[0n") return { words: "“Ready”", fallback: false }
  if (raw === "\x1b[?997;1n") return { words: "“Dark theme”", fallback: false }
  if (raw === "\x1b[?997;2n") return { words: "“Light theme”", fallback: false }
  if (raw === "\x1b[O") return { words: "“focus out”", fallback: false }
  if (raw === "\x1b[I") return { words: "“focus in”", fallback: false }
  const kbd = /^\x1b\[\?(\d+)u$/.exec(raw)
  if (kbd) return { words: `“Keyboard flags ${kbd[1]}”`, fallback: false }
  const decrqss = /^\x1bP([01])\$r([\s\S]*?)\x1b\\$/.exec(raw)
  if (decrqss) {
    if (decrqss[1] !== "1") return { words: "“Not recognized”", fallback: false }
    const val = decrqss[2] ?? ""
    if (val === "" || val === "m" || val === "0m") return { words: "“Style: plain”", fallback: false }
    return {
      words: val.endsWith("m") ? `“Style: ${describeSgrParameters(val.slice(0, -1))}”` : `“Setting: ${val}”`,
      fallback: false,
    }
  }
  const tcap = /^\x1bP([01])\+([rR])([\s\S]*?)\x1b\\$/.exec(raw)
  if (tcap) {
    const what = tcap[2] === "R" ? "resource" : "capability"
    return { words: tcap[1] === "1" ? `reported ${what}` : `${what} not recognized`, fallback: false }
  }
  const cksum = /^\x1bP\d+!~([0-9a-fA-F]+)\x1b\\$/.exec(raw)
  if (cksum) return { words: `rectangle checksum ${cksum[1]}`, fallback: false }
  const xtver = /^\x1bP>\|([\s\S]*?)\x1b\\$/.exec(raw)
  if (xtver) return { words: `“${xtver[1]}”`, fallback: false }
  const xtreport = /^\x1b\[\??(\d+);(\d+)#Q$/.exec(raw)
  if (xtreport) return { words: `color stack (${xtreport[1]} saved)`, fallback: false }
  const sixelGeo = /^\x1b\[\?2;0;(\d+);(\d+)S$/.exec(raw)
  if (sixelGeo) return { words: `Sixel area ${sixelGeo[1]}×${sixelGeo[2]} px`, fallback: false }
  if (/^\x1b\[\?2;\d+S$/.test(raw)) return { words: "Sixel geometry status", fallback: false }
  const sgrMouse = /^\x1b\[<(\d+);(\d+);(\d+)([Mm])$/.exec(raw)
  if (sgrMouse) {
    const pressed = sgrMouse[4] === "M" ? Number(sgrMouse[1]) : (Number(sgrMouse[1]) & ~3) | 3
    return {
      words: describeMouseReport(pressed, Number(sgrMouse[2]), Number(sgrMouse[3])),
      fallback: false,
    }
  }
  if (/^\x1b\[M[\s\S]{3}$/.test(raw)) {
    const [button, column, row] = [...raw.slice(3)].map((ch) => ch.charCodeAt(0) - 32) as [number, number, number]
    return { words: describeMouseReport(button, column, row), fallback: false }
  }
  // An arrow reported in application cursor mode comes back as ESC O A; name the bytes that came, not their family.
  if (/^\x1bO[ABCD]$/.test(raw)) {
    return { words: `ESC O ${raw[2]} (SS3 ${raw[2]})`, fallback: false }
  }
  if (/^\x1b\[[ABCD]$/.test(raw)) return { words: `ESC [ ${raw[2]} (CSI ${raw[2]})`, fallback: false }
  // A bare control byte is a key's byte: name it, with its number (ENQ is what Ctrl+E sends).
  if (raw.length === 1 && raw.charCodeAt(0) < 0x20) {
    return {
      words: `${formatControlBytes(raw)} (0x${raw.charCodeAt(0).toString(16).padStart(2, "0")})`,
      fallback: false,
    }
  }
  if (/^\x1b_G[\s\S]*?;OK\x1b\\$/.test(raw)) return { words: "“OK”", fallback: false }
  if (/^\x1b\](?:4|5|10|11|12|13|14|15|16|17|18|19|21);/.test(raw)) {
    const rgb = /rgb:[0-9a-f]+\/[0-9a-f]+\/[0-9a-f]+/i.exec(raw)?.[0]
    return { words: rgb ? `color ${rgb}` : "reported color", fallback: false }
  }
  const pointerShape = /^\x1b\]22;([^\x07\x1b]*)(?:\x07|\x1b\\)$/.exec(raw)
  if (pointerShape) {
    const shape = pointerShape[1]
    return { words: shape === "0" || shape === "" ? "“default”" : `“${shape}”`, fallback: false }
  }
  if (/^\x1b\]22;/.test(raw)) return { words: "reported pointer shape", fallback: false }
  if (/^\x1b\]99;/.test(raw)) return { words: "reported notification capabilities", fallback: false }
  if (/^\x1b\]776;/.test(raw)) return { words: "reported cell size", fallback: false }
  if (/^\x1b\]1337;/.test(raw)) return { words: "reported capability", fallback: false }
  if (/^\x1b\]52;/.test(raw)) return { words: "returned clipboard text", fallback: false }
  if (/^\x1b\]7501;\?/.test(raw)) {
    const summary = describeOsc7501DetectionReply(raw)
    return {
      words: summary ? `Reported OSC 7501 (${summary})` : "reported program status capabilities",
      fallback: false,
    }
  }
  const winSize = /^\x1b\[([468]);(\d+);(\d+)t$/.exec(raw)
  if (winSize) {
    if (winSize[1] === "4") return { words: `window ${winSize[3]}×${winSize[2]} px`, fallback: false }
    if (winSize[1] === "6") return { words: `cell ${winSize[3]}×${winSize[2]} px`, fallback: false }
    if (winSize[1] === "8") return { words: `grid ${winSize[2]}×${winSize[3]}`, fallback: false }
  }
  if (raw.startsWith("\x1b[")) return { words: "CSI reply", fallback: true }
  if (raw.startsWith("\x1b]")) return { words: "OSC reply", fallback: true }
  if (raw.startsWith("\x1bP")) return { words: "DCS reply", fallback: true }
  return { words: "reply bytes", fallback: true }
}

const CELL_ATTRS = [
  "bold",
  "dim",
  "italic",
  "underline",
  "overline",
  "strikethrough",
  "inverse",
  "blink",
  "hidden",
] as const

function describeLibraryCell(rec: Record<string, unknown>): string {
  const char = String(rec.char)
  const attrs = CELL_ATTRS.filter((k) => rec[k] === true || (typeof rec[k] === "string" && rec[k] !== "none"))
  if (attrs.length > 0) return `cell “${char}” has ${attrs.join(", ")}`
  const rgb = (v: unknown): string | undefined => {
    const c = v as { r?: unknown; g?: unknown; b?: unknown } | null
    return c && typeof c.r === "number" && typeof c.g === "number" && typeof c.b === "number"
      ? `rgb(${c.r}, ${c.g}, ${c.b})`
      : undefined
  }
  const colors = [
    rgb(rec.fg) && `text color ${rgb(rec.fg)}`,
    rgb(rec.bg) && `background ${rgb(rec.bg)}`,
    rgb(rec.underlineColor) && `underline color ${rgb(rec.underlineColor)}`,
  ].filter(Boolean)
  if (colors.length > 0) return `cell “${char}” has ${colors.join(", ")}`
  if (rec.fg && typeof rec.fg === "object") return `cell “${char}” has foreground color`
  if (rec.bg && typeof rec.bg === "object") return `cell “${char}” has background color`
  return `cell “${char}” has plain style`
}

function isCursorRecord(value: unknown): value is { row: number; col: number } {
  return (
    Boolean(value) &&
    typeof value === "object" &&
    typeof (value as { row?: unknown }).row === "number" &&
    typeof (value as { col?: unknown }).col === "number"
  )
}

/**
 * A library cursor record as a 1-based row;col. Harness getCursor() records carry x / y and count from 0; a record a
 * probe already converted (`{ row: cursor.y + 1, col: cursor.x + 1 }`) has no x / y and counts from 1. A 0 can only be
 * 0-based.
 */
function libraryCursorPosition(rec: { row: number; col: number; x?: unknown; y?: unknown }): string {
  const zeroBased = typeof rec.x === "number" || typeof rec.y === "number" || rec.row === 0 || rec.col === 0
  return zeroBased ? `row ${rec.row + 1}, column ${rec.col + 1}` : `row ${rec.row}, column ${rec.col}`
}

function clipWords(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1).trimEnd()}…`
}

/**
 * A long state in a few complete items, never a word cut in half: the rest of the items stay in Details.
 */
function shortenList(text: string, max: number): string {
  if (text.length <= max) return text
  const items = text.split(", ")
  let out = ""
  for (const item of items) {
    const next = out ? `${out}, ${item}` : item
    if (next.length > max - 20) break
    out = next
  }
  return out ? `${out}; more in Details` : clipWords(text, max)
}

const LIBRARY_BOOKKEEPING_KEY_RE =
  /\b(?:raw|reason|query|fed|writes?|written|sent|input|payload|feeds?|sequence|target write|backend|keys|probe)\b/

/** Probe-author key words in reader words: a control is a comparison, a fixture the test text, a sentinel a marker. */
const STATE_KEY_RENAMES: ReadonlyArray<[RegExp, string]> = [
  [/\bcontrols?\b|\bcontrolled\b/g, "check"],
  [/\bfixtures?\b/g, "test text"],
  [/\bcalibration\b/g, "reference"],
  [/\bsentinels?\b/g, "marker"],
  [/\bbaseline\b/g, "start"],
  [/\bseeds?\b/g, "start"],
  [/\btargets?\b/g, "under test"],
  [/\bslots?\b/g, "place"],
  [/\bplacement\b/g, "position"],
  [/\bparser\b/g, ""],
]

/** camelCase state keys as reader words: `resetMode` → "reset mode", `cursorAfter` → "cursor after". */
function stateKeyWords(key: string): string {
  const words = key.replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase()
  return STATE_KEY_RENAMES.reduce((w, [re, to]) => w.replace(re, to), words)
    .replace(/\s{2,}/g, " ")
    .trim()
}

/**
 * A measured cell run as text. Blank cells at either end are the row's margin and stay trimmed; a blank cell between
 * glyphs shows as the space the terminal drew, so a change at a blank cell stays visible rather than reading as a
 * glyph of its own.
 */
function describeCellRun(cells: readonly string[]): string {
  // A cleared cell is stored as no text; margin cells at either end are trimmed whether they are empty or a space.
  const margin = (cell: string): boolean => cell === "" || cell === " "
  let start = 0
  while (start < cells.length && margin(cells[start]!)) start++
  let end = cells.length
  while (end > start && margin(cells[end - 1]!)) end--
  return cells
    .slice(start, end)
    .map((c) => (c === "" ? " " : c))
    .join("")
}

/** A stored grid of text cells (one string per cell), or undefined for any other shape. */
function cellRows(value: unknown): string[][] | undefined {
  if (!Array.isArray(value) || value.length === 0) return undefined
  if (!value.every((row) => Array.isArray(row) && row.every((cell) => typeof cell === "string"))) return undefined
  return value as string[][]
}

/** One parser-state value in a few words: a cell's style, a cursor position, the text of a row, bytes, yes / no. */
function describeLibraryValue(value: unknown, depth = 0): string | undefined {
  if (value === null || value === undefined) return undefined
  if (typeof value === "boolean") return value ? "yes" : "no"
  if (typeof value === "number") return String(value)
  if (typeof value === "string") {
    if (value === "") return "empty"
    // A cursor-position reply kept as a sync fence is plumbing, not the library's state.
    if (/^(?:\x1b\[\d+;\d+R)+$/.test(value)) return undefined
    if (/[\x00-\x1f\x7f]/.test(value)) return clipWords(formatControlBytes(value), 40)
    return `“${clipWords(value.replace(/\n+$/g, ""), 32)}”`
  }
  if (Array.isArray(value)) {
    if (value.length === 0) return "none"
    // A grid of rows: the first row's text, or its first cell when the rows hold cell records.
    const firstRow: unknown = Array.isArray(value[0]) ? value[0] : undefined
    if (Array.isArray(firstRow)) {
      if (firstRow.every((c) => typeof c === "string")) {
        const run = describeCellRun(firstRow)
        return run ? `“${clipWords(run, 32)}”` : "the row is empty"
      }
      const cell: unknown = (firstRow as unknown[]).find(
        (c) => Boolean(c) && typeof c === "object" && typeof (c as { char?: unknown }).char === "string",
      )
      return cell ? describeLibraryCell(cell as Record<string, unknown>) : undefined
    }
    if (value.every((v) => typeof v === "string")) {
      const run = describeCellRun(value as string[])
      return run ? `“${clipWords(run, 32)}”` : "the row is empty"
    }
    const first = describeLibraryValue(value[0], depth)
    return first ? (value.length > 1 ? `${first} (+${value.length - 1} more)` : first) : undefined
  }
  if (typeof value === "object") {
    const rec = value as Record<string, unknown>
    if (typeof rec.char === "string") return describeLibraryCell(rec)
    if (isCursorRecord(rec)) return `cursor ${libraryCursorPosition(rec)}`
    if (typeof rec.r === "number" && typeof rec.g === "number" && typeof rec.b === "number") {
      return `rgb(${rec.r}, ${rec.g}, ${rec.b})`
    }
    if (depth >= 2) {
      // A small reading record ({ raw, shape }) stands for its one state value.
      const values = Object.entries(rec).filter(
        ([k, v]) =>
          (typeof v === "string" || typeof v === "number" || typeof v === "boolean") &&
          !LIBRARY_BOOKKEEPING_KEY_RE.test(k.replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase()),
      )
      const only = values.length === 1 ? values[0] : undefined
      return only ? describeLibraryValue(only[1], depth) : undefined
    }
    // The probe's own bookkeeping (controls, fixtures, sentinels, raw bytes, reasons) is not the library's state.
    const entries = Object.entries(rec)
    const stateEntries = entries.filter(
      ([k]) => !LIBRARY_BOOKKEEPING_KEY_RE.test(k.replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase()),
    )
    const parts = (stateEntries.length > 0 ? stateEntries : entries)
      .map(([k, v]) => {
        const d = describeLibraryValue(v, depth + 1)
        return d ? `${stateKeyWords(k)} ${d}` : undefined
      })
      .filter((p): p is string => Boolean(p))
    return parts.length > 0 ? parts.slice(0, depth === 0 ? 3 : 4).join(depth === 0 ? ", " : " / ") : undefined
  }
  return undefined
}

const DA1_REPLY_TAIL = /\s+ESC \[ \?[0-9;]+ c\.?$/

/**
 * Summarize a headless library's stored parserState into one short phrase: the library's own "unhandled" report, the
 * cell or cursor it holds, or the state values themselves — never only "state recorded" (#38777).
 */
export function summarizeLibraryState(
  parserState: unknown,
  traceEvidence?: readonly string[],
  opts: { keepDa1Reply?: boolean } = {},
): string {
  if (parserState && typeof parserState === "object" && !Array.isArray(parserState)) {
    const rec = parserState as Record<string, unknown>
    const unhandled = rec.unhandled as { target?: { kind?: unknown; code?: unknown } } | undefined
    if (unhandled?.target && typeof unhandled.target.code === "string") {
      const kind = typeof unhandled.target.kind === "string" ? unhandled.target.kind.toUpperCase() : ""
      return `The library reported ${kind ? `${kind} ` : ""}${unhandled.target.code} as unhandled`
    }
    // Some probes wrap their state as { evidence: { body: "<json>" } }; summarize the body itself.
    const wrapped = rec.evidence as { body?: unknown } | undefined
    if (wrapped && typeof wrapped === "object" && typeof wrapped.body === "string") {
      try {
        return summarizeLibraryState(JSON.parse(wrapped.body) as unknown, traceEvidence, opts)
      } catch {
        // silent-fallback-allow: a body that is not JSON is summarized as the record around it
      }
    }
    // Single cell snapshot
    if (typeof rec.char === "string") return describeLibraryCell(rec)
    // Cursor save/restore state
    if (isCursorRecord(rec.final)) return `cursor at ${libraryCursorPosition(rec.final)}`
    if (isCursorRecord(rec.cursor)) return `cursor at ${libraryCursorPosition(rec.cursor)}`
    if (isCursorRecord(rec)) return `cursor at ${libraryCursorPosition(rec)}`
    if (rec.after && typeof rec.after === "object" && typeof (rec.after as { char?: unknown }).char === "string") {
      return summarizeLibraryState(rec.after, traceEvidence, opts)
    }
    if (Object.keys(rec).length === 0) return "the library state was empty"
    if ("before" in rec && "after" in rec) {
      // "Unchanged" is a statement about the state, not about how its text renders: a blank cell that appeared or a
      // row that moved is a change even when the visible glyphs read the same.
      if (JSON.stringify(rec.before) === JSON.stringify(rec.after)) {
        const same = describeLibraryValue(rec.before, 1)
        return same ? `unchanged: ${same}` : "unchanged"
      }
      const rowsBefore = cellRows(rec.before)
      const rowsAfter = cellRows(rec.after)
      const before = describeLibraryValue(rec.before, 1)
      const after = describeLibraryValue(rec.after, 1)
      // When the first row reads the same either side but the states differ, the change is elsewhere in the grid:
      // name the row that moved (or the row count) instead of printing two identical first rows.
      if (rowsBefore && rowsAfter && before === after) {
        if (rowsBefore.length !== rowsAfter.length) {
          return `before ${rowsBefore.length} rows, after ${rowsAfter.length} rows`
        }
        const moved = rowsBefore.findIndex((row, index) => row.join("\u0000") !== rowsAfter[index]!.join("\u0000"))
        if (moved >= 0) {
          const was = clipWords(describeCellRun(rowsBefore[moved]!), 32)
          const now = clipWords(describeCellRun(rowsAfter[moved]!), 32)
          return `row ${moved + 1} was ${was ? `“${was}”` : "empty"}, now ${now ? `“${now}”` : "empty"}`
        }
      }
      if (rowsBefore && rowsAfter) {
        const emptied = rowsBefore.findIndex(
          (row, index) => describeCellRun(row) !== "" && describeCellRun(rowsAfter[index]!) === "",
        )
        if (emptied >= 0 && after === "the row is empty") {
          return `row ${emptied + 1} was “${clipWords(describeCellRun(rowsBefore[emptied]!), 32)}”, now empty`
        }
        const filled = rowsBefore.findIndex(
          (row, index) => describeCellRun(row) === "" && describeCellRun(rowsAfter[index]!) !== "",
        )
        if (filled >= 0 && before === "the row is empty") {
          return `row ${filled + 1} was empty, now “${clipWords(describeCellRun(rowsAfter[filled]!), 32)}”`
        }
      }
      if (before && after) return `before ${before}, after ${after}`
    }
    const described = describeLibraryValue(rec)
    if (described) return shortenList(described, 100)
  }
  const ev = traceEvidence?.[0]
  if (ev && !/shown below/i.test(ev)) {
    const sentence = ev.replace(/\.$/, "")
    const withoutFence = opts.keepDa1Reply ? sentence : sentence.replace(DA1_REPLY_TAIL, "")
    return /^The library sent back\s*$/i.test(withoutFence) ? sentence : withoutFence
  }
  return "state recorded in parser buffer"
}

/** The bytes a library probe fed, when its assertion names them (`… after "\u001b[2F"`) or its state keeps them. */
function libraryFedBytes(assertions: readonly TraceAssertion[] | undefined, parserState: unknown): string | undefined {
  for (const a of assertions ?? []) {
    const m = /\bafter ("(?:[^"\\]|\\.)*")/.exec(a.expected)
    if (!m?.[1]) continue
    try {
      const bytes = JSON.parse(m[1]) as unknown
      if (typeof bytes === "string" && bytes.includes("\x1b")) return bytes
    } catch {
      // silent-fallback-allow: an assertion sentence quoting non-JSON text simply names no fed bytes
    }
  }
  if (parserState && typeof parserState === "object") {
    const rec = parserState as Record<string, unknown>
    const wrapped = rec.evidence && typeof rec.evidence === "object" ? (rec.evidence as Record<string, unknown>) : {}
    for (const v of [rec.sequence, rec.targetWrite, wrapped.sequence]) {
      if (typeof v === "string" && v.includes("\x1b")) return v
    }
  }
  return undefined
}

/**
 * A library card's steps from the bytes its probe fed, read from the run's call log (#38788): one row per command
 * in feed order. The declared command, or a no-command text feature's sample ("Text written: e + U+0301"), is the
 * step under test; what comes before it is setup. A run of the same command reads once with its count.
 */
function libraryFedSteps(
  fed: readonly string[],
  featureId: string,
  declaredSequence: string | undefined,
  trimCode: (code: string) => { code: string; fullCode?: string },
): { steps: CardStepRow[]; droppedPlumbing: number } {
  const pattern = declaredCommandPattern(declaredSequence)
  const commands = fed.flatMap((write) => splitRawCommands(write)).filter((c) => !c.isText || c.raw.trim() !== "")
  const testsText = !declaredSequence && /^(?:text\.|unicode\.|charsets\.utf8$)/.test(featureId)
  const nonAscii = (c: { raw: string; isText: boolean }) => c.isText && /[^\x00-\x7f]/.test(c.raw)
  const sampleIsNonAscii = testsText && commands.some(nonAscii)
  const rows: Array<{ code: string; words: string; raw: string; underTest: boolean; count: number }> = []
  // A repeat of the command under test folds into its run across plain cursor placements, as on app cards (#38818).
  let runHead: (typeof rows)[number] | undefined
  let heldPlacements: Array<(typeof rows)[number]> = []
  const push = (row: (typeof rows)[number]) => {
    const last = rows[rows.length - 1]
    if (last && last.code === row.code && last.words === row.words) last.count += row.count
    else rows.push(row)
  }
  for (const c of commands) {
    const underTest = c.isText ? testsText && (!sampleIsNonAscii || nonAscii(c)) : Boolean(pattern?.test(c.raw))
    const code = c.isText ? c.raw : formatControlBytes(c.raw)
    const words = c.isText && underTest ? textWrittenWords(c.raw) : explainSentCommand(c.raw, c.isText).words
    if (runHead && !c.isText && !underTest && /^\x1b\[\d*(?:;\d*)?[Hf]$/.test(c.raw)) {
      heldPlacements.push({ code, words, raw: c.raw, underTest, count: 1 })
      continue
    }
    if (runHead && runHead.code === code && runHead.words === words) {
      runHead.count++
      heldPlacements = []
      continue
    }
    for (const held of heldPlacements) push(held)
    heldPlacements = []
    push({ code, words, raw: c.raw, underTest, count: 1 })
    runHead = underTest ? rows[rows.length - 1] : undefined
  }
  for (const held of heldPlacements) push(held)
  const sendsEscapes = commands.some((c) => !c.isText && c.raw.startsWith("\x1b"))
  const kept = rows.length > 6 ? dropNoiseRows(rows, !featureTestsCursorPosition(featureId) && sendsEscapes) : rows
  const droppedPlumbing = rows.length - kept.length
  const firstKeptUnderTest = kept.findIndex((r) => r.underTest)
  const steps = kept.flatMap((r, n): CardStepRow[] => {
    const t = trimCode(r.count > 1 ? `${r.code} ×${r.count}` : r.code)
    const setup = firstKeptUnderTest >= 0 && n < firstKeptUnderTest
    return [
      {
        num: n + 1,
        code: t.code,
        ...(t.fullCode ? { fullCode: t.fullCode } : {}),
        ...(setup ? { setup: true } : {}),
        ...(r.underTest ? { underTest: true } : {}),
        words: r.words,
      },
    ]
  })
  return { steps, droppedPlumbing }
}

function readbackSourceLabel(featureId: string, assertionType?: string): string {
  if (assertionType === "clipboard" || featureId.includes("osc52")) return "Clipboard"
  if (assertionType === "notification" || featureId.includes("notif")) return "Notification"
  if (assertionType === "process_environment") return environmentRead(featureId).variable
  if (featureId === "extensions.osc7-cwd") return "Working folder"
  if (featureId.includes("title") || featureId === "device.xtwinops-22" || featureId === "device.xtwinops-23") {
    return "Window title"
  }
  if (assertionType === "input_bytes") return "Terminal sent"
  if (assertionType === "buffer_state") return "Terminal state"
  return "Reply"
}

/**
 * An OS-injected input names the event and its route (#38790, @cpo/term de466ce4): "Key ctrl+a, injected by the OS".
 * The event comes from the run's own criterion ("OS XTEST ctrl+a report …"); undefined when it names none.
 */
function injectedInputWords(criterion: string | undefined): string | undefined {
  const event = /\bOS XTEST (\S+) report\b/.exec(criterion ?? "")?.[1]
  if (!event) return undefined
  const button = /^button-(\d+)$/.exec(event)?.[1]
  if (button) return `${button === "1" ? "Left click" : `Mouse button ${button}`}, injected by the OS`
  const wheel = /^wheel-(\d+)$/.exec(event)?.[1]
  if (wheel) {
    return `Mouse wheel ${wheel === "4" ? "up" : wheel === "5" ? "down" : `button ${wheel}`}, injected by the OS`
  }
  if (/^(?:drag|move|motion)$/.test(event)) return `Mouse ${event}, injected by the OS`
  return `Key ${event}, injected by the OS`
}

function inputProbeActionWords(featureId: string, criterion?: string): string {
  const injected = injectedInputWords(criterion)
  if (injected) return injected
  if (featureId.includes("paste")) return "Paste test text"
  if (featureId.includes("focus")) return "Move focus away and back"
  if (featureId.includes("mouse") || featureId.includes("click")) return "Click / move mouse in terminal"
  return "Send test key press"
}

const RAW_JSON_OR_STORE_PATH = /^\s*\{[\s\S]*"[\w-]+":|\/nix\/store\/[a-z0-9]{10,}/i

function sanitizeCardText(text: string | undefined): string | undefined {
  if (!text) return undefined
  const trimmed = text.replace(/\s+/g, " ").trim().replace(/\.$/, "")
  if (!trimmed) return undefined
  if (RAW_JSON_OR_STORE_PATH.test(trimmed)) return undefined
  return trimmed
}

function capitalizeFirst(text: string): string {
  return text ? text[0]!.toUpperCase() + text.slice(1) : text
}

/** "DECRARA — reverse attrs in rectangle" names the test as a sentence does: "DECRARA (reverse attrs in rectangle)". */
function testSubjectName(featureName: string): string {
  const [name, gloss] = featureName.split(" — ")
  return gloss ? `${name} (${gloss})` : featureName
}

function shortWhoForVerdict(shortSubjectName?: string): string {
  const clean = shortSubjectName?.trim()
  if (!clean) return "Terminal"
  const words = clean.split(/\s+/).filter(Boolean)
  return words.length <= 2 ? clean : "Terminal"
}

function isAppLogCalibrationCmd(raw: string, featureId: string): boolean {
  if (/^\x1b\](?:7654|7655);/.test(raw)) return true
  if (!featureId.includes("title") && /^\x1b\]2;/.test(raw)) return true
  return false
}

function oscCodeForFeature(featureId: string, sentCommands: readonly string[]): string | undefined {
  for (const raw of sentCommands) {
    const m = /^\x1b\](\d+)(?:;|\x07|\x1b\\)/.exec(raw)
    if (m && m[1] !== "7654" && m[1] !== "7655" && m[1] !== "2") return m[1]
  }
  const idMatch = /osc-?(\d+)/i.exec(featureId)
  return idMatch?.[1]
}

function sgrExpectedStyleName(featureId: string, sentCommands: readonly string[]): { code?: string; label: string } {
  const sgrMap: Record<string, { code: string; label: string }> = {
    "sgr.overline": { code: "53", label: "overline" },
    "sgr.bold": { code: "1", label: "bold" },
    "sgr.faint": { code: "2", label: "faint" },
    "sgr.italic": { code: "3", label: "italic" },
    "sgr.blink": { code: "5", label: "blink" },
    "sgr.inverse": { code: "7", label: "inverse" },
    "sgr.hidden": { code: "8", label: "hidden" },
    "sgr.strikethrough": { code: "9", label: "strikethrough" },
    "sgr.underline.single": { code: "4", label: "underline" },
    "sgr.underline.double": { code: "4:2", label: "double underline" },
    "sgr.underline.curly": { code: "4:3", label: "curly underline" },
    "sgr.underline.dotted": { code: "4:4", label: "dotted underline" },
    "sgr.underline.dashed": { code: "4:5", label: "dashed underline" },
  }
  if (sgrMap[featureId]) return sgrMap[featureId]!
  for (const raw of sentCommands) {
    const m = /^\x1b\[([0-9;:]+)m$/.exec(raw)
    if (m && m[1] !== "0") {
      return { code: m[1], label: SGR_NAMES[m[1]!]?.replace(/^Turn on /i, "") ?? describeSgrParameters(m[1] ?? "") }
    }
  }
  return { label: "styled text" }
}

const METHOD_DESCRIPTION_RE =
  /(?:\bfrom the terminal's own text snapshot\b|\bfrom the console host's buffer\b|\bnot from its pixels\b|^Read rows?\b|^Compared rows?\b|^Checked (?:rows?|the screen)\b|^Sampled (?:rows?|the)\b|^Compared the\b|^Captured the\b|^Resized the terminal\b|^Scrolled into history\b|^Read the (?:app's own record|outer terminal's own log)\b|^Set the (?:window title|working directory)\b|^Read the (?:icon name|window title)\b|^Printed two letters\b|^The terminal sent back \d+ replies:|^The terminal sent back ESC \[)/i

function isMethodDescription(text: string | undefined): boolean {
  return Boolean(text && METHOD_DESCRIPTION_RE.test(text.trim()))
}

function summarizeTextCellsReceived(captures: TraceCaptures, featureId?: string): string {
  const firstLine = (captures.textCells ?? "")
    .split("\n")
    .map((l) => l.trimEnd())
    .find((l) => l.length > 0)
  const regionMatch = /^(rows?\s+\d+(?:–\d+)?)/i.exec(captures.regionText ?? "")
  const rowLabel = regionMatch?.[1] ? capitalizeFirst(regionMatch[1]) : "Captured cells"
  const verb = /^Rows\s/i.test(rowLabel) || rowLabel === "Captured cells" ? "show" : "shows"
  if (!firstLine) return `${rowLabel} ${verb} blank text`
  if ((featureId === "charsets.dec-line-drawing" || featureId === "charsets.dec-special") && firstLine === "┘┐┌└─│j") {
    return `${rowLabel} ${verb} ┘┐┌└─│ (plus ASCII “j” after reset)`
  }
  const multiLine = (captures.textCells ?? "").includes("\n")
  const preview = firstLine.length > 24 ? `${firstLine.slice(0, 23)}…` : multiLine ? `${firstLine}…` : firstLine
  return `${rowLabel} ${verb} ${preview}`
}

function decodeOsc52NonceFromWrites(writes: readonly string[]): string | undefined {
  for (const raw of writes) {
    const m = /^\x1b\]52;[cps0-7]*;([A-Za-z0-9+/=]+)(?:\x07|\x1b\\)$/.exec(raw)
    if (!m?.[1]) continue
    try {
      const decoded = typeof Buffer !== "undefined" ? Buffer.from(m[1], "base64").toString("utf8") : atob(m[1])
      if (/^terminfo-osc52-[0-9a-f-]{36}$/.test(decoded)) return decoded
    } catch {
      // silent-fallback-allow: malformed base64 in synthetic test writes is ignored
    }
  }
  return undefined
}

function formatShortNonce(nonce: string): string {
  return nonce.length > 24 ? `${nonce.slice(0, 23)}…` : nonce
}

function recordedQueries(exchange?: ExchangeInput): readonly (TraceQuery | TraceEvent)[] {
  return exchange?.events?.length
    ? exchange.events.filter((event) => event.kind === "query")
    : (exchange?.queries ?? [])
}

function recognizedModeFromQuery(exchange?: ExchangeInput): string | undefined {
  const [query, other] = recordedQueries(exchange)
  const reply = query?.match?.[0]
  if (other || !query?.sequence || !reply) return undefined
  const [command, extra] = splitRawCommands(query.sequence).filter(({ raw }) => !isDa1Fence(raw))
  if (!command || extra) return undefined
  const asked = DEC_MODE_QUERY.exec(command.raw)
  const reported = DEC_MODE_REPORT.exec(reply)
  if (!asked || !reported || asked[1] !== reported[1] || asked[2] !== reported[2]) return undefined
  const state = reported[3]
  return state === "1" || state === "2" || state === "3" || state === "4" ? asked[2] : undefined
}

function untestableNoReadbackWords(featureId: string, exchange?: ExchangeInput): string {
  if (featureId === "extensions.osc8") {
    return "OSC 8 hyperlinks have no query reply, and this terminal exposes no API to read link metadata from cells."
  }
  if (featureId.startsWith("extensions.osc133-") || featureId === "extensions.semantic-prompts") {
    return "Prompt marks (OSC 133) have no query reply, and this terminal exposes no default-launch API or log to read them back."
  }
  if (featureId === "extensions.osc-633-vscode" || featureId.startsWith("extensions.osc633-")) {
    return "VS Code shell marks (OSC 633) have no query reply, and this terminal exposes no API or log to read them back."
  }
  if (featureId === "extensions.osc176-app-id") {
    return "App ID updates (OSC 176) have no query reply, and this terminal exposes no state or log to read them back."
  }
  if (featureId === "extensions.osc3008-context") {
    return "Shell context tags (OSC 3008) have no query reply, and this terminal exposes no state or log to read them back."
  }
  if (featureId === "extensions.osc440-audio") {
    return "Audio bell playback (OSC 440) has no query reply, and this terminal exposes no audio or error-log readback."
  }
  if (featureId === "extensions.osc666-termprop") {
    return "Terminal properties (OSC 666) have no query reply, and this terminal exposes no property or log readback."
  }
  if (featureId === "extensions.osc710-font-normal") {
    return "Font selection (OSC 710) has no query reply, and this terminal exposes no font or error-log readback."
  }
  if (featureId === "extensions.osc7-cwd") {
    return "Working-folder updates (OSC 7) have no query reply, and this terminal exposes no directory readback surface."
  }
  if (featureId === "extensions.osc1-icon" || featureId === "extensions.osc0-icon-title") {
    return "Icon titles have no public readback surface in this terminal’s default setup."
  }
  if (featureId === "modes.color-scheme-reporting") {
    return "This terminal exposes no mode-2031 query reply or theme-change signal to verify color-scheme reporting."
  }
  if (featureId === "modes.decsclm") {
    return "Smooth scrolling (DECSCLM) has no mode query reply or observable scroll-timing surface here."
  }
  if (featureId === "extensions.osc9-progress") {
    return "Progress bars appear in the tab bar or taskbar outside the text grid, where our screenshots cannot observe them."
  }
  if (featureId === "extensions.osc555-flash") {
    return "A screen flash lasts ~100 ms; our screenshots can’t catch it."
  }
  const mode = recognizedModeFromQuery(exchange)
  if (mode !== undefined) return `The terminal recognized mode ${mode}. This run could not verify its effect.`
  return "This terminal exposes no public state, reply, or log surface to verify this feature’s effect automatically."
}

function modeRecognizedEffectUntestedWords(featureId: string): string {
  switch (featureId) {
    case "modes.bracketed-paste":
      return "The terminal recognized mode 2004 in its DECRPM reply, but verifying bracketed paste requires owned clipboard and paste injection."
    case "modes.application-cursor":
      return "The terminal recognized mode 1 in its DECRPM reply, but verifying application cursor keys requires owned key injection."
    case "modes.mouse-all":
      return "The terminal recognized mode 1003 in its DECRPM reply, but verifying all-motion mouse tracking requires owned pointer-move injection."
    case "modes.mouse-sgr":
      return "The terminal recognized mode 1006 in its DECRPM reply, but verifying SGR mouse reporting requires owned click injection."
    case "modes.mouse-tracking":
      return "The terminal recognized mode 1000 in its DECRPM reply, but verifying mouse tracking requires owned click injection."
    case "extensions.osc5522-clipboard":
      return "The terminal recognized mode 5522 in its DECRPM reply, but verifying its clipboard effect requires an OSC 5522 write read back through OSC 52."
    case "modes.alt-screen.enter":
      return "The terminal recognized the alternate-screen mode in its DECRPM reply, but verifying the screen switch requires owned marker readback."
    case "modes.insert-replace":
      return "The terminal recognized insert/replace mode (mode 4) in its DECRPM reply, but verifying character insertion requires owned cell readback."
    case "cursor.visibility":
      return "The terminal recognized cursor visibility (mode 25) in its DECRPM reply, but verifying the cursor effect requires a measured cursor screenshot."
    case "modes.deccolm":
      return "The terminal recognized 132-column mode in its DECRPM reply, but verifying the width change requires a size reply or owned width capture."
    default:
      return "The terminal recognized the mode in its DECRPM reply, but this run lacked the input or screen readback needed to verify its effect."
  }
}

function untestableCauseExplanation(
  featureId: string,
  subjectKind: string | undefined,
  cause: string,
  exchange?: ExchangeInput,
): string {
  switch (cause) {
    case "permission":
      return "The test needed an OS permission that this run did not have."
    case "policy-refused":
      return "This run’s security settings did not allow the test."
    case "brief-flash":
      return "A screen flash lasts ~100 ms; our screenshots can’t catch it."
    case "lib-no-window-flash":
      return "A headless library has no window to flash and exposes no flash callback."
    case "no-pointer-route":
    case "no-pointer-injection":
      return "Our hosted test runner cannot inject real mouse clicks or pointer moves into this app."
    case "no-paste-injection":
      return "Our hosted test runner cannot inject OS paste shortcuts into this app."
    case "no-key-injection":
      return "Our hosted test runner cannot inject real OS keystrokes into this app."
    case "no-dbus-session":
      return "No desktop notification bus (D-Bus) was available in this test environment."
    case "mux-no-forwarding":
      return "Under default settings, this multiplexer does not forward our control sequence to the outer terminal log."
    case "mux-no-icon":
      return "A terminal multiplexer tracks no separate window icon label; the outer terminal owns icon titles."
    case "renderer-ligatures-only":
      return "Font ligature shaping happens in the terminal’s renderer, not in a headless parser or multiplexer."
    case "font-without-ligatures":
      return "This capture used a monospace font without programming-ligature glyphs, so ligature shaping could not be observed."
    case "mode-recognized-effect-untested":
      return modeRecognizedEffectUntestedWords(featureId)
    case "needs-screenshot-route":
      if (featureId === "text.wide.emoji-flags") {
        return "Checking flag emoji rendering requires a screenshot route; cursor advance alone cannot tell a rendered flag from two narrow letters."
      }
      return "Verifying this visual effect requires a screenshot route that this run did not have."
    case "no-pane-read":
      return "This terminal exposes no pane or scrollback text-readback API, so scrollback contents could not be inspected."
    case "missing-run-locale":
      return "This run did not record a locale, so the expected width for East Asian Ambiguous characters could not be determined."
    case "non-utf8-locale":
      return "This run used a non-UTF-8 locale, where wcwidth gives no defined width for East Asian Ambiguous characters."
    case "cjk-ambiguous-locale":
      return "This run used a CJK locale, where C libraries disagree on East Asian Ambiguous character widths."
    case "sync-output-no-reply-or-hold":
      return "DECRPM mode 2026 got no reply, and the paint-timing control showed no frame hold to distinguish buffered output from immediate drawing."
    case "no-separate-icon-label":
      return "OSC 0 set the window title, but this terminal keeps no separate icon label apart from the window title."
    case "backend-api-only":
      return "reset.method tests a library API call, not an escape sequence; running terminals are tested via RIS instead."
    case "progress-outside-grid":
      return "Progress bars appear in the tab bar or taskbar outside the text grid, where our screenshots cannot observe them."
    case "no-decrqm-baseline":
      return "This terminal answered no DECRQM mode queries, so OSC 5522 capability probing had no baseline."
    case "prereq-deccara-absent":
      return "DECCARA produced no visible attribute change here, so the DECSACE rectangle extent mode had nothing to act on."
    case "prereq-kitty-transmit-absent":
      return "Kitty graphics transmit got no reply here, so there was no stored image to display or animate."
    case "prereq-color-setup-absent":
      if (featureId === "sgr.underline-color-reset") {
        return "SGR 58 left the underline plain, so there is no underline colour for SGR 59 to reset."
      }
      return "Setting the base color did not take effect here, so resetting or stacking it had no change to observe."
    case "prereq-alt-screen-absent":
      return "Entering the alternate screen did not work here, so exiting it could not be tested."
    case "prereq-alt-screen-capture":
      return "This capture route did not retain alternate-screen contents, so clearing on exit could not be verified."
    case "lib-prereq-setup-unhandled":
      return "The library reported this test’s prerequisite setup sequence as unhandled, so the dependent effect could not be observed."
    case "lib-no-child-env":
      return "A headless library does not launch a shell process, so it exports no environment variables."
    case "lib-no-window-pixels":
      return "A headless library has no window, so it has no pixel dimensions to report."
    case "lib-no-font-metrics":
      return "A headless library has no rendered font or physical cell pixel dimensions to report."
    case "lib-delegates-da1":
      return "The library delegates terminal ID (DA1) replies to the host app."
    case "lib-no-pixel-renderer":
      return "A headless library does not render pixels, so image output cannot be verified visually."
    case "lib-mouse-cells-only":
      return "This library’s mouse API accepts cell coordinates only, not pixel coordinates."
    case "lib-no-os-surface":
      return "OS-level key, click, or wheel input requires a live app window; a headless library has no window surface to receive OS input."
    case "lib-no-input-encoder":
      return "This headless library exposes no input encoder to test how it encodes key, paste, or mouse events."
    case "lib-no-clipboard":
      return "Clipboard access is handled by the host app; this headless library has no clipboard."
    case "lib-no-notifications":
      return "Desktop notifications are handled by the host app, not the headless parser."
    case "lib-no-default-color":
      return "This headless library starts with no default theme colors until a host app sets them."
    case "lib-no-viewport":
      return "This headless library has no interactive viewport to hold or scroll."
    case "lib-delegated-to-app":
      return "This library delegates handling of this sequence to the host app through a generic callback rather than storing its own state."
    case "lib-wasm-omits-reply":
      return "This WASM build of the library omits the host-app reply handler for this query."
    case "lib-no-cell-attr":
      return "This library’s public cell API does not expose that style attribute for readback."
    case "lib-no-icon":
      return "This headless library keeps no separate icon label to read back."
    case "lib-no-readback":
      return "This headless library exposes no public state, reply, or rejection hook for this sequence."
    case "remote-control-off-by-default":
      return "Reading this state requires remote control, which is disabled in the terminal’s default configuration."
    case "notify-off-by-default":
      return "Command-finish notifications are disabled in the terminal’s default configuration, leaving no default readback."
    case "outer-terminal-unsupported":
      return "The outer terminal did not support this feature, so the multiplexer’s own handling could not be isolated."
    case "mux-or-outer-no-change":
      return "No visible change reached the screen, and it could have been dropped by either the multiplexer or its outer terminal."
    case "no-readback-surface":
      return subjectKind === "lib"
        ? "This headless library exposes no public state, reply, or rejection hook for this sequence."
        : untestableNoReadbackWords(featureId, exchange)
    default:
      return ""
  }
}

/** The OSC number of the first color query (`OSC 10 ; ?`, `OSC 4 ; 0 ; ?`) in the trace, when it got no reply. */
function unansweredColorQueryCode(exchange: ExchangeInput | undefined, parserState?: unknown): string | undefined {
  // A library keeps its starting-color question in its state: { query: { match: null }, body: '{"query":"…"}' }.
  const state = parserState && typeof parserState === "object" ? (parserState as Record<string, unknown>) : undefined
  const stateQuery = state?.query as { match?: unknown } | undefined
  if (stateQuery && typeof stateQuery === "object" && stateQuery.match === null && typeof state?.body === "string") {
    const asked = /"query":"(?:\\u001b|\x1b)\](4|5|1[0-9])[;?]/.exec(state.body)?.[1]
    if (asked) return asked
  }
  for (const q of recordedQueries(exchange)) {
    const m = /^\x1b\]((?:4|5);\d+|1[0-9]);\?/.exec(q.sequence ?? "")
    if (!m?.[1]) continue
    const answered = typeof q.match?.[0] === "string" && q.match[0].length > 0
    return answered ? undefined : m[1].split(";")[0]
  }
  return undefined
}

function inferUntestableCauseFallback(featureId: string, subjectKind?: string): string | undefined {
  if (featureId === "extensions.osc555-flash") return subjectKind === "lib" ? "lib-no-window-flash" : "brief-flash"
  if (featureId === "extensions.osc9-progress") return "progress-outside-grid"
  if (featureId === "reset.method") return "backend-api-only"
  if (featureId === "extensions.font-ligatures") return "renderer-ligatures-only"
  if (
    featureId === "extensions.osc8" ||
    featureId.startsWith("extensions.osc133-") ||
    featureId === "extensions.semantic-prompts" ||
    featureId === "extensions.osc-633-vscode" ||
    featureId.startsWith("extensions.osc633-") ||
    featureId === "extensions.osc176-app-id" ||
    featureId === "extensions.osc3008-context" ||
    featureId === "extensions.osc440-audio" ||
    featureId === "extensions.osc666-termprop" ||
    featureId === "extensions.osc710-font-normal"
  ) {
    return subjectKind === "lib" ? "lib-no-readback" : "no-readback-surface"
  }
  if (subjectKind === "lib") {
    if (featureId === "device.term-features") return "lib-no-child-env"
    if (featureId === "device.xtwinops-14") return "lib-no-window-pixels"
    if (featureId === "device.primary-da" || featureId === "extensions.sixel-da1") return "lib-delegates-da1"
    if (featureId.startsWith("sgr.")) return "lib-no-cell-attr"
    if (featureId.includes("osc52")) return "lib-no-clipboard"
    if (featureId.includes("notif")) return "lib-no-notifications"
    if (featureId.startsWith("input.") || featureId === "extensions.clipboard-paste") return "lib-no-input-encoder"
    return "lib-no-readback"
  }
  return undefined
}

function appLogExpectedWords(featureId: string, who: string, sentCommands: readonly string[]): string {
  if (featureId === "extensions.osc440-audio") return `${who} plays the sound; no log line`
  if (featureId === "extensions.osc555-flash") return `${who} flashes the screen; no log line`
  if (featureId === "extensions.osc176-app-id") return `${who} sets the app ID; no log line`
  if (featureId === "extensions.osc666-termprop") return `${who} records the terminal property; no log line`
  if (featureId === "extensions.osc710-font-normal") return `${who} changes the font; no log line`
  if (featureId === "extensions.osc3008-context") return `${who} records the shell context; no log line`
  if (featureId === "extensions.osc-633-vscode" || featureId.startsWith("extensions.osc633-")) {
    return `${who} records the shell mark; no log line`
  }
  if (featureId === "extensions.semantic-prompts" || featureId.startsWith("extensions.osc133-")) {
    return `${who} records the prompt mark; no log line`
  }
  if (featureId === "extensions.osc9-progress") return `${who} updates the progress bar; no log line`
  if (featureId.includes("reset-pointer") || featureId.includes("reset-highlight")) {
    return `${who} resets the color; no log line`
  }
  if (featureId.includes("notif")) return `${who} handles the notification; no log line`
  const osc = oscCodeForFeature(featureId, sentCommands)
  return osc ? `${who} applies OSC ${osc}; no log line` : `${who} applies this command; no log line`
}

function expectedReplyForProbe(opts: {
  featureId: string
  featureName: string
  sawDecrqm: boolean
  decrqmMode?: string
  saveRestore: boolean
  savedCupPos?: string
  sentCommands: readonly string[]
  queryCommands: readonly string[]
  assertionType?: string
  /** The probe's own criterion, read when Expected can name the exact byte or key. */
  criterion?: string
  trimCode: (code: string) => { code: string; fullCode?: string }
}): CardExpectedRow {
  const {
    featureId,
    sawDecrqm,
    decrqmMode,
    saveRestore,
    savedCupPos,
    sentCommands,
    queryCommands,
    assertionType,
    criterion,
    trimCode,
  } = opts
  const apply = (rawCode: string, words: string): CardExpectedRow => {
    const t = trimCode(rawCode)
    return { code: t.code, ...(t.fullCode ? { fullCode: t.fullCode } : {}), words }
  }

  if (assertionType === "input_bytes") {
    if (featureId.includes("paste")) return apply("ESC [ 200~ … ESC [ 201~", "Paste wrapped in the markers")
    if (featureId.includes("focus")) return apply("ESC [ O  ESC [ I", "Focus out / focus in events")
    if (featureId === "input.pixel-mouse") return apply("ESC [ <0;<x>;<y> M", "Mouse position in pixels")
    if (featureId === "input.button-event-mouse") return apply("ESC [ <32;… M", "Mouse drag motion report")
    if (featureId === "input.kitty-click-events") return apply("ESC [ <0;… M", "Prompt click report")
    if (featureId === "input.urxvt-mouse") return apply("ESC [ 32;… M", "urxvt decimal mouse report")
    if (featureId === "input.x10-mouse") return apply("ESC [ M <bxy>", "Legacy X10 3-byte mouse report")
    if (featureId === "modes.utf8-mouse-1005") return apply("ESC [ M <utf8>", "UTF-8 encoded mouse coordinates")
    if (featureId === "modes.alt-scroll-1007") {
      // One result: the wheel sends the arrow-up key in this terminal's cursor-key encoding.
      const form = /\bas (SS3|CSI) A\b/i.exec(criterion ?? "")?.[1]?.toUpperCase()
      const code = form === "SS3" ? "ESC O A" : "ESC [ A"
      return apply(code, "Wheel up sends the arrow-up key")
    }
    if (featureId === "modes.application-cursor") return apply("ESC O A", "Arrow up comes back as ESC O A")
    if (featureId === "modes.application-keypad") return apply("ESC O …", "Application keypad sequence")
    if (featureId === "reset.soft") return apply("ESC [ A", "Normal arrow key after soft reset")
    if (featureId.includes("mouse") || featureId.includes("click") || featureId.includes("wheel")) {
      return apply("ESC [ <… M", "Mouse coordinates escape sequence")
    }
    if (featureId.includes("modify-other-keys")) return apply("ESC [ 27;… ~", "Modified key sequence")
    if (featureId === "input.xtest-key") {
      const key = /\bctrl\+([a-z])\b/i.exec(criterion ?? "")?.[1]
      if (key) {
        const byte = 0x01 + (key.toLowerCase().charCodeAt(0) - 97)
        const named = formatControlBytes(String.fromCharCode(byte))
        return apply(
          named,
          `Ctrl+${key.toUpperCase()} arrives as one byte: ${named} (0x${byte.toString(16).padStart(2, "0")})`,
        )
      }
    }
    return apply("ESC [ …", "Expected key escape sequence")
  }
  if (sawDecrqm) {
    const m = decrqmMode ?? "N"
    return apply(`ESC [ ?${m};… $ y`, "The terminal answers the mode question")
  }
  if (queryCommands.some((q) => /^\x1bP\$q/.test(q))) {
    if (featureId.startsWith("sgr.")) {
      const sgr = sgrExpectedStyleName(featureId, sentCommands)
      return apply(sgr.code ? `ESC P 1 $ r ${sgr.code} m …` : "ESC P 1 $ r … m ESC \\", `“Style: ${sgr.label}”`)
    }
    return apply("ESC P 1 $ r … ESC \\", "Current setting reported")
  }
  if (saveRestore) {
    const pos = savedCupPos ?? "3;5"
    return apply(`ESC [ ${pos} R`, `“At ${pos}”`)
  }
  if (queryCommands.some((q) => q === "\x1b[6n")) {
    return apply("ESC [ <row>;<col> R", "Expected cursor position")
  }
  if (queryCommands.some((q) => q === "\x1b[5n") || featureId === "device.status-report") {
    return apply("ESC [ 0 n", "“Ready”")
  }
  if (queryCommands.some((q) => q === "\x1b[?996n") || featureId === "device.dsr-996-color-scheme") {
    return apply("ESC [ ?997;1|2 n", "“Dark theme” or “Light theme”")
  }
  if (queryCommands.some((q) => /^\x1b\[>0?q$/.test(q)) || featureId === "device.xtversion") {
    return apply("ESC P > | <name> ESC \\", "Terminal name and version")
  }
  if (queryCommands.some((q) => /^\x1b\[>0?c$/.test(q)) || featureId === "device.secondary-da") {
    return apply("ESC [ >… c", "Secondary terminal ID")
  }
  if (queryCommands.some((q) => /^\x1b\[=0?c$/.test(q))) {
    return apply("ESC P ! | … ESC \\", "Tertiary terminal ID")
  }
  if (isDa1Feature(featureId)) {
    return apply("ESC [ ?… c", "Primary terminal ID")
  }
  if (queryCommands.some((q) => q === "\x1b[?u") || featureId.includes("kitty-keyboard")) {
    return apply("ESC [ ?<flags> u", "Active keyboard flags")
  }
  if (queryCommands.some((q) => /^\x1b_G/.test(q)) || featureId === "extensions.kitty-graphics") {
    return apply("ESC _ G … ;OK ESC \\", "“OK” acknowledgement")
  }
  if (queryCommands.some((q) => /^\x1bP\+q/.test(q))) {
    return apply("ESC P 1 + r … ESC \\", "Capability value reported")
  }
  if (queryCommands.some((q) => /^\x1bP\+Q/.test(q))) {
    return apply("ESC P 1 + R … ESC \\", "Resource value reported")
  }
  if (queryCommands.some((q) => /^\x1b\[[0-9;]*\*y$/.test(q))) {
    return apply("ESC P … ! ~ <hex> ESC \\", "Rectangle checksum")
  }
  if (queryCommands.some((q) => /^\x1b\[\?2;1;0S$/.test(q))) {
    return apply("ESC [ ?2;0;<w>;<h> S", "Sixel pixel dimensions")
  }
  if (queryCommands.some((q) => /^\x1b\[#R$/.test(q)) || featureId === "device.xtreportcolors") {
    return apply("ESC [ ?<n>;<max> # Q", "Color stack depth")
  }
  const winopQ = queryCommands.find((q) => /^\x1b\[(14|16|18)(?:;\d+)*t$/.exec(q))
  if (winopQ) {
    const m = /^\x1b\[(14|16|18)/.exec(winopQ)!
    if (m[1] === "14") return apply("ESC [ 4;<h>;<w> t", "Window size in pixels")
    if (m[1] === "16") return apply("ESC [ 6;<h>;<w> t", "Cell size in pixels")
    return apply("ESC [ 8;<rows>;<cols> t", "Terminal grid size")
  }
  const oscQ =
    queryCommands.find((q) => /^\x1b\](\d+)(?:;|\x07|\x1b\\)/.test(q)) ??
    sentCommands.find((s) => /^\x1b\](\d+)(?:;|\x07|\x1b\\)/.test(s))
  if (oscQ) {
    const m = /^\x1b\](\d+)(?:;|\x07|\x1b\\)/.exec(oscQ)
    const code = m?.[1]
    if (code === "776" || featureId === "extensions.osc776-cell-size") {
      return apply("ESC ]776;<w>;<h> BEL", "Cell width and height")
    }
    if (code && /^(?:4|5|10|11|12|13|14|15|16|17|18|19|21)$/.test(code)) {
      return apply(`ESC ]${code};rgb:… BEL`, "Current RGB color")
    }
    if (code === "22") return apply("ESC ]22;<shape> BEL", "Current pointer shape")
    if (code === "52") return apply("ESC ]52;c;<data> BEL", "Clipboard text returned")
    if (code === "99") return apply("ESC ]99;… BEL", "Notification capabilities")
    if (code === "1337") return apply("ESC ]1337;… BEL", "iTerm2 reply value")
    if (code === "7501" || featureId === "extensions.osc7501-query") {
      return apply("ESC ]7501;?… ESC \\", "Program status capabilities (OSC 7501)")
    }
    if (code) return apply(`ESC ]${code};… BEL`, `OSC ${code} reply`)
  }
  return apply("ESC …", "Matching reply sequence")
}

type PartWords = { expected: string; received: (status: string, evidence: string) => string }
const RETENTION_WORDS: PartWords = {
  expected: "Opening the alternate screen again with ?47 shows what was drawn there before.",
  received: (status, evidence) =>
    status === "supported"
      ? "The old text is still there, as expected."
      : /the same as when the command is ignored/i.test(evidence)
        ? "The screen is empty: the old text wasn't kept."
        : "The old text is no longer there.",
}
const PART_WORDS: Readonly<Record<string, PartWords>> = {
  "modes.altscreen-1047 clear-on-exit": {
    expected: "Leaving ?1047 clears the alternate screen, so opening it again with ?47 shows it empty.",
    received: (status) =>
      status === "supported"
        ? "The screen is empty, as expected."
        : "The old text is still there: leaving didn't clear the screen.",
  },
  "modes.altscreen-1047 retention": RETENTION_WORDS,
  "modes.altscreen-47 retention": RETENTION_WORDS,
}

function expectedNonReplyWords(opts: {
  featureId: string
  featureName: string
  shortSubjectName?: string
  assertionType?: string
  subjectKind?: string
  isScreen: boolean
  isAppLog: boolean
  expectedSentence?: string
  /** The probe's own criterion (the first assertion's expected text), read when no feature sentence fits. */
  criterion?: string
  sentCommands: readonly string[]
}): string {
  const {
    featureId,
    featureName,
    shortSubjectName,
    assertionType,
    subjectKind,
    isScreen,
    isAppLog,
    expectedSentence,
    sentCommands,
  } = opts
  if (isAppLog) {
    return appLogExpectedWords(featureId, shortWhoForVerdict(shortSubjectName), sentCommands)
  }
  if (assertionType === "process_environment") return `${environmentRead(featureId).variable} environment variable set`
  if (assertionType === "clipboard" || featureId.includes("osc52")) return "Clipboard holds the test text"
  if (assertionType === "notification" || featureId.includes("notif")) {
    return "A desktop notification arrives"
  }
  if (subjectKind === "lib") {
    if (featureId.startsWith("sgr.")) {
      const sgr = sgrExpectedStyleName(featureId, sentCommands)
      return `The cell has ${sgr.label}`
    }
    const clean = sanitizeCardText(expectedSentence)
    return clean && !isMethodDescription(clean) && clean.length <= 95 ? clean : `The library records ${featureName}`
  }
  if (featureId === "extensions.osc7-cwd") return "Working folder updated to test path"
  if (featureId === "device.xtwinops-22" || featureId === "device.xtwinops-23") {
    return "Saved window title pushed and restored"
  }
  if (featureId.includes("title") || featureId.includes("icon")) return "Window title updated to test text"
  if (isScreen) {
    if (featureId === "charsets.dec-line-drawing" || featureId === "charsets.dec-special") {
      return "Line-drawing glyphs: ┘┐┌└─│"
    }
    if (featureId === "charsets.g0-g1-switching") return "Switched charset glyphs on screen"
    if (featureId === "charsets.utf8") return "UTF-8 characters rendered cleanly"
    if (featureId === "sgr.overline") return "Line drawn above the text"
    if (featureId === "sgr.blink") return "Text blinks on and off"
    if (featureId === "modes.decsscls") return "Red marker still moving at the first check"
    if (featureId === "sgr.bold") return "Text drawn bold"
    if (featureId === "sgr.faint") return "Text drawn dimmer"
    if (featureId === "sgr.italic") return "Text drawn italic"
    if (featureId === "sgr.strikethrough") return "Line drawn through the text"
    if (featureId === "sgr.inverse") return "Foreground and background swapped"
    if (featureId === "sgr.hidden") return "Text hidden on screen"
    if (featureId.startsWith("sgr.underline")) return "Styled underline drawn under text"
    if (featureId.startsWith("sgr.fg.") || featureId.startsWith("sgr.bg.")) return "Requested color drawn on screen"
    if (
      featureId === "extensions.iterm2-images" ||
      featureId === "extensions.kitty-graphics" ||
      featureId === "extensions.sixel"
    ) {
      return "Test image drawn inside the cell"
    }
    const clean = sanitizeCardText(expectedSentence)
    if (clean && !isMethodDescription(clean) && clean.length <= 110) return clean
    return screenCriterionWords(opts.criterion) ?? `The screen matches this run's expected frame for ${featureName}`
  }
  const clean = sanitizeCardText(expectedSentence)
  return clean && !isMethodDescription(clean) && clean.length <= 110 ? clean : `Terminal applies ${featureName}`
}

const PROBE_JARGON_RE =
  /\b(?:qualified|same-run|controls?|fixtures?|calibration|calibrated|fences?|sentinels?|owned|exposed|flank|declared-width|projection|arm|nonce)\b/i

/** The probe's criterion sentence when it reads as plain words (no JSON, escapes or feature-id prefix). */
function plainAssertionSentence(text: string | undefined): string | undefined {
  if (!text) return undefined
  const clean = text
    .replace(/^[a-z0-9]+(?:\.[a-z0-9-]+)+:\s*/i, "")
    .replace(/^complete\s+/i, "")
    .replace(/\.$/, "")
    .trim()
  if (!clean || clean.length > 110 || /^\d+$/.test(clean) || /[{}\\]|\\u|\bu001b\b/.test(clean)) return undefined
  // Probe-author words (controls, fixtures, calibration, qualified setup) are not reader words (#38777 item 7).
  if (PROBE_JARGON_RE.test(clean)) return undefined
  return capitalizeFirst(clean)
}

const CPR_FORMAT_CODE = "ESC [ <row>;<col> R"

/**
 * What a screen check compares, in reader words (#38790, @cpo/term e5905ee6): the probe's plain criterion first, then
 * the cell region it compares with this run's expected frame, e.g. "Bold off, other attributes kept (rows 1–3,
 * columns 1–6 match this run's expected frame)". The region alone when the criterion has no plain words. Undefined
 * when the criterion names neither, so the caller keeps its own sentence.
 */
function screenCriterionWords(text: string | undefined): string | undefined {
  if (!text) return undefined
  const box =
    /cell-aligned region \{"top":(\d+),"left":(\d+),"bottom":(\d+),"right":(\d+)\} equals the same-run expected frame/.exec(
      text,
    )
  const span = (noun: string, from: string, to: string) => (from === to ? `${noun} ${from}` : `${noun}s ${from}–${to}`)
  const [, top = "", left = "", bottom = "", right = ""] = box ?? []
  const region = box
    ? `${span("row", top, bottom)}, ${span("column", left, right)} match this run's expected frame`
    : undefined
  const lastClause = text.includes(": ") ? text.slice(text.lastIndexOf(": ") + 2) : undefined
  const words = /\breturns the crop to (?:its |the )?(?:immutable )?initial rendition\b/i.test(text)
    ? "The text looks as it did before any style was set"
    : (plainAssertionSentence(text) ?? plainAssertionSentence(lastClause))
  if (words && region) return `${words} (${region})`
  return words ?? (region ? capitalizeFirst(region) : undefined)
}

/**
 * The step words for text a no-command text feature writes as its test (#38790, @cpo/term de466ce4): labelled
 * "Text written", with code points for anything past printable ASCII, e.g. "Text written: e + U+0301".
 */
function textWrittenWords(text: string): string {
  const pieces: string[] = []
  let ascii = ""
  for (const ch of text) {
    const cp = ch.codePointAt(0) ?? 0
    if (cp >= 0x20 && cp < 0x7f) {
      ascii += ch
      continue
    }
    if (ascii) pieces.push(ascii)
    ascii = ""
    pieces.push(`U+${cp.toString(16).toUpperCase().padStart(4, "0")}`)
  }
  if (ascii) pieces.push(ascii)
  if (pieces.some((p) => p.startsWith("U+"))) return `Text written: ${pieces.join(" + ")}`
  const repeated = /^(.)\1{3,}$/.exec(text)
  if (repeated) return `Text written: “${repeated[1]}” ×${text.length}`
  return text.length > 24
    ? `Text written: “${text.slice(0, 24)}…”, ${text.length} characters`
    : `Text written: “${text}”`
}

const COLUMN_COUNT_WORDS: Readonly<Record<string, number>> = { one: 1, two: 2, three: 3, four: 4 }

/**
 * A cursor check decided by a move rather than a fixed cell (#38818): the sample takes N columns on the same row, or
 * reverse wrap lands on the last column of the row above. EXPECTED names that move, never the bare reply format.
 * Undefined when the criterion names no relative move.
 */
function relativeCursorExpectation(text: string): { code: string; words: string } | undefined {
  const width =
    /\b(?:occupies|advances)\s+(one|two|three|four|\d+)\s+columns?\b/i.exec(text)?.[1] ??
    /^\s*(\d+)\s*$/.exec(text)?.[1]
  if (width) {
    const n = COLUMN_COUNT_WORDS[width.toLowerCase()] ?? Number(width)
    const columns = `${n} column${n === 1 ? "" : "s"}`
    return { code: `ESC [ row;col+${n} R`, words: `The cursor moves ${columns} right, on the same row` }
  }
  const wrap = /\bto the last column of row (\d+)\b/i.exec(text)?.[1]
  if (wrap) return { code: `ESC [ ${wrap};<last column> R`, words: `Back to the last column of row ${wrap}` }
  return undefined
}

/**
 * EXPECTED names the value that decides the row, not a reply format (#38777): the cursor target a position check
 * waits for, the DA1 attribute or keyboard flag the probe looks for, the color a reset must bring back. Read from the
 * probe's own assertion; when the assertion names no value, the base format row stands.
 */
function decidingReplyExpectation(opts: {
  featureId: string
  base: CardExpectedRow
  assertions?: readonly TraceAssertion[]
  status: "supported" | "unsupported"
  replies: ReadonlyArray<{ raw: string; code: string; words: string }>
  decisive?: ReadonlyArray<{ raw: string; code: string; words: string }>
  decidingReply?: string
  trimCode: (code: string) => { code: string; fullCode?: string }
}): CardExpectedRow {
  const { featureId, base, assertions, status, replies, decisive, decidingReply, trimCode } = opts
  const text = assertions?.find((a) => a.expected)?.expected
  if (!text) return base
  const apply = (rawCode: string, words: string): CardExpectedRow => {
    const t = trimCode(rawCode)
    return { code: t.code, ...(t.fullCode ? { fullCode: t.fullCode } : {}), words }
  }
  const target =
    /\bcursor row=(\d+), col=(\d+)(\s*\(0-based\))?/.exec(text) ??
    /\b(?:returns to|clamps to(?: measured)?)\s+(\d+);(\d+)\b()/.exec(text) ??
    (base.code === CPR_FORMAT_CODE
      ? (/\b(?:to|at)\s+(\d+);(\d+)\b()/.exec(text) ?? /\brow (\d+), col(?:umn)? (\d+)\b()/i.exec(text))
      : null)
  if (target) {
    const shift = target[3] ? 1 : 0
    const pos = `${Number(target[1]) + shift};${Number(target[2]) + shift}`
    return apply(`ESC [ ${pos} R`, `“At ${pos}”`)
  }
  const attribute = /\badvertises (?:(\w+) )?attribute (\d+)/i.exec(text)
  if (attribute) {
    const name = attribute[1] ? ` (${attribute[1]})` : ""
    return apply(`ESC [ ?…;${attribute[2]};… c`, `Terminal ID lists attribute ${attribute[2]}${name}`)
  }
  const mask = /\bflags include mask (\d+)/i.exec(text)
  if (mask) return apply(`ESC [ ?… u`, `Keyboard flags include ${mask[1]}`)
  const firstColor = replies.find((r) => /rgb:/i.test(r.raw))
  if (/\brestores the prior OSC \d+ colou?r/i.test(text) && firstColor) {
    return apply(firstColor.code, `Back to the color before the change (${firstColor.words})`)
  }
  const initial = /\bOSC (\d+) reports the initial ([0-9a-f]+\/[0-9a-f]+\/[0-9a-f]+)/i.exec(text)
  if (initial) return apply(`ESC ]${initial[1]};rgb:${initial[2]} BEL`, `Initial color rgb:${initial[2]}`)
  const restored = /\b(rgb:[0-9a-f]+\/[0-9a-f]+\/[0-9a-f]+) is restored\b/i.exec(text)
  if (restored && base.code) return { ...base, words: `${restored[1]} restored` }
  const pointer = /\bpointer query reports (\w+) after\b/i.exec(text)
  if (pointer) return { ...base, words: `The pointer shape reads back as “${pointer[1]}”` }
  if (featureId === "modes.auto-wrap" && status === "supported") {
    const at = typeof decidingReply === "string" ? /^\x1b\[(\d+);(\d+)R$/.exec(decidingReply) : null
    if (at) return apply(formatControlBytes(decidingReply!), `The text continues on row ${at[1]}: At ${at[1]};${at[2]}`)
  }
  const modeReply = [...replies]
    .reverse()
    .map((r) => ({ r, m: /^\x1b\[(\??)(\d+);(\d+)\$y/.exec(r.raw) }))
    .find((x) => x.m !== null && (featureId !== "modes.auto-wrap" || base.code === "ESC [ ?7;… $ y"))
  if (modeReply?.m) {
    const value = modeValueWords(modeReply.m[3]!)
    if (value) {
      if (featureId === "device.decrpm") {
        const mode = modeReply.m[2]
        return apply(`ESC [ ?${mode};… $ y`, `An answer for mode ${mode}: on or off`)
      }
      if (status !== "supported") {
        const demanded = plainAssertionSentence(text)
        if (demanded) return apply(`ESC [ ?${modeReply.m[2]};… $ y`, demanded)
      }
      return apply(
        `ESC [ ?${modeReply.m[2]};${modeReply.m[3]} $ y`,
        `The reply says mode ${modeReply.m[2]} is ${value}`,
      )
    }
  }
  if (base.code === CPR_FORMAT_CODE) {
    const sentence = plainAssertionSentence(text)
    // A pass is decided by the last position read; on a fail only the probe's criterion says what was wanted.
    const cprReplies = (decisive && decisive.length > 0 ? decisive : replies).filter((r) =>
      /^\x1b\[\d+;\d+R$/.test(r.raw),
    )
    const decisiveCpr = cprReplies[cprReplies.length - 1]
    const rowOnly = /\b(?:cursor row|to row) (\d+)\b/i.exec(text)?.[1]
    const colOnly = /\bcursor column (\d+)\b/i.exec(text)?.[1]
    if (rowOnly || colOnly) {
      return apply(`ESC [ ${rowOnly ?? "…"};${colOnly ?? "…"} R`, sentence ?? base.words)
    }
    if (status === "supported" && decisiveCpr) {
      return apply(decisiveCpr.code, sentence ?? `“${decisiveCpr.words.replace(/[“”]/g, "")}”`)
    }
    const relative = relativeCursorExpectation(text)
    if (relative) return apply(relative.code, sentence ?? relative.words)
    if (sentence) return { ...base, words: sentence }
  }
  // A reply whose value is free (any pixel size, any version string): the probe's own criterion names what decides it.
  if (base.code && /<[a-z]/i.test(base.code)) {
    const sentence = plainAssertionSentence(text)
    if (sentence) return { ...base, words: sentence }
  }
  return base
}

function buildStyle5Verdict(opts: {
  status: "supported" | "unsupported"
  featureId: string
  shortSubjectName?: string
  subjectKind?: string
  assertionType?: string
  sawDecrqm: boolean
  decrqmAnswered?: boolean
  saveRestore: boolean
  isScreen: boolean
  isAppLog: boolean
  hasEndMarkerProof: boolean
  hadNullQuery: boolean
  replyCount: number
  sentCommands: readonly string[]
}): CardVerdict {
  const {
    status,
    featureId,
    shortSubjectName,
    subjectKind,
    assertionType,
    sawDecrqm,
    decrqmAnswered,
    saveRestore,
    isScreen,
    isAppLog,
    hasEndMarkerProof,
    hadNullQuery,
    replyCount,
    sentCommands,
  } = opts
  const ok = status === "supported"
  const tone: "ok" | "no" = ok ? "ok" : "no"
  const who = shortWhoForVerdict(shortSubjectName)

  const make = (text: string): CardVerdict =>
    text.trim() ? { tone, text } : { tone, text: ok ? "Feature worked as expected" : "Feature did not work" }

  if (isAppLog) {
    const osc = oscCodeForFeature(featureId, sentCommands)
    if (osc) return make(ok ? `${who} handled OSC ${osc}` : `${who} ignored OSC ${osc}`)
    return make(ok ? `${who} handled this command` : `${who} ignored this command`)
  }
  if (subjectKind === "lib") {
    return make(ok ? "The library stored what we expected." : "The library did not store what the test expected.")
  }
  if (assertionType === "process_environment") {
    return make(ok ? "Variable was set" : "Not set")
  }
  if (assertionType === "clipboard") {
    return make(ok ? "Clipboard received the text" : "Clipboard did not change")
  }
  if (assertionType === "notification") {
    return make(ok ? "The notification appeared." : "No notification appeared.")
  }
  if (assertionType === "input_bytes") {
    if (featureId.includes("paste")) {
      return make(ok ? "Paste wrapped in markers" : "Paste arrived without markers")
    }
    if (featureId === "input.pixel-mouse") {
      return make(ok ? "Mouse sent pixel coordinates" : "Sent cell coords, not pixels")
    }
    return make(ok ? "Terminal sent expected input" : "Expected input not sent")
  }
  if (sawDecrqm && !isScreen) {
    if (ok) return make(`${who} knows this mode`)
    return decrqmAnswered
      ? make(`${who} does not know this mode`)
      : { tone, text: `${who} did not answer the question about this mode.` }
  }
  if (saveRestore) {
    return make(ok ? "Cursor returned to spot" : "Cursor did not return")
  }
  if (isScreen) {
    if (featureId === "sgr.overline") return make(ok ? "Overline drawn as expected" : "Overline didn’t stick")
    if (featureId === "sgr.bold") return make(ok ? "Bold drawn as expected" : "Text stayed plain weight")
    if (featureId === "sgr.faint") return make(ok ? "Faint text drawn dimmer" : "Text did not dim")
    if (featureId === "sgr.italic") return make(ok ? "Italic drawn as expected" : "Text stayed upright plain")
    if (featureId === "sgr.strikethrough") return make(ok ? "Strikethrough drawn as expected" : "No line through text")
    if (featureId === "sgr.inverse") return make(ok ? "Colors swapped as expected" : "Colors did not swap")
    if (featureId === "sgr.hidden") return make(ok ? "Text hidden on screen" : "Text remained visible onscreen")
    if (featureId.startsWith("sgr.underline")) {
      return make(ok ? "Underline drawn as expected" : "Underline did not match")
    }
    if (featureId.startsWith("sgr.fg.") || featureId.startsWith("sgr.bg.")) {
      return make(ok ? "Color drawn as expected" : "Color did not change")
    }
    if (
      featureId === "extensions.iterm2-images" ||
      featureId === "extensions.kitty-graphics" ||
      featureId === "extensions.sixel"
    ) {
      return make(ok ? "Image appeared on screen" : "No image was drawn")
    }
    return make(ok ? "Screen matched expected output" : "Screen did not match")
  }
  if (!ok && (hasEndMarkerProof || (hadNullQuery && replyCount === 0))) {
    return make(hasEndMarkerProof ? "Terminal ignored this query" : "No reply came back")
  }
  if (featureId === "extensions.osc7-cwd") {
    return make(ok ? "Working folder was updated" : "Working folder stayed unchanged")
  }
  if (featureId.includes("title") || featureId === "device.xtwinops-22" || featureId === "device.xtwinops-23") {
    return make(ok ? "Window title was updated" : "Window title stayed unchanged")
  }
  if (replyCount > 0) {
    return make(ok ? "Terminal sent expected reply" : "Reply did not match")
  }
  return make(ok ? "Feature worked as expected" : "Feature did not work")
}

/**
 * A query that only asks (a mode, style, position, size or ID read), as opposed to a command that does something and
 * is acknowledged (a Kitty graphics transmit with an OK reply). Every question explainer starts with "Ask".
 */
function isQuestionWords(words: string): boolean {
  return /^Ask\b/.test(words) || words === "Read the clipboard"
}

/** Bare line plumbing (CR, LF, tab, backspace runs): never the command under test when escape commands are sent. */
function isLinePlumbing(raw: string): boolean {
  return /^(?:[\r\n]+|\t+|\x08+)$/.test(raw)
}

interface NoiseRow {
  readonly code: string
  readonly words: string
  readonly raw: string
  readonly underTest: boolean
  readonly isQuery?: boolean
}

/** The step list omits bare line plumbing; the card says so only when it did. */
const STEPS_PLUMBING_NOTE = "Line breaks and tabs between the steps aren’t listed."

/** Rows a card of this size can drop because they say nothing: bare CR/LF/tab/backspace plumbing. */
function dropNoiseRows<T extends NoiseRow>(rows: readonly T[], dropPlumbing: boolean): T[] {
  return dropPlumbing ? rows.filter((r) => r.underTest || !isLinePlumbing(r.raw)) : [...rows]
}

/** A write that only resets or restores state: a style reset, clear, mode restore or keypad restore. */
function isTeardownWrite(raw: string): boolean {
  return (
    isResetOrClearCommand(raw) ||
    /^\x1b\[\??\d+(?:;\d+)*l$/.test(raw) ||
    /^\x1b\[[0-3]?J$/.test(raw) ||
    raw === "\x1b>" ||
    raw === "\x1b[r"
  )
}

/** Mode restores an input probe sends to clean up: DECRST of a tested mode, modifyOtherKeys off, DECKPNM `ESC >`. */
function isInputBytesTeardownWrite(seq: string): boolean {
  return /^(?:\x1b\[\?(?:1000|1002|1003|1004|1005|1006|1007|1015|1016|2004|1)l|\x1b\[>4;0m|\x1b>)+$/.test(seq)
}

function primaryInputEnablePattern(featureId: string): RegExp | undefined {
  if (featureId === "input.pixel-mouse") return /\x1b\[\?1016h/
  if (featureId.includes("paste")) return /\x1b\[\?2004h/
  if (featureId === "input.button-event-mouse") return /\x1b\[\?1002h/
  if (featureId === "input.kitty-click-events") return /click_events=1/
  if (featureId === "input.modify-other-keys") return /\x1b\[>4;2m/
  if (featureId === "input.modify-other-keys-3") return /\x1b\[>4;3m/
  if (featureId === "input.urxvt-mouse") return /\x1b\[\?1015h/
  if (featureId === "modes.mouse-all") return /\x1b\[\?1003h/
  if (featureId === "modes.mouse-sgr") return /\x1b\[\?1006h/
  if (featureId === "modes.mouse-tracking") return /\x1b\[\?1000h/
  if (featureId === "modes.utf8-mouse-1005") return /\x1b\[\?1005h/
  if (featureId === "modes.alt-scroll-1007") return /\x1b\[\?1007h/
  if (featureId === "modes.focus-tracking") return /\x1b\[\?1004h/
  if (featureId === "modes.application-keypad") return /\x1b=/
  if (featureId === "reset.soft") return /\x1b\[!p/
  return undefined
}

function buildInputBytesModel(opts: {
  status: "supported" | "unsupported"
  featureId: string
  featureName: string
  shortSubjectName?: string
  declaredSequence?: string
  exchange?: ExchangeInput
  trimCode: (code: string) => { code: string; fullCode?: string }
}): {
  steps: CardStepRow[]
  expected: CardExpectedRow
  received: CardReceivedRow
  verdict: CardVerdict
  readouts: CardReadoutRow[]
} {
  const { status, featureId, featureName, shortSubjectName, declaredSequence, exchange, trimCode } = opts
  const ok = status === "supported"
  const tone: "ok" | "no" = ok ? "ok" : "no"
  const events: Array<{ kind: "write" | "query"; sequence: string; match?: string[] | null; reason?: string }> = []
  if (exchange?.events && exchange.events.length > 0) {
    for (const ev of exchange.events) {
      if (ev.kind === "write" || ev.kind === "query") {
        events.push({ kind: ev.kind, sequence: ev.sequence ?? "", match: ev.match, reason: ev.reason })
      }
    }
  } else if (exchange) {
    for (const w of exchange.writes ?? []) events.push({ kind: "write", sequence: w })
    for (const q of exchange.queries ?? []) {
      events.push({ kind: "query", sequence: q.sequence, match: q.match, reason: q.reason })
    }
  }

  const enableRe = primaryInputEnablePattern(featureId)
  let enableIdx = -1
  if (enableRe) {
    for (let i = 0; i < events.length; i++) {
      const ev = events[i]
      if (ev?.kind === "write" && enableRe.test(ev.sequence)) {
        enableIdx = i
        break
      }
    }
  }

  // Last empty-sequence input read index (everything after it is teardown/cleanup).
  let lastInputReadIdx = -1
  for (let i = 0; i < events.length; i++) {
    const ev = events[i]
    if (ev?.kind === "query" && ev.sequence === "") lastInputReadIdx = i
  }

  // Pick the decisive target input read: the first empty-sequence read after enabling the tested mode that
  // actually got bytes. A read that came back empty is the probe looking again (or the teardown check), never the
  // delivery the verdict rests on.
  let targetEvent: { kind: "query"; sequence: string; match?: string[] | null; reason?: string } | undefined
  if (enableIdx >= 0) {
    for (let i = enableIdx + 1; i < events.length; i++) {
      const ev = events[i]
      if (!ev || ev.kind !== "query" || ev.sequence !== "") continue
      const m0 = ev.match?.[0]
      if (typeof m0 !== "string" || m0.length === 0) continue
      // Skip a plain-"a" delivery control right after enable if another read follows (e.g., modify-other-keys).
      if (m0 === "a" && events.slice(i + 1).some((later) => later.kind === "query" && later.sequence === "")) {
        continue
      }
      targetEvent = ev as { kind: "query"; sequence: string; match?: string[] | null; reason?: string }
      break
    }
  }
  if (!targetEvent) {
    const emptyQueries = events.filter((e) => e.kind === "query" && e.sequence === "")
    const nonControl = emptyQueries.filter((e) => e.match?.[0] !== "a")
    targetEvent = (nonControl[nonControl.length - 1] ?? emptyQueries[emptyQueries.length - 1]) as
      | { kind: "query"; sequence: string; match?: string[] | null; reason?: string }
      | undefined
  }

  // Build concise steps: setup queries carry their own brief reply; skip teardown/cleanup writes.
  const builtSteps: Array<CardStepRow & { isPrimary: boolean }> = []
  const seenSetupQuery = new Set<string>()
  // The card always ends with the "Send test key press" row, so nothing sent after the decisive key press may be
  // listed: a restore or control phase shown above that row reads as if it went out first (#38757).
  const targetIdx = targetEvent ? events.indexOf(targetEvent) : -1
  const stopIdx = targetIdx >= 0 ? targetIdx : lastInputReadIdx >= 0 ? lastInputReadIdx : events.length - 1
  for (let i = 0; i <= stopIdx; i++) {
    const ev = events[i]
    if (!ev) continue
    if (ev.kind === "query") {
      if (!ev.sequence) continue
      const cmds = splitRawCommands(ev.sequence).filter((c) => !isDa1Fence(c.raw))
      const mainCmd = cmds[0]
      if (!mainCmd) continue
      if (seenSetupQuery.has(mainCmd.raw)) continue
      seenSetupQuery.add(mainCmd.raw)
      const trimmed = trimCode(formatControlBytes(mainCmd.raw))
      let words = explainSentCommand(mainCmd.raw, false, false).words
      if (typeof ev.match?.[0] === "string" && ev.match[0].length > 0) {
        const replyPart = splitRawCommands(ev.match[0], true).find((p) => !isDa1Reply(p.raw))
        if (replyPart) {
          const replyWords = replyPart.isText ? `“${replyPart.raw}”` : explainReplyCommand(replyPart.raw).words
          words = `${words} → ${replyWords}`
        }
      }
      builtSteps.push({
        num: builtSteps.length + 1,
        code: trimmed.code,
        ...(trimmed.fullCode ? { fullCode: trimmed.fullCode } : {}),
        setup: true,
        words,
        isPrimary: false,
      })
      continue
    }
    if (!ev.sequence) continue
    if (enableIdx >= 0 && i > enableIdx && isInputBytesTeardownWrite(ev.sequence)) continue
    if (enableIdx >= 0 && i < enableIdx && isInputBytesTeardownWrite(ev.sequence)) continue
    const isPrimary = enableIdx === i || (enableIdx < 0 && !isInputBytesTeardownWrite(ev.sequence))
    for (const cmd of splitRawCommands(ev.sequence)) {
      if (isDa1Fence(cmd.raw) || isResetOrClearCommand(cmd.raw) || cmd.raw === "\x1b[2K") continue
      if (cmd.isText && !isPrimary) continue
      if (/^\x1b\[\d+;\d+H$/.test(cmd.raw)) continue
      const rawCode = cmd.isText ? cmd.raw.trim() : formatControlBytes(cmd.raw)
      if (!rawCode) continue
      const trimmed = trimCode(rawCode)
      const words = explainSentCommand(cmd.raw, cmd.isText, false).words
      if (builtSteps.some((s) => s.code === trimmed.code && s.words === words)) continue
      builtSteps.push({
        num: builtSteps.length + 1,
        code: trimmed.code,
        ...(trimmed.fullCode ? { fullCode: trimmed.fullCode } : {}),
        ...(!isPrimary ? { setup: true } : {}),
        words,
        isPrimary,
      })
    }
  }

  const steps: CardStepRow[] = builtSteps.map((r, i) => ({
    num: i + 1,
    code: r.code,
    ...(r.fullCode ? { fullCode: r.fullCode } : {}),
    ...(r.setup ? { setup: true } : {}),
    words: r.words,
  }))
  if (steps.length === 0 && declaredSequence) {
    const seqTrim = trimCode(formatControlBytes(declaredSequence))
    steps.push({
      num: 1,
      code: seqTrim.code,
      ...(seqTrim.fullCode ? { fullCode: seqTrim.fullCode } : {}),
      words: `Send ${featureName} sequence`,
    })
  }
  steps.push({
    num: steps.length + 1,
    code: "",
    codeMuted: "no bytes",
    words: inputProbeActionWords(featureId, exchange?.assertions?.find((a) => a.expected)?.expected),
  })

  const expected = expectedReplyForProbe({
    featureId,
    featureName,
    sawDecrqm: false,
    saveRestore: false,
    sentCommands: [],
    queryCommands: [],
    assertionType: "input_bytes",
    criterion: exchange?.assertions?.find((a) => a.expected)?.expected,
    trimCode,
  })

  // Clean trailing plain-"a" delivery control from combined escape replies (e.g. "\x1b[<0;31;11M\x1b[<0;31;11ma").
  // A typed reply (plain text, a pasted nonce) is never the read a control-mode card compares; those cards keep the
  // delivery the probe's input read returned.
  const decidingRaw =
    typeof exchange?.decidingReply === "string" && exchange.decidingReply.startsWith("\x1b")
      ? exchange.decidingReply
      : undefined
  let rawReply =
    decidingRaw ??
    (typeof targetEvent?.match?.[0] === "string" && targetEvent.match[0].length > 0 ? targetEvent.match[0] : undefined)
  if (rawReply && rawReply.startsWith("\x1b") && rawReply.endsWith("a") && !rawReply.endsWith("\x1b[a")) {
    rawReply = rawReply.slice(0, -1)
  }

  let received: CardReceivedRow
  let customVerdict: string | undefined

  if (!rawReply) {
    received = {
      codeMuted: "nothing",
      words: featureId.includes("paste")
        ? "No pasted text received"
        : featureId.includes("mouse") || featureId.includes("click")
          ? "No mouse report sent"
          : "No input sequence received",
    }
    customVerdict = featureId.includes("mouse") || featureId.includes("click") ? "No report received" : "No input sent"
  } else if (featureId === "input.pixel-mouse") {
    const m = /\x1b\[<(\d+);(\d+);(\d+)([Mm])/.exec(rawReply)
    if (m && m[2] !== undefined && m[3] !== undefined) {
      const t = trimCode(formatControlBytes(m[0]))
      const x = m[2]
      const y = m[3]
      received = {
        code: t.code,
        ...(t.fullCode ? { fullCode: t.fullCode } : {}),
        words: ok ? `Position in pixels (${x},${y})` : `Position in cells (${x},${y}), not pixels`,
      }
      customVerdict = ok ? "Mouse sent pixel coordinates" : "Sent cell coords, not pixels"
    } else {
      const t = trimCode(formatControlBytes(rawReply))
      received = {
        code: t.code,
        ...(t.fullCode ? { fullCode: t.fullCode } : {}),
        words: explainReplyCommand(rawReply).words,
      }
    }
  } else if (featureId.includes("paste")) {
    const wrapped = rawReply.includes("\x1b[200~") && rawReply.includes("\x1b[201~")
    const formatted = formatControlBytes(rawReply).replace(/ESC \[ (20[01]) ~/g, "ESC [ $1~")
    const t = truncateCode(formatted, 31)
    received = {
      code: t.text,
      ...(t.truncated ? { fullCode: formatted } : {}),
      words: wrapped ? "Paste wrapped in the markers" : "Paste arrived without markers",
    }
    customVerdict = wrapped ? "Paste wrapped in markers" : "Paste arrived without markers"
  } else if (featureId === "input.button-event-mouse") {
    const m = /\x1b\[<(\d+);(\d+);(\d+)([Mm])/.exec(rawReply)
    if (m) {
      const t = trimCode(formatControlBytes(m[0]))
      const btn = Number(m[1])
      const isDrag = (btn & 32) !== 0
      received = {
        code: t.code,
        ...(t.fullCode ? { fullCode: t.fullCode } : {}),
        words: isDrag ? `Drag motion at ${m[2]};${m[3]}` : `Click at ${m[2]};${m[3]}, no drag motion`,
      }
      customVerdict = ok ? "Drag motion was reported" : "No drag motion reported"
    } else {
      const t = trimCode(formatControlBytes(rawReply))
      received = {
        code: t.code,
        ...(t.fullCode ? { fullCode: t.fullCode } : {}),
        words: explainReplyCommand(rawReply).words,
      }
    }
  } else if (featureId.includes("modify-other-keys")) {
    const t = trimCode(formatControlBytes(rawReply))
    const isMod = /^\x1b\[27;\d+;\d+~$/.test(rawReply)
    received = {
      code: t.code,
      ...(t.fullCode ? { fullCode: t.fullCode } : {}),
      words: isMod ? "Modified key sequence" : "Plain key, not modified sequence",
    }
    customVerdict = ok ? "Sent modified key sequence" : "Sent plain key instead"
  } else if (featureId === "modes.application-cursor") {
    // ESC O A is one key report: splitting the reply into commands leaves a bare "ESC O" and cuts the "A" off.
    const t = trimCode(formatControlBytes(rawReply).replace(/^ESC O(?=[A-Za-z])/, "ESC O "))
    received = {
      code: t.code,
      ...(t.fullCode ? { fullCode: t.fullCode } : {}),
      words: "Arrow key sequence",
    }
  } else {
    // Pick the first control reply token if multiple events concatenated (e.g. press + release). Focus tracking is
    // the exception: focus-out and focus-in are two different reports and the verdict rests on both.
    const parts = splitRawCommands(rawReply, true).filter((p) => !isDa1Reply(p.raw))
    const primaryPart = parts[0]
    // An arrow in application cursor mode is ESC O A; the splitter can read ESC O as one token and A as text.
    const displayRaw = /^\x1bO[ABCD]$/.test(rawReply) ? rawReply : primaryPart ? primaryPart.raw : rawReply
    if (featureId === "modes.focus-tracking" && parts.length > 1) {
      const joined = trimCode(formatControlBytes(parts.map((p) => p.raw).join("  ")))
      received = {
        code: joined.code,
        ...(joined.fullCode ? { fullCode: joined.fullCode } : {}),
        words: parts.map((p) => explainReplyCommand(p.raw).words).join(", "),
      }
      const focusVerdict: CardVerdict = { tone, text: ok ? "Focus out and in reported" : "Focus reports wrong" }
      const readout: CardReadoutRow = {
        label: "Terminal sent",
        text: received.words,
        code: received.code ?? "",
        ...(received.fullCode ? { fullCode: received.fullCode } : {}),
        mark: tone,
      }
      return { steps, expected, received, verdict: focusVerdict, readouts: [readout] }
    }
    const t = trimCode(formatControlBytes(displayRaw))
    let words: string
    if (/^\x1bO[ABCD]$/.test(displayRaw)) {
      // ESC O and its arrow letter are one key, not two tokens.
      words =
        featureId === "modes.alt-scroll-1007"
          ? `Arrow up: ESC O ${displayRaw[2]}`
          : `ESC O ${displayRaw[2]} (SS3 ${displayRaw[2]})`
    } else if (primaryPart?.isText) {
      words = `Plain text “${primaryPart.raw}”`
    } else if (/^\x1b\[M/.test(displayRaw) && featureId === "modes.utf8-mouse-1005") {
      words = ok ? "UTF-8 encoded mouse report" : "Byte-clamped mouse report"
    } else if (featureId === "reset.soft" && displayRaw === "\x1bOA") {
      words = "Still in application cursor mode"
      customVerdict = "Soft reset left mode on"
    } else if (featureId === "reset.soft" && displayRaw === "\x1b[A") {
      words = "Normal cursor arrow key"
      customVerdict = "Soft reset restored cursor mode"
    } else {
      words = capitalizeFirst(explainReplyCommand(displayRaw).words)
    }
    received = {
      code: /^\x1bO[ABCD]$/.test(displayRaw) ? `ESC O ${displayRaw[2]}` : t.code,
      ...(t.fullCode ? { fullCode: t.fullCode } : {}),
      words,
    }
  }

  if (!customVerdict && rawReply) {
    const named = received.words.replace(/^Plain text /, "text ")
    const shown = /^\x1bO[ABCD]$/.test(rawReply) ? `ESC O ${rawReply[2]}` : formatControlBytes(rawReply)
    if (featureId === "modes.alt-scroll-1007") {
      const asked = /\bas (SS3|CSI) A\b/i.exec(exchange?.assertions?.find((a) => a.expected)?.expected ?? "")?.[1]
      const askedBytes =
        asked?.toUpperCase() === "SS3" ? "ESC O A" : asked?.toUpperCase() === "CSI" ? "ESC [ A" : undefined
      customVerdict = ok
        ? "Turning the wheel up sent the arrow-up key."
        : askedBytes && askedBytes !== shown
          ? `The wheel sent the arrow-up key as ${shown}, not ${askedBytes}.`
          : `The wheel sent ${shown}, not the arrow key.`
    } else if (featureId === "input.xtest-key") {
      const key = /\bctrl\+([a-z])\b/i.exec(exchange?.assertions?.find((a) => a.expected)?.expected ?? "")?.[1]
      customVerdict = key
        ? ok
          ? `Ctrl+${key.toUpperCase()} arrived as ${received.code ?? named}.`
          : `The terminal sent ${named}.`
        : `The terminal sent ${named}.`
    } else {
      customVerdict = ok ? `The terminal sent ${named}.` : `The terminal sent ${named} instead.`
    }
  }

  let verdict: CardVerdict = customVerdict
    ? { tone, text: customVerdict }
    : buildStyle5Verdict({
        status,
        featureId,
        shortSubjectName,
        assertionType: "input_bytes",
        sawDecrqm: false,
        saveRestore: false,
        isScreen: false,
        isAppLog: false,
        hasEndMarkerProof: false,
        hadNullQuery: !rawReply,
        replyCount: rawReply ? 1 : 0,
        sentCommands: [],
      })
  if (verdict.text.trim().toLowerCase() === received.words.trim().toLowerCase()) {
    verdict = { tone: verdict.tone, text: ok ? "Matched expected" : "Did not match" }
  }

  const readout: CardReadoutRow = {
    label: "Terminal sent",
    text: received.words,
    code: received.code ?? "",
    ...(received.fullCode ? { fullCode: received.fullCode } : {}),
    ...(received.codeMuted ? { codeMuted: received.codeMuted } : {}),
    mark: tone,
  }
  return { steps, expected, received, verdict, readouts: [readout] }
}

const XTERM_BASE_COLORS = [
  "#000000",
  "#cd0000",
  "#00cd00",
  "#cdcd00",
  "#0000ee",
  "#cd00cd",
  "#00cdcd",
  "#e5e5e5",
  "#7f7f7f",
  "#ff0000",
  "#00ff00",
  "#ffff00",
  "#5c5cff",
  "#ff00ff",
  "#00ffff",
  "#ffffff",
] as const

function hexByte(n: number): string {
  return Math.max(0, Math.min(255, Math.round(n)))
    .toString(16)
    .padStart(2, "0")
}

/** xterm's 256-color palette entry as #rrggbb (16 base colors, the 6×6×6 cube, then 24 grays). */
function xterm256Hex(n: number): string | undefined {
  if (!Number.isInteger(n) || n < 0 || n > 255) return undefined
  if (n < 16) return XTERM_BASE_COLORS[n]
  if (n < 232) {
    const levels = [0, 95, 135, 175, 215, 255]
    const i = n - 16
    const level = (k: number) => hexByte(levels[k] ?? 0)
    return `#${level(Math.floor(i / 36))}${level(Math.floor(i / 6) % 6)}${level(i % 6)}`
  }
  const g = 8 + 10 * (n - 232)
  return `#${hexByte(g)}${hexByte(g)}${hexByte(g)}`
}

/**
 * The color one SGR command asks for (`ESC [ 41 m`, `ESC [ 38;5;67 m`, `ESC [ 48;2;0;255;128 m`, `ESC [ 49 m`), with
 * where it applies, in words and as CSS. Undefined for SGR commands that set no color.
 */
function sgrRequestedColor(
  params: string,
): { target: "text" | "background" | "underline"; name: string; hex?: string } | undefined {
  const parts = params.split(/[;:]/)
  const head = Number(parts[0])
  const targetOf = (selector: number) =>
    selector === 38 || selector === 39 ? "text" : selector === 48 || selector === 49 ? "background" : "underline"
  if (head === 39 || head === 49 || head === 59) return { target: targetOf(head), name: "default color" }
  if (head === 38 || head === 48 || head === 58) {
    const values = parts.slice(1).filter((p) => p !== "")
    if (values[0] === "5" && values[1] !== undefined) {
      const hex = xterm256Hex(Number(values[1]))
      return hex ? { target: targetOf(head), name: `palette color ${values[1]}`, hex } : undefined
    }
    if (values[0] === "2" && values.length >= 4) {
      const [r = Number.NaN, g = Number.NaN, b = Number.NaN] = values.slice(-3).map(Number)
      if (![r, g, b].every((v) => Number.isFinite(v))) return undefined
      return { target: targetOf(head), name: `rgb(${r}, ${g}, ${b})`, hex: `#${hexByte(r)}${hexByte(g)}${hexByte(b)}` }
    }
    return undefined
  }
  const named = (base: number, bright: boolean) => `${bright ? "bright " : ""}${BASIC_COLOR_NAMES[head - base]}`
  if (head >= 30 && head <= 37) return { target: "text", name: named(30, false), hex: XTERM_BASE_COLORS[head - 30] }
  if (head >= 40 && head <= 47) {
    return { target: "background", name: named(40, false), hex: XTERM_BASE_COLORS[head - 40] }
  }
  if (head >= 90 && head <= 97) return { target: "text", name: named(90, true), hex: XTERM_BASE_COLORS[head - 82] }
  if (head >= 100 && head <= 107) {
    return { target: "background", name: named(100, true), hex: XTERM_BASE_COLORS[head - 92] }
  }
  return undefined
}

/**
 * A color row's captured "expected" frame is the command under test painted a second time: it proves a stable paint,
 * never the requested color. The Expected picture shows the requested color itself instead, drawn by the page, and
 * Expected names it (#38777).
 */
function repaintColorExpectation(
  assertions: readonly TraceAssertion[] | undefined,
  opts: { sameImage: boolean; underTestCommands: readonly string[] },
): { words: string; visual: ExpectedVisual } | undefined {
  const specimen = (color: NonNullable<ReturnType<typeof sgrRequestedColor>>, drawn: string) => {
    const label =
      color.target === "text" ? "Text color" : color.target === "background" ? "Background color" : "Underline color"
    const words = color.hex ? `${label}: ${color.name} (${color.hex})` : `${label}: the terminal's ${color.name}`
    const style: Record<string, string> = !color.hex
      ? color.target === "underline"
        ? { textDecoration: "underline" }
        : {}
      : color.target === "text"
        ? { color: color.hex }
        : color.target === "background"
          ? { background: color.hex, padding: "1px 4px", borderRadius: "2px" }
          : { textDecoration: "underline", textDecorationColor: color.hex, textDecorationThickness: "2px" }
    return { words, visual: { text: drawn.trim() || "AaBb", style, caption: words } }
  }
  for (const a of assertions ?? []) {
    const m = /\bequals the same-run expected frame after ("(?:[^"\\]|\\.)*")/.exec(a.expected)
    if (!m?.[1]) continue
    let frame: unknown
    try {
      frame = JSON.parse(m[1])
    } catch {
      // silent-fallback-allow: an assertion quoting non-JSON text names no repaint bytes
      continue
    }
    if (typeof frame !== "string") continue
    const cmds = splitRawCommands(frame)
    let color: ReturnType<typeof sgrRequestedColor>
    let drawn = ""
    for (const c of cmds) {
      const sgr = /^\x1b\[([0-9;:]+)m$/.exec(c.raw)
      if (sgr?.[1]) {
        const requested = sgrRequestedColor(sgr[1])
        if (requested) {
          color = requested
          drawn = ""
        }
        continue
      }
      if (c.isText && color) drawn += c.raw
    }
    if (!color) return undefined
    return specimen(color, drawn)
  }
  // The captured expected frame is the same picture as the observed one (a fail beside the default paint, or a pass
  // beside its own repaint): show the color the probe names, else the color the command under test asks for.
  if (!opts.sameImage) return undefined
  for (const a of assertions ?? []) {
    const named = /\bSGR ([0-9;:]+)\b/.exec(a.expected)?.[1]
    const color = named ? sgrRequestedColor(named) : undefined
    if (color) return specimen(color, "")
  }
  for (const raw of [...opts.underTestCommands].reverse()) {
    const sgr = /^\x1b\[([0-9;:]+)m$/.exec(raw)?.[1]
    const color = sgr ? sgrRequestedColor(sgr) : undefined
    if (color) return specimen(color, "")
  }
  return undefined
}

/** A cell record's color as #rrggbb, the same unit the SGR cards already use. */
function cellColorHex(rec: Record<string, unknown>, key: "bg" | "fg" | "underlineColor"): string | undefined {
  const c = rec[key] as { r?: unknown; g?: unknown; b?: unknown } | null
  if (!c || typeof c.r !== "number" || typeof c.g !== "number" || typeof c.b !== "number") return undefined
  return `#${hexByte(c.r)}${hexByte(c.g)}${hexByte(c.b)}`
}

/** "row 4, column 6": rows and columns count from 1 on every card; the pair 4;6 stays in the code. */
function rowColumnWords(rec: { row: number; col: number; x?: unknown; y?: unknown }): string {
  const zeroBased = typeof rec.x === "number" || typeof rec.y === "number" || rec.row === 0 || rec.col === 0
  const row = zeroBased ? rec.row + 1 : rec.row
  const col = zeroBased ? rec.col + 1 : rec.col
  return `row ${row}, column ${col}`
}

/** A DECRQM value in reader words: 0 not recognized, 1 set, 2 reset, 3 permanently set, 4 permanently reset. */
function modeValueWords(are: string): string | undefined {
  return are === "0"
    ? "not recognized"
    : are === "1"
      ? "on"
      : are === "2"
        ? "off"
        : are === "3"
          ? "always on"
          : are === "4"
            ? "always off"
            : undefined
}

/** A mode report's value in reader words, from the reply the library stored. */
function modeReplyValue(raw: string): { mode: string; value: string } | undefined {
  const m = /\x1b\[(\??)(\d+);(\d+)\$y/.exec(raw)
  if (!m) return undefined
  const value = modeValueWords(m[3]!)
  return value ? { mode: m[2]!, value } : undefined
}

type LibraryCardText = { expected: string; received: string; closing: string; history: string[] }

/** Unwrap a stored library state, including the { evidence: { body: "<json>" } } probe wrapper. */
function libraryStateRecord(state: unknown): Record<string, unknown> | undefined {
  if (typeof state === "string") {
    const mode = modeReplyValue(state)
    return mode ? { modeReply: state } : undefined
  }
  if (!state || typeof state !== "object" || Array.isArray(state)) return undefined
  const rec = state as Record<string, unknown>
  const wrapped = rec.evidence as { body?: unknown } | undefined
  if (wrapped && typeof wrapped === "object" && typeof wrapped.body === "string") {
    try {
      return libraryStateRecord(JSON.parse(wrapped.body)) ?? rec
    } catch {
      return rec
    }
  }
  return rec
}

/**
 * The one function behind a library card's sentence: it names the reads the verdict compared and nothing else
 * (rules 1, 3–6, 8, 9 of the card-text rules). Undefined means no value can be named — the card then says only that
 * the library stored what the test expected.
 */
function libraryDecidingText(state: unknown, ok: boolean, featureId: string): LibraryCardText | undefined {
  const rec = libraryStateRecord(state)
  if (!rec) return undefined

  const cellIn = (value: unknown): Record<string, unknown> | undefined =>
    value && typeof value === "object" && typeof (value as { char?: unknown }).char === "string"
      ? (value as Record<string, unknown>)
      : undefined

  const popCells = rec.popFixture as Record<string, unknown> | undefined
  if ((featureId === "modes.xtpushsgr" || featureId === "modes.xtpopsgr") && popCells) {
    const restored = cellIn(popCells.y) ?? cellIn(popCells.Y)
    if (restored) {
      const history: string[] = []
      const control = rec.control as Record<string, unknown> | undefined
      const before = control ? cellIn(control.y) : undefined
      if (before) history.push(`before: ${describeLibraryCell(before)}`)
      const pushed = cellIn((rec.pushFixture as Record<string, unknown> | undefined)?.y)
      if (pushed) history.push(`after the push: ${describeLibraryCell(pushed)}`)
      history.push(`after the restore: ${describeLibraryCell(restored)}`)
      const received = `After the restore, ${describeLibraryCell(restored)}`
      return {
        expected: "The saved style is back",
        received,
        closing: ok ? "The saved style came back." : "The saved style did not come back.",
        history,
      }
    }
  }

  if (
    featureId === "extensions.osc66-text-sizing" &&
    isCursorRecord(rec.before) &&
    isCursorRecord(rec.width) &&
    isCursorRecord(rec.scale)
  ) {
    const before = libraryCursorPosition(rec.before)
    const afterWidth = libraryCursorPosition(rec.width)
    const afterScale = libraryCursorPosition(rec.scale)
    const moved = before !== afterWidth || before !== afterScale
    const received = moved ? `Cursor before ${before}; after ${afterScale}` : "The cursor didn't move"
    return {
      expected: "The cursor moves two columns for each sized space",
      received,
      closing: moved ? "The cursor moved." : "The command changed nothing.",
      history: [`Before: ${before}`, `After the wide text: ${afterWidth}`, `After the scaled text: ${afterScale}`],
    }
  }

  // Cursor save and restore: the saved position is what the restore asks for, the last read is what came back.
  // A cursor movement test stores setup/final too, but there setup is the starting point, never the demand.
  const savesAndRestores =
    featureId === "cursor.ansi-restore" || featureId === "cursor.ansi-save" || featureId === "cursor.save-restore"
  const finalCursor = isCursorRecord(rec.final) ? rec.final : isCursorRecord(rec.restored) ? rec.restored : undefined
  if (
    savesAndRestores &&
    finalCursor &&
    (isCursorRecord(rec.setup) || isCursorRecord(rec.displaced) || isCursorRecord(rec.origin))
  ) {
    // The saved position is what a restore asks for; the final read is what came back. On a pass they are the same.
    // A fail with no saved read has no demand to name: Expected would be the observed read, so the card falls back.
    if (!isCursorRecord(rec.setup) && !ok) return undefined
    const wantedCursor = isCursorRecord(rec.setup) ? rec.setup : finalCursor
    const at = `Cursor at ${rowColumnWords(finalCursor)}`
    const wanted = `Cursor at ${rowColumnWords(wantedCursor)}`
    const history: string[] = []
    if (isCursorRecord(rec.setup)) history.push(`saved at ${rowColumnWords(rec.setup)}`)
    if (isCursorRecord(rec.displaced)) history.push(`moved to ${rowColumnWords(rec.displaced)}`)
    if (isCursorRecord(rec.origin)) history.push(`started at ${rowColumnWords(rec.origin)}`)
    return {
      expected: wanted,
      received: at,
      closing: ok
        ? `The cursor came back to ${rowColumnWords(wantedCursor)}.`
        : `The cursor did not come back to ${rowColumnWords(wantedCursor)}.`,
      history,
    }
  }

  // Cursor visibility: the read after the hide command decides. `hidden` holds the visibility the probe read back.
  if (typeof rec.shown === "boolean" && typeof rec.hidden === "boolean") {
    const command = featureId.endsWith(".show") ? "show" : "hide"
    const desired = command === "hide" ? "hidden" : "visible"
    const afterHide = rec.hidden ? "visible" : "hidden"
    const afterShow = rec.shown ? "visible" : "hidden"
    const received = `Cursor after the ${command} command: ${command === "hide" ? afterHide : afterShow}`
    const history: string[] = []
    if (typeof rec.before === "boolean") history.push(`before: ${rec.before ? "visible" : "hidden"}`)
    if (command === "hide") {
      history.push(`after the show command: ${afterShow}`)
      history.push(`after the hide command: ${afterHide}`)
    } else {
      history.push(`after the hide command: ${afterHide}`)
      history.push(`after the show command: ${afterShow}`)
    }
    if (typeof rec.restored === "boolean") history.push(`after the restore: ${rec.restored ? "visible" : "hidden"}`)
    return {
      expected: `Cursor after the ${command} command: ${desired}`,
      received,
      closing: ok
        ? command === "hide"
          ? "The cursor was hidden by the command."
          : "The cursor was shown by the command."
        : command === "hide"
          ? "The cursor stayed visible."
          : "The cursor stayed hidden.",
      history,
    }
  }

  // Window title push and pop: the title that came back decides; both pairs are history.
  const pop = rec.popFixture as Record<string, unknown> | undefined
  const push = rec.pushFixture as Record<string, unknown> | undefined
  const titlePair = (p: Record<string, unknown> | undefined) =>
    p && typeof p.original === "string" && typeof p.restored === "string" ? p : undefined
  const popPair = titlePair(pop)
  const pushPair = titlePair(push)
  if (popPair || pushPair) {
    const pair = popPair ?? pushPair!
    const wanted = `Title after the pop: “${pair.original}”`
    const received = `Title after the pop: “${pair.restored}”`
    const history: string[] = []
    if (typeof rec.before === "string") history.push(rec.before === "" ? "before: no title" : `before: “${rec.before}”`)
    if (pushPair) history.push(`push: “${pushPair.original}” → “${pushPair.changed}” → “${pushPair.restored}”`)
    if (popPair) history.push(`pop: “${popPair.original}” → “${popPair.changed}” → “${popPair.restored}”`)
    return {
      expected: wanted,
      received,
      closing: ok
        ? `The old title came back: “${pair.original}”.`
        : `The old title did not come back: “${pair.restored}”.`,
      history,
    }
  }

  // Cells the command painted: only the cells the test asked for, by their letter and color.
  const targetCells = Object.entries(rec)
    .filter(
      ([k, v]) =>
        /^target/i.test(k) && v && typeof v === "object" && typeof (v as { char?: unknown }).char === "string",
    )
    .map(([, v]) => v as Record<string, unknown>)
  if (targetCells.length === 2) {
    const describe = (cell: Record<string, unknown>) => {
      const bg = cellColorHex(cell, "bg")
      const fg = cellColorHex(cell, "fg")
      const underline = cellColorHex(cell, "underlineColor")
      const where = bg ? "background" : fg ? "text" : underline ? "underline" : undefined
      const hex = bg ?? fg ?? underline
      return { char: String(cell.char).toUpperCase(), where, hex }
    }
    const [a, b] = targetCells.map(describe) as [ReturnType<typeof describe>, ReturnType<typeof describe>]
    // A failed card whose cells carry colors cannot name the colors the test asked for (they are not stored), so
    // it says only the general sentence rather than passing the reads off as the demand.
    if (!ok && (a.hex || b.hex)) return undefined
    if (a.hex && b.hex && a.where && b.where) {
      const received = `Cell ${a.char}: ${a.hex}; cell ${b.char}: ${b.hex}`
      const sameUnit = a.where === b.where
      return {
        expected: received,
        received,
        closing: sameUnit
          ? a.where === "background"
            ? "Both cells got the background color we asked for."
            : a.where === "text"
              ? "Both cells got the text color we asked for."
              : "Both cells got the underline color we asked for."
          : "Both cells got the color we asked for.",
        history: [],
      }
    }
    // A failed cell test can still name the two cells it read: a cell with no color is the read the verdict used.
    if (!ok) {
      const where = featureId.includes("bg") ? "background" : featureId.includes("underline") ? "underline" : "text"
      const cellWords = (cell: ReturnType<typeof describe>) => `cell ${cell.char}: ${cell.hex ?? `no ${where} color`}`
      const gotOne = a.hex ? a.char : b.hex ? b.char : undefined
      return {
        expected: `Cell ${a.char} and cell ${b.char} get a ${where} color`,
        received: `${capitalizeFirst(cellWords(a))}; ${cellWords(b)}`,
        closing: gotOne ? `Only cell ${gotOne} got the ${where} color.` : `Neither cell got a ${where} color.`,
        history: [],
      }
    }
  }

  // Pointer shape readings: the shape the command set decides.
  const readings = rec.readings as Record<string, unknown> | undefined
  const shapeOf = (value: unknown): string | undefined =>
    typeof value === "string"
      ? value
      : value && typeof value === "object" && typeof (value as { shape?: unknown }).shape === "string"
        ? (value as { shape: string }).shape
        : undefined
  const targetShape = readings && typeof readings === "object" ? shapeOf(readings.target) : undefined
  if (readings && targetShape) {
    // The shape asked for is not in the stored state; on a failed card the read that came back is no substitute.
    if (!ok) return undefined
    const received = `“${targetShape}”`
    const history = Object.entries(readings)
      .map(([k, v]) => {
        const shape = shapeOf(v)
        return shape ? `${k}: “${shape}”` : undefined
      })
      .filter((line): line is string => Boolean(line))
    return {
      expected: received,
      received,
      closing: `The library reports the shape we set: “${targetShape}”.`,
      history,
    }
  }

  // A mode reply: one answer, said in reader words.
  const setReply =
    typeof rec.setReply === "string" ? rec.setReply : typeof rec.modeReply === "string" ? rec.modeReply : undefined
  if (setReply) {
    const mode = modeReplyValue(setReply)
    if (mode) {
      if (!ok) return undefined
      const reset = typeof rec.resetReply === "string" ? modeReplyValue(rec.resetReply) : undefined
      const received =
        reset && reset.value !== mode.value
          ? `Mode ${mode.mode}: ${mode.value} after setting it, ${reset.value} after resetting it`
          : `Mode ${mode.mode}: ${mode.value} after setting it`
      const history: string[] = []
      if (typeof rec.setMode === "boolean") history.push(`the library's mode read: ${rec.setMode ? "on" : "off"}`)
      if (typeof rec.resetMode === "boolean") history.push(`after reset: ${rec.resetMode ? "on" : "off"}`)
      if (reset) history.push(`reply after resetting: ${reset.value}`)
      return {
        expected: received,
        received,
        closing:
          mode.value === "not recognized"
            ? `The library did not recognize mode ${mode.mode}.`
            : ok
              ? `The library's reply says mode ${mode.mode} is ${mode.value}.`
              : `The library's reply says mode ${mode.mode} is ${mode.value}, not what the test asked for.`,
        history,
      }
    }
  }

  // One cell snapshot: the character and the style it carries.
  if (typeof rec.char === "string") {
    if (!ok) return undefined
    const received = capitalizeFirst(describeLibraryCell(rec))
    return {
      expected: received,
      received,
      closing: ok
        ? `The library stored the style on cell “${rec.char}”.`
        : `The library did not store the style on cell “${rec.char}”.`,
      history: [],
    }
  }

  // One named reading: the sentence keeps its name and its value.
  const named = Object.entries(rec).filter(
    ([k, v]) =>
      typeof v === "string" &&
      v !== "" &&
      !LIBRARY_BOOKKEEPING_KEY_RE.test(stateKeyWords(k)) &&
      !/^(?:setup|evidence|control|baseline|seed|fixture|target|reason|raw|bytes)/i.test(k),
  )
  if (named.length === 1) {
    if (!ok) return undefined
    const [key, value] = named[0] as [string, string]
    const label = capitalizeFirst(stateKeyWords(key))
    const received = `${label}: “${value}”`
    return {
      expected: received,
      received,
      closing: ok
        ? `The library stored the ${stateKeyWords(key)} it was asked for.`
        : `The library did not store the ${stateKeyWords(key)} the test asked for.`,
      history: [],
    }
  }

  return undefined
}

/**
 * Build the complete Style 5 card model for any decided or undecided cell (#38269, card-style5-rule-0010.md).
 */

/**
 * The card's own words for a test: for a test that asks the terminal a question, the noun it asks for;
 * for every other test, the sentence Expected shows and the sentence a pass shows.
 */
type TestSentence =
  | { readonly asked: string; readonly expected?: string; readonly yes?: string; readonly no?: string }
  | { readonly expected: string; readonly yes: string; readonly no?: string }
/** One test's words, or one row per side when an app and a library need different sentences. */
type TestSentenceEntry =
  | TestSentence
  | { readonly sides: Readonly<Partial<Record<"app" | "lib" | "mux", TestSentence>>> }

/**
 * The tests @cpo/term wrote the words for in 45920/sentences-rule-12.md. Their Expected replaces a library card's
 * state sentence too; every other test keeps the expected its own read gives it.
 */
const RULE12_SENTENCES: ReadonlySet<string> = new Set([
  "charsets.dec-line-drawing",
  "charsets.dec-special",
  "charsets.g0-g1-switching",
  "cursor.hide",
  "cursor.shape",
  "device.term-features",
  "device.xtgetxres",
  "device.xtwinops-21",
  "device.xtwinops-22",
  "device.xtwinops-23",
  "editing.deccara",
  "editing.deccra",
  "editing.decdc",
  "editing.decera",
  "editing.decfra",
  "editing.decic",
  "editing.decrara",
  "editing.decrqcra",
  "editing.decsace",
  "editing.decsera",
  "editing.delete-chars",
  "editing.delete-lines",
  "editing.insert-chars",
  "editing.insert-lines",
  "editing.repeat-char",
  "editing.sl",
  "editing.sr",
  "erase.character",
  "erase.screen.above",
  "erase.screen.scrollback",
  "erase.selective",
  "extensions.clipboard-paste",
  "extensions.kitty-graphics",
  "extensions.kitty-keyboard.report-all-keys",
  "extensions.kitty-keyboard.report-alternate",
  "extensions.kitty-keyboard.report-events",
  "extensions.kitty-keyboard.report-text",
  "extensions.osc0-icon-title",
  "extensions.osc1-icon",
  "extensions.osc104-reset-palette",
  "extensions.osc111-reset-bg",
  "extensions.osc113-reset-pointer-fg",
  "extensions.osc114-reset-pointer-bg",
  "extensions.osc133-a",
  "extensions.osc133-b",
  "extensions.osc133-c",
  "extensions.osc133-d",
  "extensions.osc133-p",
  "extensions.osc30001-color-stack-push",
  "extensions.osc30101-color-stack-pop",
  "extensions.osc52-clipboard",
  "extensions.osc52-write",
  "extensions.osc633-a",
  "extensions.osc633-b",
  "extensions.osc633-c",
  "extensions.osc633-d",
  "extensions.osc633-e",
  "extensions.osc633-p",
  "extensions.osc66-text-sizing",
  "extensions.osc720-scroll-up",
  "extensions.osc7501-silent",
  "extensions.osc7577-silent",
  "extensions.osc7577-token",
  "extensions.osc88-silent",
  "extensions.reflow",
  "extensions.sixel-da1",
  "extensions.sixel-geometry-report",
  "extensions.truecolor",
  "input.button-event-mouse",
  "input.csi-u",
  "input.kitty-click-events",
  "input.modify-other-keys",
  "input.modify-other-keys-3",
  "input.pixel-mouse",
  "input.urxvt-mouse",
  "input.x10-mouse",
  "modes.alt-screen.enter",
  "modes.altscreen-1047",
  "modes.altscreen-1048",
  "modes.altscreen-47",
  "modes.application-keypad",
  "modes.deccolm",
  "modes.decsscls",
  "modes.focus-tracking",
  "modes.insert-replace",
  "modes.left-right-margin",
  "modes.origin",
  "modes.utf8-mouse-1005",
  "modes.xtpopcolors",
  "modes.xtpopsgr",
  "modes.xtpushcolors",
  "modes.xtpushsgr",
  "modes.xtrestore",
  "modes.xtsave",
  "reset.decaln",
  "reset.soft",
  "scrollback.accumulate",
  "scrollback.alt-screen",
  "scrollback.decstbm-reset",
  "scrollback.scroll-down",
  "scrollback.scroll-up",
  "scrollback.total-lines",
  "scrollback.viewport-hold-output",
  "sgr.bg.bright",
  "sgr.bg.truecolor",
  "sgr.faint",
  "sgr.fg.truecolor",
  "sgr.hidden",
  "sgr.overline",
  "sgr.selective-reset.bold",
  "sgr.selective-reset.inverse",
  "sgr.selective-reset.underline",
  "sgr.strikethrough",
  "sgr.underline-color-indexed",
  "sgr.underline-color-reset",
  "sgr.underline-color-rgb",
  "sgr.underline.color",
  "sgr.underline.curly",
  "sgr.underline.dashed",
  "sgr.underline.dotted",
  "sgr.underline.double",
  "text.combining",
  "text.hts",
  "text.tbc",
  "text.wide.cjk",
  "text.wide.emoji",
  "text.wide.emoji-flags",
  "text.wide.emoji-vs16",
  "text.wide.emoji-zwj",
  "unicode.grapheme-cursor",
  "unicode.wrap-boundary",
])

const TEST_SENTENCES: Readonly<Record<string, TestSentenceEntry>> = {
  "device.xtwinops-20": { asked: "the icon label" },
  "device.xtwinops-21": {
    asked: "the window title",
    expected: "An answer with our window title",
    no: "The answer isn’t our window title",
  },
  "device.xtgetxres": {
    asked: "the resource value",
    expected: "An answer with the resource value",
    no: "The answer isn’t the resource value",
  },
  "device.xtreportcolors": { asked: "the color stack" },
  "editing.decrqcra": {
    asked: "the checksum",
    expected: "An answer with the right checksum",
    no: "The checksum isn’t right",
  },
  "extensions.osc5-special-color": {
    expected: "The bold text gets the special color",
    yes: "The bold text got the special color.",
    no: "The bold text kept its default color",
  },
  "extensions.osc701-locale": { asked: "the locale" },
  "extensions.osc702-version": { asked: "its version" },
  "extensions.osc776-cell-size": { asked: "the cell size" },
  "extensions.osc7770-font-size": { asked: "the font size" },
  "extensions.osc7777-font-window-size": { asked: "the window size" },
  "extensions.osc1337-capabilities": { asked: "its capabilities" },
  "editing.deccra": {
    expected: "The area is copied to a new place",
    yes: "The block was copied.",
    no: "The copy isn’t in the new place",
  },
  "editing.decera": {
    expected: "Only the letters beside the area stay",
    yes: "The area was erased.",
    no: "It didn’t erase just the area",
  },
  "editing.decfra": {
    expected: "The area is filled",
    yes: "The area was filled with X.",
    no: "The area isn’t filled",
  },
  "editing.decrara": {
    expected: "The style changes in the area",
    yes: "The reverse video was cleared in the area.",
    no: "The style in the area isn’t the new one",
  },
  "editing.decsera": {
    expected: "Only the protected text stays",
    yes: "Only the unprotected letters were erased.",
    no: "It didn’t erase just the unprotected text",
  },
  "extensions.osc66-text-sizing": {
    expected: "Each sized space is two columns wide",
    yes: "The cursor moved as expected.",
    no: "The sized spaces aren’t two columns wide",
  },
  "modes.xtpopsgr": {
    expected: "The saved style is back",
    yes: "The saved style came back.",
    no: "The saved style isn’t back",
  },
  "modes.xtpushsgr": {
    expected: "The saved style is back",
    yes: "The saved style came back.",
    no: "The saved style isn’t back",
  },
  "extensions.osc1337-cellsize": { asked: "the cell size" },
  "extensions.sixel-geometry-report": {
    asked: "the image's size",
    expected: "An answer with the image’s size",
    no: "The answer isn’t the image’s size",
  },
  "editing.deccara": {
    expected: "The style changes in the area",
    yes: "The style was changed in the area.",
    no: "The style in the area isn’t the new one",
  },
  "extensions.osc99-kitty-notify": { asked: "its notification support" },
  "modes.deccolm": {
    expected: "80 columns, then 132, then 80 again",
    yes: "The terminal reported the new width each time.",
    no: "The width doesn’t go to 132 and back",
  },
  "editing.sr": {
    expected: "The text moves two columns right",
    yes: "The line was shifted right.",
    no: "The text didn’t move two columns right",
  },
  "extensions.osc30001-color-stack-push": {
    expected: "The saved color is back",
    yes: "The saved color came back.",
    no: "The saved color isn’t back",
  },
  "extensions.osc30101-color-stack-pop": {
    expected: "The saved color is back",
    yes: "The saved color came back.",
    no: "The saved color isn’t back",
  },
  "extensions.sixel-da1": {
    expected: "The ID lists Sixel",
    yes: "The terminal's ID listed Sixel.",
    no: "The ID doesn’t list Sixel",
  },
  "editing.decdc": {
    expected: "Two columns are removed",
    yes: "The cells were deleted and the line closed up.",
    no: "The two columns aren’t removed",
  },
  "editing.decic": {
    expected: "Two columns are inserted",
    yes: "The blank cells were inserted.",
    no: "The two columns aren’t inserted",
  },
  "editing.sl": {
    expected: "The text moves two columns left",
    yes: "The line was shifted left.",
    no: "The text didn’t move two columns left",
  },
  "extensions.osc21-kitty-color": { asked: "the text color" },
  "device.tertiary-da": { asked: "the terminal's unit ID" },
  "extensions.osc17-highlight-bg": { asked: "the highlight background color" },
  "extensions.osc19-highlight-fg": { asked: "the highlight text color" },
  "extensions.osc7501-query": { asked: "the program status" },
  "modes.decsscls": {
    expected: "The scroll gets slower",
    yes: "The scroll slowed down.",
    no: "The scroll doesn’t get slower",
  },
  "modes.xtpopcolors": {
    expected: "The saved color is back",
    yes: "The saved color came back.",
    no: "The saved color isn’t back",
  },
  "modes.xtpushcolors": {
    expected: "The saved color is back",
    yes: "The saved color came back.",
    no: "The saved color isn’t back",
  },
  "extensions.osc5522-clipboard": { asked: "its clipboard support", no: "It didn’t recognize the protocol" },
  "modes.xtrestore": {
    expected: "The saved mode is back",
    yes: "The saved mode came back.",
    no: "The saved mode isn’t back",
  },
  "erase.selective": {
    expected: "Only the protected text stays",
    yes: "Only the unprotected cells were erased.",
    no: "It didn’t erase just the unprotected text",
  },
  "modes.xtsave": {
    expected: "The saved mode is back",
    yes: "The saved mode came back.",
    no: "The saved mode isn’t back",
  },
  "device.dsr-996-color-scheme": { asked: "the color scheme" },
  "extensions.osc7577-token": {
    expected: "The token is set",
    yes: "The token was in the environment.",
    no: "The token isn’t set",
  },
  "modes.decsclm": {
    expected: "An answer that names the mode as set",
    yes: "The terminal answered that the mode is set.",
    no: "The mode isn’t set",
  },
  "modes.left-right-margin": {
    expected: "The text wraps at the right margin",
    yes: "Only the columns between the margins moved.",
    no: "The text doesn’t wrap at the right margin",
  },
  "text.wide.emoji-zwj": {
    expected: "The emoji is two columns wide",
    yes: "The cursor moved two columns.",
    no: "The emoji isn’t two columns wide",
  },
  "unicode.grapheme-cursor": {
    expected: "The emoji is two columns wide",
    yes: "The cursor moved two columns.",
    no: "The emoji isn’t two columns wide",
  },
  "device.term-features": {
    expected: "TERM_FEATURES is set",
    yes: "TERM_FEATURES was set.",
    no: "TERM_FEATURES isn’t set",
  },
  "extensions.kitty-graphics": {
    sides: {
      app: {
        expected: "The image was accepted",
        yes: "The terminal accepted the image.",
        no: "The query wasn’t acknowledged",
      },
      lib: { expected: "The image is accepted", yes: "The image was accepted.", no: "The image isn’t accepted" },
    },
  },
  "modes.color-scheme-reporting": {
    expected: "An answer that names the mode as set",
    yes: "The terminal answered that the mode is set.",
    no: "The mode isn’t set",
  },
  "device.xtgettcap": { asked: "the capability's value", yes: "The terminal answered with the value." },
  "extensions.osc720-scroll-up": {
    expected: "The view moves up into the history",
    yes: "The view moved up.",
    no: "The view doesn’t move up",
  },
  "extensions.sixel": { expected: "The image is on screen", yes: "The image was drawn." },
  "input.urxvt-mouse": {
    expected: "The click in urxvt’s format",
    yes: "The mouse report came in urxvt's form.",
    no: "The click came in another format",
  },
  "text.wide.emoji-vs16": {
    expected: "The emoji is two columns wide",
    yes: "The cursor moved two columns.",
    no: "The emoji isn’t two columns wide",
  },
  "device.xtwinops-16": { asked: "the cell size in pixels", yes: "The terminal answered with the cell size." },
  "device.xtwinops-22": {
    expected: "The saved title is back",
    yes: "The saved title came back.",
    no: "The saved title isn’t back",
  },
  "device.xtwinops-23": {
    expected: "The saved title is back",
    yes: "The saved title came back.",
    no: "The saved title isn’t back",
  },
  "extensions.osc52-clipboard": {
    asked: "the text that was written",
    expected: "The clipboard holds the test text",
    yes: "The terminal answered with the text.",
    no: "The clipboard doesn’t hold the test text",
  },
  "input.kitty-click-events": {
    expected: "The click is reported",
    yes: "A click report arrived.",
    no: "The click isn’t reported",
  },
  "modes.altscreen-1048": {
    expected: "The saved position is back",
    yes: "The cursor came back.",
    no: "The saved position isn’t back",
  },
  "extensions.osc633-p": {
    sides: {
      app: {
        expected: "The folder we sent is recorded",
        yes: "The folder was recorded.",
        no: "The properties weren’t recorded",
      },
      lib: { expected: "The mark is stored", yes: "The mark was stored.", no: "The mark isn’t stored correctly" },
    },
  },
  "modes.altscreen-1047": {
    expected: "An empty second screen",
    yes: "The alternate screen was shown.",
    no: "There’s no empty second screen",
  },
  "extensions.kitty-graphics.transmit": { expected: "The image was accepted", yes: "The terminal accepted the image." },
  "extensions.kitty-keyboard.report-all-keys": {
    asked: "the keyboard flags",
    expected: "An answer that this setting is on",
    no: "This setting isn’t on",
  },
  "extensions.kitty-keyboard.report-alternate": {
    asked: "the keyboard flags",
    expected: "An answer that this setting is on",
    no: "This setting isn’t on",
  },
  "extensions.kitty-keyboard.report-events": {
    asked: "the keyboard flags",
    expected: "An answer that this setting is on",
    no: "This setting isn’t on",
  },
  "extensions.kitty-keyboard.report-text": {
    asked: "the keyboard flags",
    expected: "An answer that this setting is on",
    no: "This setting isn’t on",
  },
  "modes.reverse-video": {
    expected: "Text and background colors are swapped on the whole screen",
    yes: "The colors were swapped.",
    no: "The mode isn’t set",
  },
  "reset.soft": {
    expected: "The mode is off after the reset",
    yes: "The reset turned the mode off.",
    no: "The mode is still on after the reset",
  },
  "sgr.overline": {
    expected: "A line above the text",
    yes: "The line was drawn above the text.",
    no: "No line above the text",
  },
  "sgr.underline.double": {
    expected: "A double line under the text",
    yes: "The double underline was drawn.",
    no: "No double line under the text",
  },
  "cursor.reverse-wrap": {
    expected: "The cursor is at the end of the row above",
    yes: "The cursor moved to the row above.",
    no: "The backspace didn’t reverse the wrap",
  },
  "device.xtversion": {
    asked: "the terminal's name and version",
    yes: "The terminal answered with its name and version.",
  },
  "extensions.kitty-keyboard": { asked: "the keyboard flags" },
  "extensions.kitty-keyboard.disambiguate": { asked: "the keyboard flags" },
  "extensions.osc52-read": { asked: "the text that was written", yes: "The terminal answered with the text." },
  "extensions.osc633-a": {
    sides: {
      app: {
        expected: "The prompt start is marked",
        yes: "The prompt start was marked.",
        no: "No prompt start arrived",
      },
      lib: { expected: "The mark is stored", yes: "The mark was stored.", no: "The mark isn’t stored correctly" },
    },
  },
  "extensions.osc633-b": {
    sides: {
      app: { expected: "The prompt end is marked", yes: "The prompt end was marked.", no: "No command start arrived" },
      lib: { expected: "The mark is stored", yes: "The mark was stored.", no: "The mark isn’t stored correctly" },
    },
  },
  "extensions.osc633-c": {
    sides: {
      app: {
        expected: "The start of running is marked",
        yes: "The start of running was marked.",
        no: "No output start arrived",
      },
      lib: { expected: "The mark is stored", yes: "The mark was stored.", no: "The mark isn’t stored correctly" },
    },
  },
  "extensions.osc633-d": {
    sides: {
      app: {
        expected: "The end of the command is marked",
        yes: "The end of the command was marked.",
        no: "No command end arrived",
      },
      lib: { expected: "The mark is stored", yes: "The mark was stored.", no: "The mark isn’t stored correctly" },
    },
  },
  "device.decrqss": { asked: "the current setting", yes: "The terminal answered with the setting." },
  "extensions.osc-633-vscode": { expected: "The shell mark is set", yes: "The shell mark was set." },
  "extensions.osc12-cursor-color": { asked: "the cursor color" },
  "extensions.osc4-palette": { asked: "the palette color" },
  "input.csi-u": {
    expected: "Ctrl+I sends its own code",
    yes: "Ctrl+I arrived as its own key.",
    no: "Ctrl+I still arrives as Tab",
  },
  "input.x10-mouse": {
    expected: "The click in the old format",
    yes: "The mouse report arrived.",
    no: "The click came in another format",
  },
  "modes.altscreen-47": {
    expected: "The second screen appears",
    yes: "The alternate screen was shown.",
    no: "The second screen doesn’t appear",
  },
  "device.xtwinops-14": { asked: "the text area in pixels", yes: "The terminal answered with the text area." },
  "extensions.iterm2-images": { expected: "The image is on screen", yes: "The image was drawn." },
  "extensions.osc10-fg-color": { asked: "the text color" },
  "extensions.osc113-reset-pointer-fg": {
    expected: "The original color is back",
    yes: "The original color came back.",
    no: "The original color isn’t back",
  },
  "extensions.osc114-reset-pointer-bg": {
    expected: "The original color is back",
    yes: "The original color came back.",
    no: "The original color isn’t back",
  },
  "extensions.osc133-p": {
    sides: {
      app: {
        expected: "The prompt start is marked",
        yes: "The prompt start was marked.",
        no: "No prompt start arrived",
      },
      lib: { expected: "The mark is stored", yes: "The mark was stored.", no: "The mark isn’t stored correctly" },
    },
  },
  "extensions.osc22-pointer": { expected: "The pointer has the chosen shape", yes: "The pointer shape changed." },
  "extensions.osc633-e": {
    sides: {
      app: { expected: "The command line is set", yes: "The command line was set." },
      lib: { expected: "The mark is stored", yes: "The mark was stored.", no: "The mark isn’t stored correctly" },
    },
  },
  "input.pixel-mouse": {
    expected: "The mouse position in pixels",
    yes: "The mouse report came in pixels.",
    no: "The mouse position isn’t in pixels",
  },
  "modes.alt-scroll-1007": { expected: "An arrow key from the wheel", yes: "The wheel sent an arrow key." },
  "sgr.underline.dashed": {
    expected: "A dashed line under the text",
    yes: "The dashed underline was drawn.",
    no: "No dashed line under the text",
  },
  "sgr.underline.dotted": {
    expected: "A dotted line under the text",
    yes: "The dotted underline was drawn.",
    no: "No dotted line under the text",
  },
  "text.wide.emoji-flags": {
    expected: "The emoji is two columns wide",
    yes: "The flag took two columns.",
    no: "The emoji isn’t two columns wide",
  },
  "cursor.shape": {
    expected: "The cursor has the chosen shape",
    yes: "The cursor changed its shape.",
    no: "The cursor has another shape",
  },
  "device.decrpm": {
    asked: "the mode's state",
    expected: "An answer about the mode",
    yes: "The terminal answered about the mode.",
  },
  "extensions.font-ligatures": { expected: "The letters join into one glyph", yes: "The letters were joined." },
  "extensions.osc11-bg-color": { asked: "the background color" },
  "extensions.osc52-write": {
    expected: "The clipboard holds the test text",
    yes: "The text was copied.",
    no: "The clipboard doesn’t hold the test text",
  },
  "extensions.reflow": {
    expected: "The lines rewrap to the new width",
    yes: "The lines rewrapped.",
    no: "The lines don’t rewrap to the new width",
  },
  "input.modify-other-keys-3": {
    expected: "The key sends its own code",
    yes: "A modified key report arrived.",
    no: "The key doesn’t send its own code",
  },
  "modes.synchronized-output": {
    expected: "An answer that names the mode as set",
    yes: "The terminal answered that the mode is set.",
    no: "The mode isn’t set",
  },
  "sgr.underline-color-reset": {
    expected: "The line has its default color again",
    yes: "The underline color went back to default.",
    no: "The line doesn’t have its default color",
  },
  "sgr.underline.curly": {
    expected: "A curly line under the text",
    yes: "The curly underline was drawn.",
    no: "No curly line under the text",
  },
  "extensions.osc1-icon": {
    expected: "Only the icon name changes",
    yes: "The icon name was changed.",
    no: "The icon name didn’t change on its own",
  },
  "extensions.osc111-reset-bg": {
    expected: "The original color is back",
    yes: "The original color came back.",
    no: "The original color isn’t back",
  },
  "extensions.osc117-reset-highlight-bg": {
    expected: "The original color is back",
    yes: "The original color came back.",
  },
  "extensions.osc119-reset-highlight-fg": {
    expected: "The original color is back",
    yes: "The original color came back.",
  },
  "extensions.osc176-app-id": { expected: "The app id is set", yes: "The app id was set." },
  "extensions.osc440-audio": { expected: "The sound request is accepted", yes: "The sound request was accepted." },
  "extensions.osc555-flash": { expected: "The screen flashes", yes: "The screen flashed." },
  "extensions.osc666-termprop": { expected: "The property is set", yes: "The property was set." },
  "extensions.osc710-font-normal": { expected: "The normal font is chosen", yes: "The normal font was chosen." },
  "extensions.osc777-notify": { expected: "A notification arrives", yes: "A notification arrived." },
  "modes.utf8-mouse-1005": {
    expected: "The click in UTF-8 format",
    yes: "The mode was turned on.",
    no: "The click came in another format",
  },
  "sgr.hidden": {
    sides: {
      app: { expected: "The text is invisible", yes: "The text was hidden.", no: "The text is still visible" },
      lib: {
        expected: "The cell is marked as hidden",
        yes: "The cell was marked as hidden.",
        no: "The cell isn’t marked as hidden",
      },
    },
  },
  "unicode.wrap-boundary": {
    expected: "The wide character moves to the next row",
    yes: "The character wrapped.",
    no: "It doesn’t move to the next row as a whole",
  },
  "cursor.ansi-restore": {
    expected: "The cursor is back where it was saved",
    yes: "The cursor came back to the saved position.",
  },
  "cursor.ansi-save": {
    expected: "The cursor is back where it was saved",
    yes: "The cursor came back to the saved position.",
  },
  "extensions.osc104-reset-palette": {
    expected: "The original color is back",
    yes: "The original color came back.",
    no: "The original color isn’t back",
  },
  "extensions.osc110-reset-fg": { expected: "The original color is back", yes: "The original color came back." },
  "extensions.osc112-reset-cursor": { expected: "The original color is back", yes: "The original color came back." },
  "extensions.osc133-b": {
    sides: {
      app: {
        expected: "The start of the command is marked",
        yes: "The start of the command was marked.",
        no: "No command start arrived",
      },
      lib: { expected: "The mark is stored", yes: "The mark was stored.", no: "The mark isn’t stored correctly" },
    },
  },
  "sgr.strikethrough": {
    expected: "A line through the text",
    yes: "The line was drawn through the text.",
    no: "No line through the text",
  },
  "sgr.underline-color-rgb": {
    expected: "The line has the chosen color",
    yes: "The underline was drawn in the chosen color.",
    no: "The line doesn’t have the chosen color",
  },
  "sgr.underline.color": {
    expected: "The line has the chosen color",
    yes: "The underline was drawn in the chosen color.",
    no: "The line doesn’t have the chosen color",
  },
  "text.cht": { expected: "The cursor is in the column we asked for", yes: "The cursor moved to the column." },
  "device.xtwinops-18": { asked: "the window size in cells", yes: "The terminal answered with the window size." },
  "editing.repeat-char": {
    expected: "The letter is repeated",
    yes: "The character was repeated.",
    no: "The letter isn’t repeated as asked",
  },
  "erase.screen.above": {
    expected: "Only the lines above the cursor are gone",
    yes: "The lines above were erased.",
    no: "It didn’t erase just the lines above",
  },
  "erase.screen.scrollback": {
    expected: "The scroll history is empty",
    yes: "The scrollback was erased.",
    no: "The scroll history isn’t empty",
  },
  "extensions.notifications": { expected: "A notification arrives", yes: "A notification arrived." },
  "extensions.osc133-a": {
    sides: {
      app: { expected: "The prompt start is marked", yes: "The prompt start was marked." },
      lib: { expected: "The mark is stored", yes: "The mark was stored.", no: "The mark isn’t stored correctly" },
    },
  },
  "extensions.osc133-c": {
    sides: {
      app: { expected: "The start of running is marked", yes: "The start of running was marked." },
      lib: { expected: "The mark is stored", yes: "The mark was stored.", no: "The mark isn’t stored correctly" },
    },
  },
  "extensions.osc133-d": {
    sides: {
      app: { expected: "The end of the command is marked", yes: "The end of the command was marked." },
      lib: { expected: "The mark is stored", yes: "The mark was stored.", no: "The mark isn’t stored correctly" },
    },
  },
  "extensions.osc7577-silent": {
    expected: "Nothing appears on the screen",
    yes: "Nothing was printed.",
    no: "Something appears on the screen",
  },
  "extensions.osc8": { expected: "The link is recorded under the text", yes: "The link was recorded." },
  "extensions.osc9-progress": { expected: "The progress is recorded", yes: "The progress was recorded." },
  "extensions.semantic-prompts": { expected: "The prompt marks are recorded", yes: "The prompt marks were recorded." },
  "modes.application-keypad": {
    expected: "The + key sends its own code",
    yes: "The keypad key report arrived.",
    no: "The key doesn’t send its own code",
  },
  "sgr.underline-color-indexed": {
    expected: "The line has the chosen color",
    yes: "The underline was drawn in the indexed color.",
    no: "The line doesn’t have the chosen color",
  },
  "text.combining": {
    expected: "The accent joins the letter",
    yes: "The accent joined the letter.",
    no: "The accent doesn’t join the letter",
  },
  "charsets.dec-line-drawing": {
    expected: "The letters become line characters",
    yes: "The letters became lines.",
    no: "The letters don’t become line characters",
  },
  "charsets.dec-special": {
    expected: "The letters become line characters",
    yes: "The letters became symbols.",
    no: "The letters don’t become line characters",
  },
  "charsets.g0-g1-switching": {
    expected: "The letters become line characters",
    yes: "The glyphs switched.",
    no: "The letters don’t become line characters",
  },
  "cursor.hpa": { expected: "The cursor is in the column we asked for", yes: "The cursor moved to the column." },
  "device.secondary-da": { asked: "the terminal's type and version" },
  "extensions.kitty-graphics.animation": { expected: "The frames play in order", yes: "The frames played." },
  "extensions.osc7501-silent": {
    expected: "Nothing appears on the screen",
    yes: "Nothing was printed.",
    no: "Something appears on the screen",
  },
  "extensions.truecolor": {
    expected: "Both cells have the text color",
    yes: "Both cells got the color.",
    no: "Not both cells have the text color",
  },
  "input.modify-other-keys": {
    expected: "The key sends its own code",
    yes: "A modified key report arrived.",
    no: "The key doesn’t send its own code",
  },
  "modes.alt-screen.enter": {
    expected: "An empty second screen",
    yes: "The alternate screen was shown.",
    no: "There’s no empty second screen",
  },
  "modes.focus-tracking": {
    expected: "Losing and gaining focus are reported",
    yes: "Both focus reports arrived.",
    no: "Losing and gaining focus aren’t both reported",
  },
  "reset.decaln": {
    sides: {
      app: {
        expected: "The whole screen is filled with E",
        yes: "The screen was filled with E.",
        no: "The cell didn’t become E",
      },
      lib: {
        expected: "The first cell shows an E",
        yes: "The first cell showed an E.",
        no: "The first cell doesn’t show an E",
      },
    },
  },
  "scrollback.alt-screen": {
    expected: "The old screen comes back",
    yes: "Both screens kept their own text.",
    no: "The old screen doesn’t come back",
  },
  "scrollback.viewport-hold-output": {
    expected: "The view stays in place",
    yes: "The view stayed.",
    no: "The view doesn’t stay in place",
  },
  "sgr.bg.truecolor": {
    expected: "Both cells have the background color",
    yes: "Both cells got the color.",
    no: "Not both cells have the background color",
  },
  "sgr.faint": {
    sides: {
      app: { expected: "The text is dimmer", yes: "The text was drawn dimmer.", no: "The text isn’t dimmer" },
      lib: { expected: "The answer says faint", yes: "The answer said faint.", no: "The answer doesn’t say faint" },
    },
  },
  "sgr.fg.truecolor": {
    expected: "Both cells have the text color",
    yes: "Both cells got the color.",
    no: "Not both cells have the text color",
  },
  "text.cbt": { expected: "The cursor is in the column we asked for", yes: "The cursor moved back." },
  "text.hts": {
    expected: "The tab lands on the new stop",
    yes: "The tab stop was set.",
    no: "The tab doesn’t land on the new stop",
  },
  "charsets.utf8": {
    expected: "é and 世 arrive as characters",
    yes: "The letters showed.",
    no: "é and 世 don’t both arrive as characters",
  },
  "cursor.cpl": { expected: "The cursor is in the column we asked for", yes: "The cursor moved to the row." },
  "cursor.cup-scroll-region": {
    expected: "The cursor is in the row we asked for",
    yes: "The cursor moved to the row.",
  },
  "cursor.horizontal-absolute": {
    expected: "The cursor is in the column we asked for",
    yes: "The cursor moved to the column.",
  },
  "cursor.next-line": { expected: "The cursor is on the next row", yes: "The cursor moved down a row." },
  "cursor.vpa": { expected: "The cursor is in the row we asked for", yes: "The cursor moved to the row." },
  "editing.decsace": {
    expected: "The style changes only in the chosen area",
    yes: "Both modes changed the right letters.",
    no: "The style didn’t change in just that area",
  },
  "extensions.clipboard-paste": {
    expected: "The paste arrives between its markers",
    yes: "The paste arrived between the markers.",
    no: "The paste isn’t between its markers",
  },
  "extensions.osc0-icon-title": {
    expected: "The window title is the test text",
    yes: "The title was set.",
    no: "The window title isn’t the test text",
  },
  "extensions.osc2-title": { expected: "The title is recorded", yes: "The title was recorded." },
  "input.button-event-mouse": {
    expected: "Dragging the mouse is reported",
    yes: "A drag report arrived.",
    no: "Dragging the mouse isn’t reported",
  },
  "modes.bracketed-paste": { expected: "Bracketed paste is on", yes: "The mode was turned on." },
  "modes.insert-replace": {
    expected: "X is inserted before the A",
    yes: "The letter was inserted.",
    no: "X isn’t inserted before the A",
  },
  "modes.mouse-all": { expected: "All-motion mouse is on", yes: "The mode was turned on." },
  "modes.mouse-sgr": { expected: "SGR mouse mode is on", yes: "The mode was turned on." },
  "modes.mouse-tracking": { expected: "Mouse tracking is on", yes: "The mode was turned on." },
  "modes.origin": {
    expected: "Position 1;1 is the top of the area",
    yes: "The cursor went to the top of the region.",
    no: "Position 1;1 isn’t the top of the area",
  },
  "scrollback.accumulate": {
    expected: "The scroll history grows",
    yes: "The scrollback grew.",
    no: "The scroll history doesn’t grow",
  },
  "scrollback.scroll-down": {
    expected: "The lines move down",
    yes: "A blank row was inserted above.",
    no: "The lines didn’t move down as asked",
  },
  "scrollback.scroll-up": {
    expected: "The lines move up",
    yes: "The rows moved up.",
    no: "The lines didn’t move up as asked",
  },
  "scrollback.total-lines": {
    expected: "The scroll history grows",
    yes: "The history grew.",
    no: "The scroll history doesn’t grow",
  },
  "sgr.bg.256": { expected: "The cell has the 256-color background", yes: "The cell got the color." },
  "sgr.bg.bright": {
    expected: "The background is bright red",
    yes: "The background was bright red.",
    no: "The background isn’t bright red",
  },
  "sgr.bg.default": { expected: "The cell has the default background", yes: "The cell kept the default background." },
  "sgr.bg.standard": { expected: "The cell has the standard background", yes: "The cell got the color." },
  "sgr.blink": { expected: "The text blinks", yes: "The text blinked." },
  "sgr.fg.256": { expected: "The cell has the 256-color text", yes: "The cell got the color." },
  "sgr.fg.bright": { expected: "The text has the bright color", yes: "The text got the bright color." },
  "sgr.fg.default": { expected: "The cell has the default text color", yes: "The cell kept the default color." },
  "sgr.fg.standard": { expected: "The cell has the standard text color", yes: "The cell got the color." },
  "sgr.italic": { expected: "The text is italic", yes: "The text was drawn italic." },
  "text.wide.cjk": {
    expected: "The character is two columns wide",
    yes: "The letter took two columns.",
    no: "The character isn’t two columns wide",
  },
  "text.wide.emoji": {
    expected: "The emoji is two columns wide",
    yes: "The emoji took two columns.",
    no: "The emoji isn’t two columns wide",
  },
  "unicode.east-asian-ambiguous": {
    expected: "The ● is one column wide",
    yes: "The letter took one column.",
    no: "The ● isn’t one column wide",
  },
  "cursor.cup-boundaries": {
    expected: "The X is in the last row and column",
    yes: "The cursor stopped at the edges.",
    no: "The X isn’t in the last row and column",
  },
  "cursor.hide": {
    expected: "The cursor is hidden",
    yes: "The cursor was hidden.",
    no: "The cursor is still visible",
  },
  "cursor.position-report": { asked: "the cursor position", yes: "The terminal answered with the position." },
  "device.primary-da": { asked: "the terminal's options", yes: "The terminal answered with its options." },
  "device.status-report": {
    expected: "An answer that the terminal is ready",
    yes: "The terminal answered that it is ready.",
  },
  "editing.delete-chars": {
    expected: "The text moves left by one cell",
    yes: "The cells were deleted.",
    no: "The text didn’t move left by one cell",
  },
  "editing.delete-lines": {
    expected: "The lines move up by one",
    yes: "The row was deleted.",
    no: "The lines didn’t move up by one",
  },
  "editing.insert-chars": {
    expected: "The text moves right by one cell",
    yes: "The blank cell was inserted.",
    no: "The text didn’t move right by one cell",
  },
  "editing.insert-lines": {
    expected: "The lines move down by one",
    yes: "The blank row was inserted.",
    no: "The lines didn’t move down by one",
  },
  "erase.character": {
    expected: "Only the chosen cells are erased",
    yes: "The cells were erased.",
    no: "It didn’t erase just the chosen cells",
  },
  "extensions.kitty-graphics.display": { expected: "The image was placed", yes: "The terminal placed the image." },
  "extensions.kitty-graphics.unicode-placeholders": {
    expected: "The image shows through the placeholders",
    yes: "The image showed through.",
  },
  "sgr.selective-reset.bold": {
    expected: "Only bold is removed",
    yes: "Bold was turned off.",
    no: "It didn’t remove only bold",
  },
  "sgr.selective-reset.inverse": {
    expected: "Only reverse video is removed",
    yes: "reverse video was turned off.",
    no: "It didn’t remove only reverse video",
  },
  "sgr.selective-reset.reverse video": {
    expected: "reverse video is off; the other styles stay",
    yes: "reverse video was turned off.",
  },
  "sgr.selective-reset.underline": {
    expected: "Only underline is removed",
    yes: "Underline was turned off.",
    no: "It didn’t remove only underline",
  },
  "text.index": { expected: "The cursor moves down one row", yes: "The cursor moved down." },
  "text.next-line": {
    expected: "The cursor moves to the start of the next line",
    yes: "The cursor moved to the next line.",
  },
  "text.tbc": {
    expected: "The old tab stops are gone",
    yes: "The tab stopped at the edge.",
    no: "The old tab stops aren’t all gone",
  },
  "erase.ed-scroll-region": {
    expected: "Only the cells inside the scroll region are erased",
    yes: "Only the region was erased.",
  },
  "erase.line.all": { expected: "The whole line is empty", yes: "The line was erased." },
  "erase.line.left": { expected: "The line is empty up to the cursor", yes: "The part before the cursor was erased." },
  "erase.line.right": { expected: "The line is empty after the cursor", yes: "The part after the cursor was erased." },
  "erase.screen.all": { expected: "The whole screen is empty", yes: "The screen was erased." },
  "erase.screen.below": {
    expected: "The screen is empty from the cursor down",
    yes: "The part below the cursor was erased.",
  },
  "extensions.osc88-silent": {
    expected: "Nothing appears on the screen",
    yes: "Nothing was printed.",
    no: "Something appears on the screen",
  },
  "modes.alt-screen.exit": { expected: "The main screen is back with its text", yes: "The main screen came back." },
  "reset.sgr": { expected: "The text looks plain again", yes: "The styles were reset." },
  "scrollback.decstbm": { expected: "Only the rows inside the region scroll", yes: "The region scrolled." },
  "scrollback.decstbm-reset": {
    expected: "The whole screen scrolls again",
    yes: "The region was reset.",
    no: "The whole screen doesn’t scroll again",
  },
  "scrollback.reverse-index": {
    expected: "A blank line at the top; the other lines move down",
    yes: "The screen moved down one line.",
  },
  "scrollback.set-region": { expected: "Only the rows inside the region scroll", yes: "The region scrolled." },
  "sgr.reset": { expected: "The text looks plain again", yes: "The styles were reset." },
  "text.overwrite": { expected: "The new letter replaces the one under the cursor", yes: "The letter was replaced." },
  "text.reverse-index-scroll": {
    expected: "The region moves down; a blank line appears at the top",
    yes: "The region moved down.",
  },
  "cursor.cud-past-bottom": {
    expected: "The cursor stops on the last row",
    yes: "The cursor stopped on the last row.",
  },
  "cursor.cuu-past-top": { expected: "The cursor stops on the top row", yes: "The cursor stopped on the top row." },
  "cursor.move.absolute": {
    expected: "The cursor is at the row and column we sent",
    yes: "The cursor went to the row and column we sent.",
  },
  "cursor.move.back": {
    expected: "The cursor is as many cells further left as we asked",
    yes: "The cursor moved left.",
  },
  "cursor.move.down": {
    expected: "The cursor is as many cells further down as we asked",
    yes: "The cursor moved down.",
  },
  "cursor.move.forward": {
    expected: "The cursor is as many cells further right as we asked",
    yes: "The cursor moved right.",
  },
  "cursor.move.home": {
    expected: "The cursor is at the top-left corner",
    yes: "The cursor went to the top-left corner.",
  },
  "cursor.move.up": { expected: "The cursor is as many cells further up as we asked", yes: "The cursor moved up." },
  "cursor.save-restore": {
    expected: "The cursor is back where it was saved",
    yes: "The cursor came back to the saved position.",
  },
  "device.env-colorterm": { expected: "COLORTERM is set", yes: "COLORTERM was set." },
  "device.env-kitty": { expected: "KITTY_WINDOW_ID is set", yes: "KITTY_WINDOW_ID was set." },
  "device.env-lc-terminal": { expected: "LC_TERMINAL is set", yes: "LC_TERMINAL was set." },
  "device.env-no-color": {
    expected: "NO_COLOR is set to a non-empty value",
    yes: "NO_COLOR was set to a non-empty value.",
  },
  "device.env-term": { expected: "TERM is set", yes: "TERM was set." },
  "device.env-term-program": { expected: "TERM_PROGRAM is set", yes: "TERM_PROGRAM was set." },
  "device.env-vte-version": { expected: "VTE_VERSION is set", yes: "VTE_VERSION was set." },
  "device.env-wezterm": { expected: "WEZTERM_PANE is set", yes: "WEZTERM_PANE was set." },
  "device.env-wt-session": { expected: "WT_SESSION is set", yes: "WT_SESSION was set." },
  "erase.el-with-attrs": {
    expected: "The erased cells keep the background color",
    yes: "The line was erased in the background color.",
  },
  "extensions.osc7-cwd": {
    sides: {
      app: { expected: "The window title shows the folder we sent", yes: "The title showed the folder." },
      lib: { expected: "The folder we sent is recorded", yes: "The folder was recorded." },
    },
  },
  "input.xtest-click": { expected: "A left-button click report arrives", yes: "The left-button report arrived." },
  "input.xtest-key": {
    expected: "Ctrl+E arrives as its own key, not as a letter",
    yes: "Ctrl+E arrived as its own key.",
    no: "The plain key arrived instead",
  },
  "input.xtest-wheel": { expected: "A wheel-up report arrives", yes: "The wheel-up report arrived." },
  "modes.application-cursor": {
    sides: {
      app: {
        expected: "The Up key changes its code",
        yes: "The Up key sent the right code in both modes.",
        no: "The Up key doesn’t change its code",
      },
      lib: { expected: "The mode is on", yes: "The mode was turned on.", no: "The mode isn’t on" },
    },
  },
  "modes.auto-wrap": {
    expected: "The extra character starts the next row while auto-wrap is on",
    yes: "The character wrapped to the next row.",
  },
  "reset.method": {
    expected: "The text is gone and the cursor is at the top left",
    yes: "The reset cleared the text and left the cursor at the top left.",
  },
  "reset.ris": {
    sides: {
      app: { expected: "The cursor is back at the top left", yes: "The cursor went back to the top left." },
      lib: { expected: "The text is gone and the cursor is at the top left", yes: "The reset cleared the text." },
    },
  },
  "sgr.bold": { expected: "The text is drawn bold", yes: "The text was drawn bold." },
  "sgr.reverse video": { expected: "The text and background colors are swapped", yes: "The colors were swapped." },
  "sgr.selective-reset.italic": {
    expected: "The new text is bold and no longer italic",
    yes: "Italic was turned off and bold stayed.",
  },
  "sgr.underline.single": { expected: "The text has one underline", yes: "The text was underlined once." },
  "text.backspace": {
    sides: {
      app: { expected: "The cursor moves back one cell", yes: "The cursor moved back." },
      lib: { expected: "C replaces B", yes: "C replaced B." },
    },
  },
  "text.basic": {
    expected: "Hello is on the screen and the cursor is after it",
    yes: "Hello was drawn and the cursor followed it.",
  },
  "text.cr": {
    sides: {
      app: { expected: "The cursor is at the start of the line", yes: "The cursor went back to the start." },
      lib: { expected: "C replaces A", yes: "C replaced A." },
    },
  },
  "text.newline": { expected: "B is on the next row", yes: "B went to the next row." },
  "text.tab": { expected: "The tab reaches the stop we set", yes: "The tab reached the stop we set." },
  "text.wrap": {
    expected: "The character past the edge starts the next row",
    yes: "The character wrapped to the next row.",
  },
  "unicode.tab-stops": { expected: "B lands on the tab stop we set", yes: "B landed on the tab stop." },
}

/** Which sentence family a test's card speaks: a mode question, an arrival, or an environment read. */
const WORDING_KIND: ReadonlyArray<readonly [RegExp, "mode" | "arrival" | "environment"]> = [
  [
    /^(?:device\.decrpm|modes\.(?:decsclm|color-scheme-reporting|synchronized-output)|extensions\.(?:kitty-keyboard(?:$|\.)|osc5522-clipboard))$/,
    "mode",
  ],
  [/^input\./, "arrival"],
  [/^modes\.(?:mouse|bracketed-paste|focus-tracking|utf8-mouse)/, "arrival"],
  [
    /^extensions\.(?:osc99-kitty-notify|osc777-notify|notifications|clipboard-paste|osc52-clipboard|kitty-click-events)$/,
    "arrival",
  ],
  [/^(?:extensions\.osc7577-token|device\.env-kitty|device\.term-features)$/, "environment"],
]

function failingActual(
  model: CardModel,
  kind: "mode" | "arrival" | "environment" | undefined,
  who: string,
  featureId: string,
): string | undefined {
  const received = model.received
  switch (model.unknownCommand) {
    case "library":
      return "The library reports it as unhandled"
    case "multiplexer":
      return "The multiplexer didn’t pass it on"
    case "terminal-unknown":
      return "The terminal’s log says: unknown command"
    case "terminal-ignored":
      return "The terminal’s log says: ignored"
  }
  if (received?.silent === true || received?.codeMuted === "nothing") return `${who} didn’t answer`
  if (kind === "arrival" && received?.nothingArrived === true) return "Nothing arrived"
  if (received?.modeValue === "0") return "It doesn’t know this mode"
  if (received?.modeValue === "4") return "The mode is always off"
  if (received?.modeValue === "2" && kind === "mode") return "The mode stays off"
  if (received?.unchanged === true) return "Nothing changed"
  if (received?.cursor) return `The cursor is in row ${received.cursor.row}, column ${received.cursor.column}`
  if (kind === "environment" && received?.withheld === true)
    return featureId === "extensions.osc7577-token" ? "The token isn’t valid" : "The variable has no valid token"
  return undefined
}

/** The words a card gives for a measured test: Expected, the answer line, and the top line for pass and fail. */
function applyTestSentences(model: CardModel, featureId: string, subjectKind: string | undefined): CardModel {
  const side = subjectKind === "lib" ? "lib" : subjectKind === "mux" ? "mux" : "app"
  const table = TEST_SENTENCES[featureId]
  const entry = table && "sides" in table ? table.sides[side] : table
  if (!model.measured || !model.verdict) return model
  if (model.verdict.tone === "ok" && model.received?.ownSentence === true) return model
  const who = subjectKind === "lib" ? "The library" : subjectKind === "mux" ? "The multiplexer" : "The terminal"
  const tone = model.verdict.tone
  const kind = WORDING_KIND.find(([pattern]) => pattern.test(featureId))?.[1]
  const modeNoun = /^extensions\.kitty-keyboard/.test(featureId) ? "this setting" : "the mode"
  const asked = Boolean(entry && "asked" in entry)
  const expected = !entry
    ? undefined
    : asked && entry && "asked" in entry
      ? kind === "mode"
        ? `An answer that ${modeNoun} is on`
        : (entry.expected ?? `An answer with ${entry.asked}`)
      : "expected" in entry
        ? entry.expected
        : undefined
  const withExpected: CardModel =
    !model.expected ||
    !expected ||
    model.expected.words === expected ||
    (subjectKind === "lib" && !RULE12_SENTENCES.has(featureId))
      ? model
      : { ...model, expected: { ...model.expected, words: expected } }
  if (tone === "ok") {
    if (!entry) return model
    const yes = asked ? (entry.yes ?? `The terminal answered with ${entry.asked}.`) : entry.yes
    const text = who === "The terminal" ? yes : yes.replace(/^The terminal /, `${who} `)
    return { ...withExpected, verdict: { tone, text }, closing: text }
  }
  const keypadPlain =
    featureId === "modes.application-keypad" && model.received?.code?.trim() === "+"
      ? "The + key still sends a plain +"
      : undefined
  const sentence =
    failingActual(model, kind, who, featureId) ??
    keypadPlain ??
    entry?.no ??
    (asked ? "It answered with something else" : entry ? model.received?.words : undefined)
  if (!sentence) return withExpected
  const plain = sentence.replace(/\.+$/, "")
  return {
    ...withExpected,
    ...(model.received && model.received.isLog !== true && kind !== "environment"
      ? { received: { ...model.received, words: plain } }
      : {}),
    verdict: { tone, text: `${plain}.` },
    closing: `${plain}.`,
  }
}

/**
 * The top line the card prints. The sentence table's own line wins for every test it covers; otherwise a Supported
 * card whose test wrote its own sentence gives it, and an Unsupported card gives Received's sentence when a picture
 * or bytes show the rest. The card model decides here, so the component only prints `verdict.text`.
 */
function applyTopLine(model: CardModel, featureId: string, hasPicture: boolean): CardModel {
  const { received, verdict } = model
  if (!verdict) return model
  const useReceived =
    Boolean(received?.words) &&
    received?.ownSentence === true &&
    !TEST_SENTENCES[featureId] &&
    (verdict.tone === "no"
      ? (hasPicture || Boolean(received?.code || received?.codeMuted)) && !/^[“"]/.test(received?.words ?? "")
      : true)
  const top = useReceived ? received!.words : verdict.text
  return { ...model, topLine: top }
}

interface BuildCardInput {
  readonly status: AppCellStatus | undefined
  readonly featureId: string
  readonly featureName: string
  readonly shortSubjectName?: string
  readonly subjectKind?: string
  readonly assertionType?: string
  readonly declaredSequence?: string
  readonly expectedSentence?: string
  readonly derived?: boolean
  readonly derivedParts?: {
    readonly parts: ReadonlyArray<{ readonly feature: string; readonly name: string; readonly status?: string }>
    readonly words: string
  }
  readonly reason?: string
  readonly untestableCause?: string
  readonly traceEvidence?: readonly string[]
  readonly logLine?: string
  readonly clipboardRead?: string
  readonly exchange?: ExchangeInput
  readonly parserState?: unknown
  readonly captures?: TraceCaptures
  readonly hasExpectedPicture?: boolean
  /** True when the card shows a picture beside its words; an Unsupported card then gives Received's sentence as its reason. */
  readonly hasPicture?: boolean
  /** Per-context statuses when `status === "differs-by-context"`. */
  readonly joinedFrom?: ReadonlyArray<{ readonly context: string; readonly status: string }>
}

function buildCardModelInner(input: BuildCardInput): CardModel {
  const {
    status,
    featureId,
    featureName,
    shortSubjectName,
    subjectKind,
    assertionType,
    declaredSequence,
    expectedSentence,
    derived,
    derivedParts,
    reason,
    untestableCause,
    traceEvidence,
    logLine,
    clipboardRead,
    exchange,
    parserState,
    captures,
    joinedFrom,
  } = input

  const unhandledState =
    parserState && typeof parserState === "object" && !Array.isArray(parserState)
      ? (parserState as { unhandled?: { target?: { code?: unknown } } }).unhandled
      : undefined
  const recordText = [traceEvidence?.[0], traceEvidence?.[1], reason].filter(Boolean).join(" ")
  const unknownCommand: CardModel["unknownCommand"] =
    (subjectKind === "lib" || subjectKind === "mux") &&
    (typeof unhandledState?.target?.code === "string" || /reported this sequence as unhandled/i.test(reason ?? ""))
      ? "library"
      : /multiplexer[^.]{0,100}(?:did not|does not|didn[’']t|doesn[’']t)[^.]{0,60}(?:forward|pass)/i.test(recordText)
        ? "multiplexer"
        : logLine && /unknown|unhandled|not (?:recognized|supported|handled|implemented)/i.test(logLine)
          ? "terminal-unknown"
          : logLine && /ignor/i.test(logLine)
            ? "terminal-ignored"
            : undefined

  // Non-measured: No result yet
  if (status === undefined || status === "probe-todo" || status === "probe-invalid" || status === "probe-conflict") {
    return {
      measured: false,
      steps: [],
      readouts: [],
      closing: categoryOf(undefined, featureId).meaning,
      truncated: false,
    }
  }

  // Not graded: App only (#38772). Before any step building, so no library-card rule reads it (@dev/4 b4393d7f).
  if (status === "app-only") {
    return {
      measured: false,
      steps: [],
      readouts: [],
      closing: reason ?? "App only: a library is not graded on this feature.",
      truncated: false,
    }
  }

  // Non-measured: Untestable (Rule 7: every Untestable card MUST give a specific reason)
  if (status === "untestable") {
    const cleanReview = reason
      ?.replace(/^untestable by review \d{4}-\d{2}-\d{2}:\s*/i, "")
      .replace(/^Untestable(?:\s*\([^)]+\))?:\s*/i, "")
      .trim()
    const causeSlug = untestableCause ?? inferUntestableCauseFallback(featureId, subjectKind)
    // "Setting the base color did not take effect" is only true when a starting color was read. When the probe's
    // starting-color question went unanswered, that is the reason, whatever was written after it (#38777).
    const unansweredColorQuery =
      causeSlug === "prereq-color-setup-absent" && featureId !== "sgr.underline-color-reset"
        ? unansweredColorQueryCode(exchange, parserState)
        : undefined
    const specific = cleanReview
      ? capitalizeFirst(/[.!?]$/.test(cleanReview) ? cleanReview : `${cleanReview}.`)
      : unansweredColorQuery
        ? `${subjectKind === "lib" ? "This library" : "This terminal"} did not answer the OSC ${unansweredColorQuery} color query, so there was no starting color to change and reset.`
        : causeSlug
          ? untestableCauseExplanation(featureId, subjectKind, causeSlug, exchange)
          : ""
    return {
      measured: false,
      steps: [],
      readouts: [],
      closing: specific,
      truncated: false,
    }
  }

  // Non-measured: Derived unsupported (no panel; component renders parent link sentence)
  if (status === "unsupported" && derived) {
    return {
      measured: false,
      steps: [],
      readouts: [],
      closing: "Unsupported because its required parent feature is unsupported here.",
      truncated: false,
    }
  }

  // Non-measured: Graded from constituent parts (#39484, e.g. extensions.osc52-clipboard from osc52-write + osc52-read)
  if (derivedParts && derivedParts.parts.length > 0) {
    const composite =
      reason?.trim() ||
      `Graded from ${derivedParts.parts.map((part) => part.name).join(" and ")} in this context: ${derivedParts.words}.`
    return {
      measured: false,
      steps: [],
      readouts: [],
      closing: /[.!?]$/.test(composite) ? composite : `${composite}.`,
      truncated: false,
    }
  }

  // Non-measured: Differs by context (no panel; keep one-line explanation)
  if (status === "differs-by-context") {
    const summary =
      joinedFrom && joinedFrom.length > 1
        ? joinedFrom
            .map(
              (e) =>
                `${e.context}: ${e.status === "supported" ? "supported" : e.status === "unsupported" ? "unsupported" : e.status}`,
            )
            .join("; ") + "."
        : "Results differed across measured settings or setups."
    return {
      measured: false,
      steps: [],
      readouts: [],
      closing: summary,
      truncated: false,
    }
  }

  const singleMark: "ok" | "no" = status === "supported" ? "ok" : "no"

  let codeTruncated = false
  const trimCode = (code: string): { code: string; fullCode?: string } => {
    const t = truncateCode(code)
    if (t.truncated) {
      codeTruncated = true
      return { code: t.text, fullCode: code }
    }
    return { code: t.text }
  }

  // Measured: Headless library result (no fake bytes; words only in Expected/Received)
  if (subjectKind === "lib") {
    const fed = libraryFedBytes(exchange?.assertions, parserState)
    const fedCommands = fed ? splitRawCommands(fed).filter((c) => !c.isText) : []
    const seqTrim = fed ? trimCode(formatControlBytes(fed)) : undefined
    const fedWords =
      fed && fedCommands.length === 1 && fedCommands[0]
        ? `Feed to the library: ${explainSentCommand(fedCommands[0].raw, false).words}`
        : "Feed sequence to library parser"
    const fedWrites = exchange?.writes?.length ? exchange.writes : undefined
    // A probe that feeds nothing and asks the library's own encoder names the key it asked for (#38788).
    const encodedKey = /\blibrary key-event encoder (\S+) report\b/.exec(
      exchange?.assertions?.find((a) => a.expected)?.expected ?? "",
    )?.[1]
    const fedSteps = fedWrites ? libraryFedSteps(fedWrites, featureId, declaredSequence, trimCode) : undefined
    const libSteps: CardStepRow[] = fedSteps
      ? fedSteps.steps
      : encodedKey && !fed
        ? [{ num: 1, code: encodedKey, words: `Ask the library's own key encoder for key ${encodedKey}` }]
        : seqTrim
          ? [
              {
                num: 1,
                code: seqTrim.code,
                ...(seqTrim.fullCode ? { fullCode: seqTrim.fullCode } : {}),
                words: fedWords,
              },
            ]
          : [
              {
                num: 1,
                code: "",
                codeMuted: "not recorded",
                words: `This run did not record the exact bytes. The test sends ${testSubjectName(featureName)}.`,
              },
            ]
    const rawLibSummary =
      sanitizeCardText(summarizeLibraryState(parserState, traceEvidence, { keepDa1Reply: isDa1Feature(featureId) })) ??
      "State recorded in parser buffer"
    const libTarget = exchange?.assertions
      ?.map((a) =>
        /\b(?:cursor\s+)?row\s*=?\s*(\d+)\s*,\s*(?:col|column)\s*=?\s*(\d+)(\s*\(0-based\))?/i.exec(a.expected),
      )
      .find((m): m is RegExpExecArray => Boolean(m))
    const libTargetWords = libTarget
      ? `Cursor at row ${Number(libTarget[1]) + (libTarget[3] ? 1 : 0)}, column ${Number(libTarget[2]) + (libTarget[3] ? 1 : 0)}`
      : undefined
    // The one function names the reads the verdict compared; when it cannot, the card says only that the library
    // stored what the test expected, and the stored values stay in Details.
    const deciding = libraryDecidingText(parserState, status === "supported", featureId)
    const controlParts = typeof parserState === "string" ? splitRawCommands(parserState.trim(), true) : []
    const libState = libraryStateRecord(parserState)
    const controlOnly =
      !deciding &&
      controlParts.length > 0 &&
      !featureTestsCursorPosition(featureId) &&
      controlParts.every((part) => isDa1Reply(part.raw) || isCursorPositionReply(part.raw))
    const libCursor = libTarget
      ? ((libState && cursorRecordOf(libState)) ?? cursorOfControlReply(controlParts.map((part) => part.raw)))
      : undefined
    const libSummary =
      controlOnly && status === "unsupported" ? "No reply (answered only the control checks)" : rawLibSummary
    const libUnchanged =
      Boolean(libState && "before" in libState && "after" in libState) &&
      JSON.stringify(libState!.before) === JSON.stringify(libState!.after)
    const expected: CardExpectedRow = {
      words:
        deciding?.expected ??
        libTargetWords ??
        plainAssertionSentence(exchange?.assertions?.find((a) => a.expected)?.expected) ??
        expectedNonReplyWords({
          featureId,
          featureName,
          shortSubjectName,
          assertionType,
          subjectKind,
          isScreen: false,
          isAppLog: false,
          expectedSentence,
          sentCommands: declaredSequence ? [declaredSequence] : [],
        }),
    }
    const storedMode = (value: unknown) =>
      typeof value === "string" ? storedModeValue(value) : typeof value === "number" ? String(value) : undefined
    const libModeValue = [libState?.setReply, libState?.setMode].map(storedMode).find((value) => value !== undefined)
    const received: CardReceivedRow = {
      words: deciding?.received ?? capitalizeFirst(libSummary.replace(/^Library state:\s*/i, "")),
      ...(deciding ? { ownSentence: true } : {}),
      ...(controlOnly ? { silent: true } : {}),
      ...(libModeValue ? { modeValue: libModeValue } : {}),
      ...(libCursor ? { cursor: libCursor } : {}),
      ...(exchange?.unchanged === true || libUnchanged ? { unchanged: true } : {}),
      ...(exchange?.withheldReply === true ? { withheld: true } : {}),
    }
    const closing =
      deciding?.closing ??
      (status === "supported"
        ? "The library stored what we expected."
        : "The library did not store what the test expected.")
    const verdict: CardVerdict = { tone: status === "supported" ? "ok" : "no", text: closing }
    const readout: CardReadoutRow = {
      label: "Library says",
      text: deciding ? [deciding.received, ...deciding.history].join("; ") : libSummary,
      code: "",
      codeMuted: "read directly",
      mark: singleMark,
    }
    return {
      measured: true,
      unknownCommand,
      steps: libSteps,
      ...(fedSteps && fedSteps.droppedPlumbing > 0 ? { stepsNote: STEPS_PLUMBING_NOTE } : {}),
      expected,
      received,
      verdict,
      readouts: [readout],
      readout,
      closing,
      truncated: codeTruncated,
    }
  }

  // Measured: Process environment check (zero bytes sent; words only in Expected/Received)
  if (assertionType === "process_environment") {
    const { variable, secret } = environmentRead(featureId)
    const ev = sanitizeCardText(traceEvidence?.[0]) ?? (status === "supported" ? "value set" : "not set")
    // A secret is never parsed out of the evidence text; its card says only set, not set, or set but malformed.
    const valMatch =
      status === "supported" && !secret
        ? new RegExp(`${variable}(?:=|\\s+was\\s+(?:set\\s+to\\s+)?)([^\\s.,]+)`, "i").exec(ev)
        : null
    const val = valMatch?.[1] && !/^(?:not|unset|absent)$/i.test(valMatch[1]) ? valMatch[1] : undefined
    const setButRefused = secret && status !== "supported" && !/\bnot set\b/i.test(ev)
    const receivedWords = val
      ? `${variable}=${val}`
      : status === "supported"
        ? `${variable} was set`
        : setButRefused
          ? `${variable} was set, but not as a valid token`
          : `${variable} was not set`
    const expected: CardExpectedRow = { words: `${variable} environment variable set` }
    const received: CardReceivedRow = { words: receivedWords }
    const verdict = buildStyle5Verdict({
      status,
      featureId,
      shortSubjectName,
      subjectKind,
      assertionType,
      sawDecrqm: false,
      saveRestore: false,
      isScreen: false,
      isAppLog: false,
      hasEndMarkerProof: false,
      hadNullQuery: false,
      replyCount: 0,
      sentCommands: [],
    })
    const readout: CardReadoutRow = {
      label: variable,
      text: val ? `“${val}”` : status === "supported" || setButRefused ? "set" : "not set",
      code: "",
      codeMuted: "read directly",
      mark: singleMark,
    }
    return {
      measured: true,
      steps: [{ num: 1, code: "", codeMuted: "no bytes", words: `Read ${variable} at launch` }],
      expected,
      received,
      verdict,
      readouts: [readout],
      readout,
      closing: verdict.text,
      truncated: false,
    }
  }

  // Measured: Input-bytes probes (pixel mouse 1016, bracketed paste, modifyOtherKeys, mouse modes, etc.)
  if (assertionType === "input_bytes") {
    const built = buildInputBytesModel({
      status,
      featureId,
      featureName,
      shortSubjectName,
      declaredSequence,
      exchange,
      trimCode,
    })
    const readout = built.readouts[0]
    const contextNote = codeTruncated ? "Long data is shortened with …; Details shows all of it." : undefined
    return {
      measured: true,
      replyFamily: true,
      steps: built.steps,
      expected: built.expected,
      received: built.received,
      verdict: built.verdict,
      readouts: built.readouts,
      ...(readout ? { readout } : {}),
      closing: built.verdict.text,
      ...(contextNote ? { contextNote } : {}),
      truncated: codeTruncated,
    }
  }

  // Flatten ordered writes & queries from trace exchange
  const rawSteps: Array<{ kind: "write" | "query"; sequence: string; match?: string[] | null }> = []
  if (exchange?.events && exchange.events.length > 0) {
    for (const ev of exchange.events) {
      if ((ev.kind === "write" || ev.kind === "query") && typeof ev.sequence === "string" && ev.sequence.length > 0) {
        rawSteps.push({ kind: ev.kind, sequence: ev.sequence, match: ev.match })
      }
    }
  } else if (exchange) {
    for (const w of exchange.writes ?? []) if (w.length > 0) rawSteps.push({ kind: "write", sequence: w })
    for (const q of exchange.queries ?? []) {
      if (q.sequence.length > 0) rawSteps.push({ kind: "query", sequence: q.sequence, match: q.match })
    }
  }

  const hasCaptures = Boolean(captures?.observed || captures?.textCells)
  const isScreen = hasCaptures || assertionType === "screenshot" || assertionType === "visual"
  // A screenshot/visual row is decided by the screen. A reply read along the way (a DECRQM mode read, a DECRQSS style
  // report) is context: a grey step carrying its own answer, never the Expected/Received pair under the verdict (#38757).
  // A few reply-typed rows are graded on a picture too — their probe compares frames and the replies only acknowledge
  // the command — and for those the screen decides the card as well.
  const screenGraded =
    assertionType === "screenshot" || assertionType === "visual" || SCREEN_GRADED_REPLY_FEATURES.has(featureId)
  const isAppLog = Boolean(logLine)
  const hasAppLogPlumbing = isAppLog || rawSteps.some((s) => /\x1b\](?:7654|7655);/.test(s.sequence))
  const isNonReplyStateProbe =
    assertionType === "clipboard" || assertionType === "notification" || assertionType === "buffer_state"
  const isNonCursorOscProbe =
    featureId.includes("osc52") ||
    (featureId.startsWith("extensions.osc") && featureId !== "extensions.osc66-text-sizing")
  const isTitleOrCwdCalibrationProbe =
    featureId === "extensions.osc2-title" ||
    featureId === "extensions.osc0-icon-title" ||
    featureId === "extensions.osc1-icon" ||
    featureId === "extensions.osc7-cwd"
  const da1Feature = isDa1Feature(featureId)
  const keepResets = featureTestsReset(featureId)
  const keepCursorMoves = featureTestsCursorPosition(featureId)
  const saveRestore = isSaveRestoreFeature(featureId)
  const underTestPattern = declaredCommandPattern(declaredSequence)
  const isUnderTest = (raw: string): boolean => Boolean(underTestPattern?.test(raw))

  const hasScaffolding = rawSteps.some((s) => isCollectorScaffoldingWrite(s.sequence))
  // Risk #1 invariant: never filter out any query step when trimming capture scaffolding (except CPR sync barriers on app-log/clipboard/non-cursor OSC/screen/state probes).
  let activeSteps = rawSteps.filter((s) => {
    if (
      (hasAppLogPlumbing || isNonReplyStateProbe || isNonCursorOscProbe || isScreen) &&
      s.kind === "query" &&
      s.sequence === "\x1b[6n" &&
      !keepCursorMoves
    ) {
      return false
    }
    // A harness write that is itself the command under test (DECTCEM hide on cursor.hide) stays (#38777).
    return s.kind === "query" || !isCollectorScaffoldingWrite(s.sequence) || isUnderTest(s.sequence)
  })

  // Collapse calibration/control/negative/restore writes on window-title/icon/cwd probes (Rule 6)
  if (isTitleOrCwdCalibrationProbe && activeSteps.length > 1) {
    const negIdx = activeSteps.findIndex((s) => /\x1b\]7654;/.test(s.sequence))
    const preNeg = negIdx >= 0 ? activeSteps.slice(0, negIdx) : activeSteps
    const targetWrites = preNeg.filter(
      (s) => s.kind === "write" && !/terminfo-(?:title|cwd)-control-/i.test(s.sequence),
    )
    const queriesOnly = activeSteps.filter((s) => s.kind === "query")
    // The write carrying the declared command (OSC 0 or OSC 1, not an OSC 2 setter sent beside it) is the one shown.
    const declaredWrite = targetWrites.find((s) => splitRawCommands(s.sequence).some((c) => isUnderTest(c.raw)))
    const chosen = declaredWrite ?? targetWrites[0] ?? preNeg.find((s) => s.kind === "write")
    activeSteps = [...(chosen ? [chosen] : []), ...queriesOnly]
  }

  const frameZeros: number[] = []
  let lastFrame: string | undefined
  activeSteps.forEach((s, i) => {
    const frame = s.kind === "write" ? /^\x1b\[\d+;1H(\d)$/u.exec(s.sequence)?.[1] : undefined
    if (frame === undefined) return
    if (frame === "0" && lastFrame !== "0") frameZeros.push(i)
    lastFrame = frame
  })
  const part = captures?.part
  const w0Idx = part && frameZeros.length === part.of ? frameZeros[part.index]! : (frameZeros[0] ?? -1)
  const w1Idx =
    w0Idx >= 0
      ? activeSteps.findIndex((s, i) => i > w0Idx && s.kind === "write" && /^\x1b\[\d+;1H1$/u.test(s.sequence))
      : -1
  if (w0Idx >= 0 && w1Idx > w0Idx) {
    const targetWindow = activeSteps.slice(w0Idx + 1, w1Idx).filter((s) => !/^\x1b\[\d+;1H$/u.test(s.sequence))
    // The first frame window is the target only when it holds the command under test; otherwise the window is a
    // calibration frame and narrowing would hide the command (SGR 0 sent in a later frame, #38777).
    const sendsUnderTest = (s: { sequence: string }) => splitRawCommands(s.sequence).some((c) => isUnderTest(c.raw))
    const windowMissesUnderTest = activeSteps.some(sendsUnderTest) && !targetWindow.some(sendsUnderTest)
    if (targetWindow.length > 0 && !windowMissesUnderTest) {
      const queriesOnly = activeSteps.filter((s) => s.kind === "query")
      activeSteps = [...targetWindow, ...queriesOnly.filter((q) => !targetWindow.includes(q))]
    }
  } else if (hasScaffolding && activeSteps.length > 2) {
    const isSgrControlWrite = (seq: string): boolean =>
      /AaBb 0123456789/u.test(seq) &&
      (/\x1b\[99m/.test(seq) ||
        (!featureId.includes("inverse") && /\x1b\[7m/.test(seq)) ||
        (!featureId.includes("underline") && /\x1b\[4m/.test(seq)))
    const filtered = activeSteps.filter((s) => s.kind === "query" || !isSgrControlWrite(s.sequence))
    activeSteps = filtered.map((s) =>
      s.kind === "write" && /AaBb 0123456789/u.test(s.sequence)
        ? { ...s, sequence: s.sequence.replace(/\x1b\[0m\x1b\[2;1H\x1b\[1;1H\s*$/u, "\x1b[0m") }
        : s,
    )
  }

  // The frame-number markers a multi-frame probe paints between frames (`ESC [ 3;1 H 0`, then a blank) are harness
  // bookkeeping, never a step beside the command under test (#38777).
  const isFrameMarker = (s: { kind: string; sequence: string }) =>
    s.kind === "write" && /^\x1b\[\d+;1H[\d ]?$/u.test(s.sequence)
  if (underTestPattern && w0Idx >= 0) {
    activeSteps = activeSteps.filter((s) => !isFrameMarker(s))
  }

  // Detect no-reply-with-DA1-end-marker pattern
  const hadNullQuery = activeSteps.some((s) => s.kind === "query" && s.match === null)
  const da1FenceReply = activeSteps.flatMap((s) =>
    s.kind === "query" && typeof s.match?.[0] === "string" && isDa1Reply(s.match[0]) ? [s.match[0]] : [],
  )[0]
  const hasEndMarkerProof =
    !da1Feature && hadNullQuery && (Boolean(da1FenceReply) || /device check/i.test(traceEvidence?.join(" ") ?? ""))

  type StepRow = CardStepRow & {
    isQuery: boolean
    isSeed: boolean
    isContext: boolean
    raw: string
    /** The command this card's feature declares (features.json `sequence`): never cut, never grey (#38777). */
    underTest: boolean
    /** A teardown write sent after the command under test (a reset or mode restore). */
    teardown?: boolean
    /** Reply parts this query row received (indices into replyParts). */
    replyFrom?: number
    replyTo?: number
  }
  const writeSteps: CardStepRow[] = []
  const querySteps: CardStepRow[] = []
  const orderedSteps: StepRow[] = []
  const sentCommands: string[] = []
  const queryCommands: string[] = []
  let pendingSaveCup: string | undefined
  let savedCupPos: string | undefined
  const replyParts: Array<{ raw: string; code: string; words: string }> = []
  let queryReplyCount = 0
  let sawDecrqm = false
  let decrqmMode: string | undefined
  let replyModeValue: string | undefined

  // Every command in send order, so a cursor move can be kept when the very next command is the one under test: the
  // effect of EL, ECH, DCH and friends depends on where the cursor stands (#38777).
  const flatCommands = activeSteps.flatMap((step) =>
    splitRawCommands(step.sequence).filter((c) => da1Feature || !isDa1Fence(c.raw)),
  )
  let flatIdx = -1
  // A text feature with no declared command tests the text it writes: the sample past ASCII when there is one (the
  // plain "A" writes beside it calibrate), otherwise every text write (#38790).
  const testsWrittenText = !declaredSequence && /^(?:text\.|unicode\.|charsets\.utf8$)/.test(featureId)
  const nonAsciiText = (c: { raw: string; isText: boolean }) => c.isText && /[^\x00-\x7f]/.test(c.raw)
  const writtenSampleIsNonAscii = testsWrittenText && flatCommands.some(nonAsciiText)
  // The ligature probe's sample is the operator string ("!= -> => <= =="); its spaced and underscored controls are not.
  const testsLigatures = featureId === "extensions.font-ligatures"
  const isTextUnderTest = (c: { raw: string; isText: boolean }): boolean =>
    testsLigatures
      ? c.isText && /[^\s\w]{2}/.test(c.raw)
      : testsWrittenText && c.isText && c.raw.trim().length > 0 && (!writtenSampleIsNonAscii || nonAsciiText(c))
  // A scrollback feature with no declared command tests the lines it writes: one row per run of numbered lines
  // ("line 0" to "line 34") and one per run of a repeated filler line, never a CR LF row per line (#38790,
  // @cpo/term de466ce4: "Scrollback names the lines written").
  const writtenLineRowsAt = new Map<(typeof activeSteps)[number], StepRow[]>()
  const writtenLineSteps = new Set<(typeof activeSteps)[number]>()
  if (!declaredSequence && featureId.startsWith("scrollback.")) {
    // Lines may lead or trail with CR LF and sit inside a synchronized-output wrapper (ESC [ ? 2026 h … l).
    const lineText = (s: (typeof activeSteps)[number]) => s.sequence.replace(/^\x1b\[\?2026h|\x1b\[\?2026l$/g, "")
    const isLineWrite = (s: (typeof activeSteps)[number]) =>
      s.kind === "write" && lineText(s).includes("\r\n") && /^[^\x1b]*$/.test(lineText(s))
    const blocks: Array<{ head: (typeof activeSteps)[number]; lines: string[] }> = []
    let prevWasLines = false
    for (const s of activeSteps) {
      if (!isLineWrite(s)) {
        prevWasLines = false
        continue
      }
      writtenLineSteps.add(s)
      const lines = lineText(s)
        .split("\r\n")
        .filter((l) => l.length > 0)
      const block = blocks[blocks.length - 1]
      if (prevWasLines && block) block.lines.push(...lines)
      else blocks.push({ head: s, lines })
      prevWasLines = true
    }
    const numbered = (line: string) => /^(.*?)(\d+)$/.exec(line)?.[1]
    const anyNumbered = blocks.some((b) => b.lines.some((l) => numbered(l) !== undefined))
    for (const block of blocks) {
      const groups: string[][] = []
      for (const line of block.lines) {
        const group = groups[groups.length - 1]
        const first = group?.[0]
        const sameRun =
          first !== undefined && (numbered(line) !== undefined ? numbered(first) === numbered(line) : first === line)
        if (group && sameRun) group.push(line)
        else groups.push([line])
      }
      writtenLineRowsAt.set(
        block.head,
        groups.map((lines) => {
          const first = lines[0] ?? ""
          const last = lines[lines.length - 1] ?? ""
          const isNumbered = numbered(first) !== undefined && lines.length > 1
          const code = isNumbered ? `${first} … ${last}` : lines.length > 1 ? `${first} ×${lines.length}` : first
          const words = isNumbered
            ? `Lines written: “${first}” to “${last}”, ${lines.length} lines`
            : lines.length > 1
              ? `Lines written: “${first}” ×${lines.length}`
              : `Line written: “${first}”`
          const filler = !isNumbered && anyNumbered
          const trimmedLines = trimCode(code)
          return {
            num: 0,
            code: trimmedLines.code,
            ...(trimmedLines.fullCode ? { fullCode: trimmedLines.fullCode } : {}),
            ...(filler ? { setup: true } : {}),
            words,
            isQuery: false,
            isSeed: filler,
            isContext: false,
            raw: lines.join("\r\n"),
            underTest: !filler,
          }
        }),
      )
    }
  }
  const positionsCommandUnderTest = (): boolean => {
    for (let j = flatIdx + 1; j < flatCommands.length; j++) {
      const next = flatCommands[j]
      if (!next || /^\x1b\[\d*(?:;\d*)?H$/.test(next.raw)) continue
      return isUnderTest(next.raw)
    }
    return false
  }

  for (const step of activeSteps) {
    if (writtenLineSteps.has(step)) {
      flatIdx += splitRawCommands(step.sequence).length
      for (const row of writtenLineRowsAt.get(step) ?? []) {
        const numbered = { ...row, num: orderedSteps.length + 1 }
        orderedSteps.push(numbered)
        writeSteps.push(numbered)
      }
      continue
    }
    const cmds = splitRawCommands(step.sequence)
    const isQuery = step.kind === "query"
    const stepFirstRow = orderedSteps.length
    for (let cmdIdx = 0; cmdIdx < cmds.length; cmdIdx++) {
      const cmd = cmds[cmdIdx]
      if (!cmd) continue
      if (!da1Feature && isDa1Fence(cmd.raw)) continue
      flatIdx++
      if (hasAppLogPlumbing && isAppLogCalibrationCmd(cmd.raw, featureId)) continue
      const underTest = (!cmd.isText && isUnderTest(cmd.raw)) || (!isQuery && isTextUnderTest(cmd))
      // A cursor placement right before the command under test is where that command acts: keep it as setup.
      const placesUnderTest =
        !isQuery && !underTest && /^\x1b\[\d*(?:;\d*)?H$/.test(cmd.raw) && positionsCommandUnderTest()
      if (!isQuery && !underTest && !placesUnderTest) {
        if (!keepResets && isResetOrClearCommand(cmd.raw)) continue
        if (orderedSteps.length === 0 && (cmd.raw === "\x0f" || cmd.raw === "\x1b(B" || cmd.raw === "\x1b)B")) continue
        if (!keepResets && cmd.raw === "\x1b[2K") continue
        const cupMatch = /^\x1b\[(\d+);(\d+)H$/.exec(cmd.raw)
        if (cupMatch) {
          if (!keepCursorMoves) continue
          if (saveRestore && orderedSteps.length === 0 && !pendingSaveCup) {
            pendingSaveCup = `${cupMatch[1]};${cupMatch[2]}`
            savedCupPos = pendingSaveCup
            continue
          }
          const nextCmd = cmds[cmdIdx + 1]
          if (nextCmd?.isText && featureId.startsWith("editing.")) {
            const textStr = nextCmd.raw.trim()
            if (textStr) {
              const combinedRaw = `${formatControlBytes(cmd.raw)} ${textStr}`
              const trimmedPair = trimCode(combinedRaw)
              const pairRow: StepRow = {
                num: orderedSteps.length + 1,
                code: trimmedPair.code,
                ...(trimmedPair.fullCode ? { fullCode: trimmedPair.fullCode } : {}),
                setup: true,
                words: `Draw “${textStr}” at ${cupMatch[1]};${cupMatch[2]}`,
                isQuery: false,
                isSeed: true,
                isContext: false,
                raw: cmd.raw,
                underTest: false,
              }
              orderedSteps.push(pairRow)
              writeSteps.push(pairRow)
              cmdIdx++
              flatIdx++
              continue
            }
          }
          if (featureId.startsWith("editing.") && (!nextCmd || !nextCmd.isText)) {
            continue
          }
        }
        if (cmd.isText && hasCaptures && featureId.startsWith("sgr.")) continue
      }
      // A run of CR / LF line plumbing is one move down, never a dozen rows (#38777).
      let raw = cmd.raw
      if (!isQuery && /^[\r\n]+$/.test(raw)) {
        for (let next = cmds[cmdIdx + 1]; next && /^[\r\n]+$/.test(next.raw); next = cmds[cmdIdx + 1]) {
          cmdIdx++
          flatIdx++
          raw += next.raw
        }
      }
      sentCommands.push(raw)
      if (isQuery) queryCommands.push(raw)
      const decrqmMatch = DEC_MODE_QUERY.exec(raw)
      if (decrqmMatch) {
        sawDecrqm = true
        decrqmMode = decrqmMatch[2]
      }

      const newLines = (raw.match(/\n/g) ?? []).length
      const crlfRun = /^(?:\r\n)+$/.test(raw) && newLines > 1
      const rawCode = crlfRun ? `CR LF ×${newLines}` : cmd.isText ? raw.trim() : formatControlBytes(raw)
      if (!rawCode) continue
      let words = crlfRun
        ? `Move down ${newLines} lines`
        : underTest && cmd.isText
          ? `${textWrittenWords(raw.trim())}${testsLigatures ? ", in the terminal's configured font" : ""}`
          : explainSentCommand(raw, cmd.isText, hasCaptures).words
      if (pendingSaveCup && (raw === "\x1b7" || raw === "\x1b[s")) {
        words = `Save the cursor at ${pendingSaveCup}`
        pendingSaveCup = undefined
      }
      const trimmed = trimCode(rawCode)
      // Deduplicate identical consecutive or app-log/SGR duplicate non-query write steps.
      const prev = orderedSteps[orderedSteps.length - 1]
      if (!isQuery && prev && !prev.isQuery && prev.code === trimmed.code && prev.words === words) continue
      if (
        !isQuery &&
        !underTest &&
        (featureId.startsWith("sgr.") || isAppLog || isTitleOrCwdCalibrationProbe) &&
        orderedSteps.some((r) => !r.isQuery && r.words === words)
      ) {
        continue
      }
      const isSeed = !isQuery && !underTest && (cmd.isText || /^\x1b\[\d*(?:;\d*)?H$/.test(raw))
      const row: StepRow = {
        num: orderedSteps.length + 1,
        code: trimmed.code,
        ...(trimmed.fullCode ? { fullCode: trimmed.fullCode } : {}),
        ...(isSeed ? { setup: true } : {}),
        words,
        isQuery,
        isSeed,
        isContext: screenGraded && isQuery && isQuestionWords(words),
        raw,
        underTest,
      }
      orderedSteps.push(row)
      if (isQuery) querySteps.push(row)
      else writeSteps.push(row)
    }

    if (isQuery && typeof step.match?.[0] === "string" && step.match[0].length > 0) {
      let stepAddedReply = false
      const stepFirstReply = replyParts.length
      for (const part of splitRawCommands(step.match[0], true)) {
        if (!da1Feature && isDa1Reply(part.raw)) continue
        const decrpmMatch = DEC_MODE_REPORT.exec(part.raw)
        if (decrpmMatch) {
          decrqmMode ??= decrpmMatch[2]
          replyModeValue ??= decrpmMatch[3]
        }
        const rawCode = part.isText ? part.raw : formatControlBytes(part.raw)
        if (!rawCode) continue
        replyParts.push({
          raw: part.raw,
          code: rawCode,
          words: part.isText ? `“${part.raw}”` : explainReplyCommand(part.raw).words,
        })
        stepAddedReply = true
      }
      if (stepAddedReply) {
        queryReplyCount += 1
        for (let idx = orderedSteps.length - 1; idx >= stepFirstRow; idx--) {
          const askRow = orderedSteps[idx]
          if (askRow?.isQuery) {
            orderedSteps[idx] = { ...askRow, replyFrom: stepFirstReply, replyTo: replyParts.length }
            break
          }
        }
      }
    }
  }

  // The command under test, and the read that decides it: the last query sent after the last command under test (a
  // save, a move, then the read after the restore is the one graded).
  // When the commands under test are themselves queries (a position or ID report), each of their replies decides.
  const firstUnderTestIdx = orderedSteps.findIndex((r) => r.underTest)
  let lastUnderTestIdx = -1
  orderedSteps.forEach((r, idx) => {
    if (r.underTest) lastUnderTestIdx = idx
  })
  const underTestAreQueries = firstUnderTestIdx >= 0 && orderedSteps.some((r) => r.underTest && r.isQuery)
  let decisiveIdx = -1
  if (firstUnderTestIdx >= 0 && !underTestAreQueries) {
    orderedSteps.forEach((r, idx) => {
      if (idx > lastUnderTestIdx && r.isQuery) decisiveIdx = idx
    })
  }
  const decisiveRow = decisiveIdx >= 0 ? orderedSteps[decisiveIdx] : undefined
  const decisiveReplies =
    decisiveRow?.replyFrom !== undefined ? replyParts.slice(decisiveRow.replyFrom, decisiveRow.replyTo) : undefined
  // Writes after the command under test that only reset or restore state are teardown.
  if (firstUnderTestIdx >= 0) {
    orderedSteps.forEach((r, idx) => {
      if (idx > lastUnderTestIdx && !r.isQuery && !r.underTest && isTeardownWrite(r.raw)) {
        orderedSteps[idx] = { ...r, teardown: true }
      }
    })
  }
  // A question that is not the deciding read carries its own answer, so the reader sees what each check returned.
  const answerOf = (r: StepRow): string | undefined =>
    r.replyFrom !== undefined
      ? replyParts
          .slice(r.replyFrom, r.replyTo)
          .map((p) => p.words)
          .join(", ")
      : undefined
  if (decisiveRow && !screenGraded) {
    orderedSteps.forEach((r, idx) => {
      if (!r.isQuery || idx === decisiveIdx) return
      const answer = answerOf(r)
      if (answer) orderedSteps[idx] = { ...r, words: `${r.words} → ${answer}` }
    })
  }

  // A screenshot-graded row is decided by the screen: a mode or style question asked along the way is not part of
  // the result, so it is not shown at all, never beside a green pass as "No reply" or "Not recognized" (#38777).
  // An acknowledged command (a Kitty graphics transmit) is a command, not a question, and stays.
  const visiblePool = screenGraded ? orderedSteps.filter((r) => !r.isContext) : orderedSteps
  // On a card with more steps than fit, a command under test the probe sends several times in a row, byte for byte,
  // reads once with its count ("ESC H ×16"), so the run never fills the card and pushes out the steps around it
  // (#38818, @cpo/term de466ce4). A card that fits keeps every step.
  // A run is the same write again with at most plain cursor placements between (a tab-stop reset places the cursor,
  // then sets a stop, sixteen times); any other step ends it, because a repeat after other steps is part of the order
  // the card tells. A query is never folded: each one carries its own answer.
  const isCursorPlacement = (r: StepRow): boolean =>
    !r.isQuery && !r.underTest && /^\x1b\[\d*(?:;\d*)?[Hf]$/.test(r.raw)
  const isFoldable = (r: StepRow): boolean => r.underTest && !r.isQuery
  const foldRepeatedRuns = (rows: readonly StepRow[]): StepRow[] => {
    const folded: StepRow[] = []
    let pendingPlacements: StepRow[] = []
    let runCount = 0
    let runWords = ""
    let movedInRun = false
    for (const r of rows) {
      const runHead = folded[folded.length - 1]
      if (runCount > 0 && isCursorPlacement(r)) {
        pendingPlacements.push(r)
        continue
      }
      if (runCount > 0 && runHead && isFoldable(r) && runHead.raw === r.raw && runWords === r.words) {
        runCount++
        if (pendingPlacements.length > 0) movedInRun = true
        pendingPlacements = []
        folded[folded.length - 1] = {
          ...runHead,
          code: `${r.code} ×${runCount}`,
          ...(r.fullCode ? { fullCode: `${r.fullCode} ×${runCount}` } : {}),
          ...(movedInRun ? { words: `${runWords}, ${runCount} times, each after a move to the next place` } : {}),
        }
        continue
      }
      folded.push(...pendingPlacements, r)
      pendingPlacements = []
      runCount = isFoldable(r) ? 1 : 0
      runWords = runCount > 0 ? r.words : ""
      movedInRun = false
    }
    folded.push(...pendingPlacements)
    return folded
  }
  const shownPool = visiblePool.length > 6 ? foldRepeatedRuns(visiblePool) : visiblePool

  let keptOrdered = shownPool
  let droppedPlumbing = 0
  if (shownPool.length > 6) {
    const dropsPlumbing = screenGraded || subjectKind === "lib"
    const dropPlumbing =
      dropsPlumbing && !keepCursorMoves && shownPool.some((r) => !r.isSeed && r.raw.startsWith("\x1b"))
    if (dropsPlumbing) {
      const before = shownPool.length
      keptOrdered = dropNoiseRows(shownPool, dropPlumbing)
      droppedPlumbing = before - keptOrdered.length
    }
  }
  // Grey marks true setup only (#38777). When the card names the command under test, everything sent before it is
  // setup, what follows it is the test (text drawn under the new state) unless it only resets, and a question before
  // it is context. Without a declared command, a cursor placement or text seed is setup when the card sends some
  // other command; text drawn right after a charset switch is the test, never a seed.
  const keptUnderTest = keptOrdered.findIndex((r) => r.underTest)
  const hasNonSeedWrite = keptOrdered.some((r) => !r.isSeed && !r.isQuery)
  const isCharsetSwitch = (raw: string): boolean => /^(?:\x1b[()*+][0-9A-Za-z<=>]|\x0e|\x0f)$/.test(raw)
  const shownSteps: CardStepRow[] = keptOrdered.map((r, i) => {
    let setup: boolean
    if (keptUnderTest >= 0) {
      setup = r.underTest ? false : i < keptUnderTest ? true : Boolean(r.teardown) || r.isContext
    } else {
      const prevRaw = keptOrdered[i - 1]?.raw
      const drawnUnderCharset = r.isSeed && !r.isQuery && Boolean(prevRaw && isCharsetSwitch(prevRaw))
      setup = (r.isSeed && !drawnUnderCharset && hasNonSeedWrite) || r.isContext
    }
    return {
      num: i + 1,
      code: r.code,
      ...(r.fullCode ? { fullCode: r.fullCode } : {}),
      ...(setup ? { setup: true } : {}),
      ...(r.underTest ? { underTest: true } : {}),
      words: r.words,
    }
  })

  // Add non-byte action step with explicit muted "no bytes"
  if (assertionType === "clipboard" && shownSteps.length > 0) {
    shownSteps.push({
      num: shownSteps.length + 1,
      code: "",
      codeMuted: "no bytes",
      setup: true,
      words: "Read the clipboard",
    })
  } else if (featureId === "extensions.osc7-cwd" && shownSteps.length === 0) {
    shownSteps.push({
      num: 1,
      code: "",
      codeMuted: "no bytes",
      words: "Send working folder (OSC 7) and read app state",
    })
  } else if (shownSteps.length === 0 && declaredSequence) {
    const seqTrim = trimCode(formatControlBytes(declaredSequence))
    shownSteps.push({
      num: 1,
      code: seqTrim.code,
      ...(seqTrim.fullCode ? { fullCode: seqTrim.fullCode } : {}),
      words: `Send ${featureName} sequence`,
    })
  }

  if (hasEndMarkerProof && replyParts.length === 0) {
    shownSteps.push({
      num: shownSteps.length + 1,
      code: "ESC [ c",
      setup: true,
      words: "Terminal ID check (always answered)",
    })
  }

  // Reply-family detection: bytes appear ONLY for reply families (never fake bytes for screen/log/clipboard/notification/env/lib/state).
  const isReplyFamily =
    !screenGraded &&
    !isAppLog &&
    !isNonReplyStateProbe &&
    (querySteps.length > 0 ||
      replyParts.length > 0 ||
      hadNullQuery ||
      hasEndMarkerProof ||
      assertionType === "query_reply")

  const expectedSha = (captures?.expected as { sha256?: string } | undefined)?.sha256
  const colorRepaint =
    isScreen && captures?.expected
      ? repaintColorExpectation(exchange?.assertions, {
          sameImage:
            Boolean(expectedSha) && expectedSha === (captures?.observed as { sha256?: string } | undefined)?.sha256,
          underTestCommands: flatCommands.map((c) => c.raw).filter(isUnderTest),
        })
      : undefined

  // Build Style 5 EXPECTED row
  const partWords = part?.name ? PART_WORDS[`${featureId} ${part.name}`] : undefined
  const expected: CardExpectedRow = partWords
    ? { words: partWords.expected }
    : colorRepaint && !isReplyFamily
      ? { words: colorRepaint.words }
      : isReplyFamily
        ? decidingReplyExpectation({
            featureId,
            decidingReply: exchange?.decidingReply,
            base: expectedReplyForProbe({
              featureId,
              featureName,
              sawDecrqm,
              decrqmMode,
              saveRestore,
              savedCupPos,
              sentCommands,
              queryCommands,
              assertionType,
              trimCode,
            }),
            assertions: exchange?.assertions,
            status,
            replies: replyParts,
            decisive: decisiveReplies,
            trimCode,
          })
        : {
            words: expectedNonReplyWords({
              featureId,
              featureName,
              shortSubjectName,
              assertionType,
              subjectKind,
              isScreen,
              isAppLog,
              expectedSentence,
              criterion: exchange?.assertions?.find((a) => a.expected)?.expected,
              sentCommands,
            }),
          }

  // Build Style 5 RECEIVED row (and legacy readouts array for any helper callers)
  const cleanEv0 = sanitizeCardText(traceEvidence?.[0])
  const cleanEv1 = sanitizeCardText(traceEvidence?.[1])
  const cleanEv = !isMethodDescription(cleanEv0)
    ? cleanEv0
    : cleanEv1 && !isMethodDescription(cleanEv1)
      ? cleanEv1
      : undefined
  const readouts: CardReadoutRow[] = []
  let received: CardReceivedRow
  let pointerShapeRead: string | undefined

  if (isAppLog && logLine) {
    received = { words: logLine, isLog: true }
  } else if (isReplyFamily && !screenGraded) {
    // With the command under test named, Received is the reply to the read that decides it; the other answers sit on
    // their own question rows. When the stored assertion names the read it compared, that reply wins over
    // the step-order guess: after a probe's own cleanup, the last query's reply is the wrong moment.
    const deciding = ((): Array<{ raw: string; code: string; words: string }> => {
      const raw = exchange?.decidingReply
      if (typeof raw !== "string" || raw.length === 0) return []
      return splitRawCommands(raw, true)
        .filter((part) => !isDa1Reply(part.raw))
        .flatMap((part) => {
          const code = part.isText ? part.raw : formatControlBytes(part.raw)
          if (!code) return []
          return [{ raw: part.raw, code, words: part.isText ? `“${part.raw}”` : explainReplyCommand(part.raw).words }]
        })
    })()
    const shownReplies = deciding.length > 0 ? deciding : decisiveRow ? (decisiveReplies ?? []) : replyParts
    const cursorRead = shownReplies.length > 0 && !screenGraded && featureTestsCursorPosition(featureId)
    const controlFence =
      !cursorRead &&
      (shownReplies.length > 0 ? shownReplies.every((r) => isCursorPositionReply(r.raw)) : hasEndMarkerProof)
    const replyMode =
      [...shownReplies]
        .reverse()
        .map((r) => storedModeValue(r.raw))
        .find((value) => value !== undefined) ??
      (typeof exchange?.decidingReply === "string" ? storedModeValue(exchange.decidingReply) : undefined)
    if (decisiveRow && shownReplies.length === 0 && !hasEndMarkerProof) {
      received = { codeMuted: "nothing", words: "No reply" }
      readouts.push({ label: "Reply", text: "no reply", code: "", codeMuted: "nothing", mark: singleMark })
    } else if (shownReplies.length > 0) {
      const combined = trimCode(shownReplies.map((r) => r.code).join("  "))
      const combinedWords = shownReplies.map((r) => r.words).join(", ")
      const readCursor = cursorRead ? cursorOfControlReply(shownReplies.map((r) => r.raw)) : undefined
      received = {
        code: combined.code,
        ...(combined.fullCode ? { fullCode: combined.fullCode } : {}),
        words: controlFence ? "Answered only our control questions" : combinedWords,
        ...(controlFence ? { silent: true } : {}),
        ...(replyMode ? { modeValue: replyMode } : {}),
        ...(readCursor ? { cursor: readCursor } : {}),
      }
      if (featureId === "device.decrpm") {
        const answer = [...shownReplies]
          .reverse()
          .map((r) => modeReplyValue(r.raw))
          .find((m) => m !== undefined)
        if (answer) received = { ...received, words: answer.value }
      }
      const markAllowed =
        deciding.length > 0 ||
        (!hasCaptures && (queryReplyCount <= 1 || status === "supported" || Boolean(decisiveRow)))
      readouts.push({
        label: readbackSourceLabel(featureId, assertionType),
        text: combinedWords,
        code: combined.code,
        ...(combined.fullCode ? { fullCode: combined.fullCode } : {}),
        ...(markAllowed ? { mark: singleMark } : {}),
      })
    } else if (hasEndMarkerProof) {
      const fenceTrim = da1FenceReply ? trimCode(formatControlBytes(da1FenceReply)) : { code: "ESC [ ? … c" }
      received = {
        code: fenceTrim.code,
        ...(fenceTrim.fullCode ? { fullCode: fenceTrim.fullCode } : {}),
        words: "Answered only the terminal ID check",
        silent: true,
        ...(replyMode ? { modeValue: replyMode } : {}),
      }
      readouts.push({
        label: "Reply",
        text: "answered only the terminal ID check",
        code: fenceTrim.code,
        ...(fenceTrim.fullCode ? { fullCode: fenceTrim.fullCode } : {}),
        ...(!hasCaptures ? { mark: singleMark } : {}),
      })
    } else if (exchange?.withheldReply === true) {
      received = {
        words: "Answered with a value we don’t show",
        withheld: true,
        ...(replyMode ? { modeValue: replyMode } : {}),
      }
      readouts.push({ label: "Reply", text: "a value we don't show", code: "" })
    } else if (hadNullQuery || status === "unsupported") {
      received = { codeMuted: "nothing", words: "No reply" }
      readouts.push({
        label: "Reply",
        text: "no reply",
        code: "",
        codeMuted: "nothing",
        ...(!hasCaptures ? { mark: singleMark } : {}),
      })
    } else {
      const fallbackCode = expected.code ? trimCode(expected.code) : { code: "ESC …" }
      received = {
        code: fallbackCode.code,
        ...(fallbackCode.fullCode ? { fullCode: fallbackCode.fullCode } : {}),
        words: cleanEv ? capitalizeFirst(cleanEv) : "Matched expected reply",
      }
    }
  } else if (isScreen) {
    let words: string
    const sameAsBefore = Boolean(
      cleanEv && /never changed|did not change|didn’t change|didn't change|changed nothing/i.test(cleanEv),
    )
    if (partWords) {
      words = partWords.received(status, cleanEv ?? "")
    } else if (sameAsBefore) {
      words = "Nothing changed"
    } else if (captures?.textCells) {
      words = summarizeTextCellsReceived(captures, featureId)
    } else if (cleanEv && /^(?:Those cells|It) did not change\.?$/i.test(cleanEv.trim())) {
      words =
        orderedSteps.filter((s) => s.underTest).length > 1
          ? "The commands changed nothing: the screen is the same as before them."
          : "The last command changed nothing: the screen is the same as before it."
    } else if (cleanEv && !/shown below/i.test(cleanEv)) {
      words = capitalizeFirst(cleanEv.replace(/^Those cells\b/i, "Screen cells").replace(/^It\b/i, "Screen"))
    } else if (
      status === "unsupported" &&
      (featureId === "extensions.iterm2-images" ||
        featureId === "extensions.kitty-graphics" ||
        featureId === "extensions.sixel")
    ) {
      words = "Test cell stayed blank and unchanged"
    } else if (featureId === "sgr.overline") {
      words = status === "supported" ? "Line drawn above the text" : "Plain text with no line above"
    } else {
      words = status === "supported" ? "Screen matched expected output" : "Screen did not match expected output"
    }
    received = partWords ? { words, ownSentence: true } : { words, ...(sameAsBefore ? { unchanged: true } : {}) }
    // Context replies stay readable for helper callers, never with a verdict mark: the screen decided this row.
    if (replyParts.length > 0) {
      const combined = trimCode(replyParts.map((r) => r.code).join("  "))
      readouts.push({
        label: readbackSourceLabel(featureId, assertionType),
        text: replyParts.map((r) => r.words).join(", "),
        code: combined.code,
        ...(combined.fullCode ? { fullCode: combined.fullCode } : {}),
      })
    }
  } else if (assertionType === "clipboard") {
    const nonce =
      status === "supported"
        ? (clipboardRead ??
          decodeOsc52NonceFromWrites(rawSteps.filter((s) => s.kind === "write").map((s) => s.sequence)))
        : undefined
    received = {
      words: nonce
        ? `Clipboard: ${formatShortNonce(nonce)}`
        : status === "supported"
          ? "Clipboard held the test text"
          : "Clipboard did not hold the test text",
    }
  } else if (assertionType === "notification") {
    received = status === "supported" ? { words: "a notification arrived" } : { words: "none", nothingArrived: true }
  } else if (featureId === "extensions.osc2-title" || featureId === "extensions.osc7-cwd") {
    const label = featureId === "extensions.osc2-title" ? "Window title" : "Working folder"
    const unit = featureId === "extensions.osc2-title" ? "test titles" : "test paths"
    const matched = /(\d+)\s+of\s+(\d+)\s+readings matched/i.exec(traceEvidence?.[0] ?? "")
    received = {
      words:
        status === "supported"
          ? matched
            ? `${label} matched ${matched[1]} of ${matched[2]} ${unit}`
            : `${label} updated to test text`
          : matched
            ? `${label} matched ${matched[1]} of ${matched[2]} ${unit}`
            : `${label} stayed unchanged`,
    }
  } else if (
    featureId === "extensions.osc0-icon-title" ||
    featureId === "extensions.osc1-icon" ||
    featureId === "device.xtwinops-22" ||
    featureId === "device.xtwinops-23"
  ) {
    const rawEv = sanitizeCardText(traceEvidence?.[0])
    const stripped = rawEv?.replace(/^Read the [^:]+:\s*/i, "").trim()
    received = {
      words:
        stripped && stripped !== rawEv
          ? capitalizeFirst(stripped)
          : cleanEv
            ? capitalizeFirst(cleanEv)
            : status === "supported"
              ? "Window title updated to test text"
              : "Window title stayed unchanged",
    }
  } else {
    received = {
      words: cleanEv
        ? capitalizeFirst(cleanEv.replace(/^It (?=changed|stayed|did)/, "The recorded state "))
        : status === "supported"
          ? "Matched expected terminal state"
          : "Terminal did not apply the change",
    }
  }
  // A pointer shape query is decided by the read taken after the shape was set, not by the first or restored read.
  if (featureId === "extensions.osc22-pointer" && isReplyFamily && !screenGraded) {
    const events = exchange?.events ?? []
    for (let i = 0; i < events.length; i++) {
      const write = events[i]
      const set = write?.kind === "write" ? /^\x1b\]22;([^\x07\x1b]+)\x07$/.exec(write.sequence ?? "") : null
      if (!set || set[1] === "0") continue
      const read = events[i + 1]
      const shape = read?.kind === "query" ? read.match?.[1] : undefined
      if (shape === set[1]) {
        const t = trimCode(formatControlBytes(read?.match?.[0] ?? ""))
        received = { code: t.code, ...(t.fullCode ? { fullCode: t.fullCode } : {}), words: `“${shape}”` }
        pointerShapeRead = shape
      }
    }
  }

  if (exchange?.unchanged === true)
    received =
      received.ownSentence === true
        ? { ...received, unchanged: true }
        : { ...received, words: "Nothing changed", unchanged: true }
  if (exchange?.withheldReply === true) received = { ...received, withheld: true }
  // The answer to a DECRQM question, read in the same order the closing line uses.
  const decrqmAnswer =
    sawDecrqm && !isScreen
      ? [...replyParts]
          .reverse()
          .map((r) => modeReplyValue(r.raw))
          .find((m) => m !== undefined)
      : undefined
  let verdict = buildStyle5Verdict({
    status,
    featureId,
    shortSubjectName,
    subjectKind,
    assertionType,
    sawDecrqm,
    decrqmAnswered: decrqmAnswer !== undefined,
    saveRestore,
    isScreen,
    isAppLog,
    hasEndMarkerProof,
    hadNullQuery,
    replyCount: replyParts.length,
    sentCommands,
  })
  // Rule 9: never repeat Received word-for-word in Verdict
  if (verdict.text.trim().toLowerCase() === received.words.trim().toLowerCase()) {
    verdict = { tone: verdict.tone, text: status === "supported" ? "Matched expected" : "Did not match" }
  }
  if (sawDecrqm && !isScreen && decrqmMode) {
    const answer = decrqmAnswer
    if (answer) {
      verdict = {
        tone: verdict.tone,
        text:
          featureId === "device.decrpm"
            ? `The terminal answered for mode ${answer.mode}.`
            : `Mode ${answer.mode} is ${answer.value}.`,
      }
    }
  }
  if (pointerShapeRead) {
    verdict = { tone: verdict.tone, text: `The terminal reports the shape we set: “${pointerShapeRead}”.` }
  }

  const readout = readouts[0]
  const contextNote = codeTruncated ? "Long data is shortened with …; Details shows all of it." : undefined
  return {
    measured: true,
    unknownCommand,
    ...(isReplyFamily ? { replyFamily: true } : {}),
    steps: shownSteps,
    ...(droppedPlumbing > 0 ? { stepsNote: STEPS_PLUMBING_NOTE } : {}),
    expected,
    received,
    verdict,
    readouts,
    ...(readout ? { readout } : {}),
    closing: verdict.text,
    ...(contextNote ? { contextNote } : {}),
    truncated: codeTruncated,
    ...(colorRepaint ? { expectedPicture: colorRepaint.visual } : {}),
  }
}

export function buildCardModel(input: BuildCardInput): CardModel {
  const model = applyTestSentences(buildCardModelInner(input), input.featureId, input.subjectKind)
  return applyTopLine(model, input.featureId, input.hasPicture === true)
}

/**
 * Item 5: visual CSS specimen for the "Expected" panel next to a screen-captured crop
 * for the 23 SGR/color features (Cut (a): non-SGR features show the single screen crop + closing sentence).
 */
export function expectedVisualSpecimen(featureId: string): ExpectedVisual | undefined {
  const sample = "AaBb 0123456789 - terminal text"
  switch (featureId) {
    case "sgr.overline":
      return {
        text: sample,
        style: { textDecoration: "overline", textDecorationColor: "#f59e0b", textDecorationThickness: "2px" },
      }
    case "sgr.bold":
      return { text: sample, style: { fontWeight: "700", color: "#ffffff" } }
    case "sgr.faint":
      return { text: sample, style: { opacity: "0.48" } }
    case "sgr.italic":
      return { text: sample, style: { fontStyle: "italic" } }
    case "sgr.strikethrough":
      return {
        text: sample,
        style: { textDecoration: "line-through", textDecorationThickness: "1.5px" },
      }
    case "sgr.inverse":
      return {
        text: sample,
        style: { background: "#f3f4f6", color: "#0b0c0f", padding: "1px 4px", borderRadius: "2px" },
      }
    case "sgr.hidden":
      return { text: sample, style: { color: "transparent" }, caption: "Blank cells (hidden)" }
    case "sgr.underline.single":
      return { text: sample, style: { textDecoration: "underline", textDecorationThickness: "1.5px" } }
    case "sgr.underline.double":
      return { text: sample, style: { textDecoration: "underline double", textDecorationThickness: "1.5px" } }
    case "sgr.underline.curly":
      return { text: sample, style: { textDecoration: "underline wavy", textDecorationColor: "#38bdf8" } }
    case "sgr.underline.dotted":
      return { text: sample, style: { textDecoration: "underline dotted", textDecorationThickness: "2px" } }
    case "sgr.underline.dashed":
      return { text: sample, style: { textDecoration: "underline dashed", textDecorationThickness: "2px" } }
    case "sgr.underline.color":
    case "sgr.underline-color-rgb":
    case "sgr.underline-color-indexed":
      return {
        text: sample,
        style: { textDecoration: "underline", textDecorationColor: "#ff0080", textDecorationThickness: "2px" },
      }
    case "sgr.fg.truecolor":
    case "sgr.fg.256":
    case "sgr.fg.standard":
    case "sgr.fg.bright":
      return { text: sample, style: { color: "#f97316" } }
    case "sgr.bg.truecolor":
    case "sgr.bg.256":
    case "sgr.bg.standard":
    case "sgr.bg.bright":
      return {
        text: sample,
        style: { background: "#2563eb", color: "#ffffff", padding: "1px 4px", borderRadius: "2px" },
      }
    case "charsets.dec-line-drawing":
    case "charsets.dec-special":
      return {
        text: "┘┐┌└─│j",
        style: { letterSpacing: "0.02em" },
        caption: "Box glyphs ┘┐┌└─│, then ASCII j after reset",
      }
    default:
      return undefined
  }
}
