/**
 * Plain-English card presenter for terminfo.dev 2.7.4 result cards (#38269, mock v12).
 *
 * Implements the approved v12 card layout and product decisions:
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
import type { AssertionType } from "@terminfo/probe-defs"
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
import { kittyTransmitSettingForDisplay } from "../../data/off-by-default.ts"
import type { nonDefaultSettingQualifier } from "../../data/non-default-setting.ts"
import { decidingTry } from "./card-proof.ts"
import {
  COMMAND_NAMES,
  FACT_ROWS,
  HARNESS_LABELS,
  KIND_ROWS,
  OLDER_SENTENCE_ROWS,
  SENTENCE_ROWS as TEST_SENTENCES,
  UNANSWERED_ROWS,
} from "../../data/card-sentences.ts"
import type { FactRow, TestSentenceEntry } from "../../data/card-sentences.ts"
import { RUN_SENTENCES, STEP_WORDS } from "../../data/run-sentences.ts"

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
  /** Muted italic placeholder in the bytes column when a run did not record the bytes (v16). */
  readonly codeMuted?: "not recorded"
  /** True for short setup/seed rows styled grey (Style 5, #38269). */
  readonly setup?: boolean
  /** True for a row that sends the command under test; the full-list view marks these. */
  readonly underTest?: boolean
  /** The verdict this step carries: the one step the run judged. Omitted on a step we only sent. */
  readonly result?: "pass" | "fail"
  /** A gray line under the words: what this step's own check showed ("It answered, so it was listening"). */
  readonly note?: string
  readonly words: string
}

/** A command this short stands beside its words; a longer one takes its own line. */
const CARD_CODE_CHARS = 22
/** Beyond this a command is data (a picture, a long message): the card shows its start and the data's size. */
const CARD_DATA_CHARS = 140

/**
 * The command a step shows on the card. The step that decides the result always shows its whole command, on its own
 * line when it is long; only data too long to read is cut, and then its size says so. A step that only prepares
 * shows a command that fits beside its words. Technical details holds whatever is not shown whole.
 */
export function cardStepCode(step: CardStepRow): { code: string; ownLine?: true; size?: string; whole: boolean } {
  if (step.codeMuted || step.code === "") return { code: "", whole: false }
  const full = step.fullCode ?? step.code
  if (full.length <= CARD_CODE_CHARS) return { code: full, whole: true }
  if (step.result === undefined) return { code: "", whole: false }
  if (full.length <= CARD_DATA_CHARS) return { code: full, ownLine: true, whole: true }
  const body = full.replace(/ (?:ESC \\|BEL|ST)$/, "")
  const sixel = /^ESC P[0-9;]*q/.exec(body)?.[0]
  const file = /^ESC \]1337;File=[^:]*:/.exec(body)?.[0]
  const start = sixel ?? file ?? body.slice(0, Math.max(0, body.search(/[^;:=,\s]{40}/)) || 40)
  const bytes = (body.length - start.length).toLocaleString("en-US")
  return {
    code: start,
    ownLine: true,
    size: `${bytes} bytes of ${sixel || file ? "image data" : "data"}`,
    whole: false,
  }
}

const DYNAMIC_COLORS: Readonly<Record<string, string>> = {
  "10": "text color",
  "11": "background color",
  "12": "cursor color",
  "13": "mouse pointer’s foreground color",
  "14": "mouse pointer’s background color",
  "15": "Tektronix text color",
  "16": "Tektronix background color",
  "17": "highlight background color",
  "18": "Tektronix cursor color",
  "19": "highlight text color",
}
const SHELL_MARKS: Readonly<Record<string, string>> = {
  A: "Mark the start of the prompt",
  B: "Mark the end of the prompt",
  C: "Mark the start of the output",
  D: "Mark the end of the command",
  E: "Send the command line",
  P: "Set a shell property",
}
const ITERM2_NAMES: readonly (readonly [string, string])[] = [
  ["Capabilities", "Ask what the terminal can do"],
  ["ReportCellSize", "Ask for the cell size"],
  ["File=", "Send a small test image"],
  ["SetUserVar=", "Set a user variable"],
  ["UnicodeVersion=push", "Save the Unicode version for widths"],
  ["UnicodeVersion=pop", "Restore the Unicode version for widths"],
  ["UnicodeVersion=14", "Use the widths of Unicode 14"],
]
const GRAPHICS_ACTIONS: Readonly<Record<string, string>> = {
  q: "Ask whether the terminal takes images",
  t: "Send a small test image",
  T: "Send and show a small test image",
  p: "Show the image",
  d: "Delete the image",
  f: "Send the next picture of the animation",
  a: "Control the animation",
  more: "Send the rest of the image",
}

/** Names of OSC commands; where one command both asks and sets, the question comes first. */
const OSC_NAMES: Readonly<Record<string, string | readonly [string, string]>> = {
  "66": "Print text at another size",
  "88": "Send a resume command (OSC 88)",
  "666": "Set a terminal property (OSC 666)",
  "701": ["Ask for the language setting (OSC 701)", "Set the language (OSC 701)"],
  "702": "Ask for the version (OSC 702)",
  "710": "Set the normal font (OSC 710)",
  "720": "Scroll the view up (OSC 720)",
  "7577": ["Ask for program status (OSC 7577)", "Send program status (OSC 7577)"],
  "7770": "Ask for the font size (OSC 7770)",
  "7777": "Ask for the font size (OSC 7777)",
  "888": "Send an unknown command, to compare",
  "7110": "Send an unknown command, to compare",
  "7207": "Send an unknown command, to compare",
  "7999": "Send an unknown command, to compare",
  "9999": "Send an unknown command, to compare",
  "99999": "Send an unknown command, to compare",
}

const RESTORES: readonly (readonly [RegExp, RegExp])[] = [
  [/^ESC \[ \?[\d;]+ s$/, /^ESC \[ \?[\d;]+ r$/],
  [/^ESC \[ [\d;]*# [P{]$/, /^ESC \[ [\d;]*# [Q}]$/],
  [/^ESC \[ s$/, /^ESC \[ u$/],
  [/^ESC 7$/, /^ESC 8$/],
]
/**
 * A 1049 row is read after the whole round trip, so its mark and frame stand on the last leave, not on the
 * entry that starts it (#45920).
 */
const ALT_SCREEN_1049_LEAVE: Readonly<Record<string, RegExp>> = {
  "modes.alt-screen.enter": /^ESC \[ \?1049 l(?: ×\d+)?$/,
  "modes.alt-screen.exit": /^ESC \[ \?1049 l(?: ×\d+)?$/,
}
/** The pointer test's first command names a shape nobody knows, to see that it changes nothing. */
const MADE_UP_SHAPE_WORDS = "Set a made-up shape, to compare"
/** Steps that send nothing, where the result was seen: they stand on the card and carry its mark. */
const UNSENT_ACTION: Readonly<Record<string, { after: RegExp; words: string }>> = {
  "extensions.reflow": { after: /./, words: "Change the window's width" },
  "input.kitty-click-events": { after: /click_events=1/, words: "Click inside the prompt" },
}

/** The two window widths a run changed between, from the answers to its size questions. */
function twoWidths(events: readonly TraceEvent[]): readonly [narrow: number, wide: number] | undefined {
  const widths = events.flatMap((event) => {
    const size = event.sequence?.startsWith("\x1b[18t") ? /^\x1b\[8;\d+;(\d+)t/.exec(event.match?.[0] ?? "") : null
    return size ? [Number(size[1])] : []
  })
  const [narrow, wide, ...more] = [...new Set(widths)].sort((a, b) => a - b)
  if (narrow === undefined || wide === undefined || more.length > 0) return undefined
  return [narrow, wide]
}

/** The mark stands where the result was seen: on the restore that follows a save, or on the action we made. */
function markWhereSeen(
  steps: readonly CardStepRow[],
  featureId: string,
  captureStep?: RegExp,
  events: readonly TraceEvent[] = [],
): CardStepRow[] {
  const at = steps.findIndex((step) => step.result !== undefined && step.note === undefined)
  if (at < 0) return [...steps]
  const { result, ...unmarked } = steps[at]!
  const action = UNSENT_ACTION[featureId]
  if (action && !steps.some((step) => step.words.endsWith(", injected by the OS"))) {
    const after = steps.findLastIndex(
      (step) => action.after.test(step.fullCode ?? step.code) && step.note === undefined,
    )
    if (after < 0) return [...steps]
    const rows = steps.map((step, index) => (index === at ? unmarked : step))
    // A library's click comes once its mouse modes are off again: only the prompt mark can report it.
    const off = steps.findIndex((step, i) => i > after && i <= after + 3 && step.code === "ESC [ ?1006 l")
    const drawn = off > 0 ? off - after : steps[after + 1]?.words === "Print text" ? 1 : 0
    // The reflow test prints at the smaller width and looks after it has widened the window.
    const widths = featureId === "extensions.reflow" ? twoWidths(events) : undefined
    rows.splice(after + 1 + drawn, 0, {
      num: 0,
      code: "",
      underTest: true,
      words: widths ? `Widen the window from ${widths[0]} to ${widths[1]} columns` : action.words,
      result: result!,
    })
    return rows.map((step, index) => ({ ...step, num: index + 1 }))
  }
  const command = captureStep ?? ALT_SCREEN_1049_LEAVE[featureId]
  if (command !== undefined) {
    const to = steps.findLastIndex((step) => step.note === undefined && command.test(step.code))
    if (to < 0 || to === at) return [...steps]
    return steps.map((step, index) => {
      if (index === at) return unmarked
      if (index !== to) return step
      const { setup: _setup, ...row } = step
      return { ...row, underTest: true, result: result! }
    })
  }
  const restore = RESTORES.find(([save]) => save.test(steps[at]!.code))?.[1]
  const to = restore ? steps.findIndex((step, index) => index > at && restore.test(step.code)) : -1
  if (to < 0) return [...steps]
  return steps.map((step, index) => {
    if (index === at) return unmarked
    if (index !== to) return step
    const { setup: _setup, ...row } = step
    return { ...row, underTest: true, result: result! }
  })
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
  /** The span that differs inside this row's own `code`, as positions, end not included (rule 19). */
  readonly differs?: readonly [start: number, end: number]
  /** The gray line under the strip: what that part means, from stored values (rule 19). */
  readonly codeNote?: string
}

/** Style 5 RECEIVED row inside the result panel (#38269). Bytes only for reply families; verbatim log line for report kinds. */
export interface CardReceivedRow {
  readonly code?: string
  readonly fullCode?: string
  /** The span that differs inside this row's own `code`, as positions, end not included (rule 19). */
  readonly differs?: readonly [start: number, end: number]
  /** The gray line under the strip: what that part means, from stored values (rule 19). */
  readonly codeNote?: string
  /**
   * A stored read the card shows as a sentence, in the body face; `code` stays for bytes and screen text.
   */
  readonly value?: string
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
  /** True when the run stored that the click it injected was not reported (#45920 E7): no reply is that answer. */
  readonly notReported?: boolean
  /** True when a multiplexer stored the outer terminal's token instead of minting its own. */
  readonly outerToken?: boolean
  /** True when the run stored that the command changed nothing. */
  readonly unchanged?: boolean
  /** The cursor the run read back, in 1-based row and column, when that read is the card's result. */
  readonly cursor?: { readonly row: number; readonly column: number }
  /** The width in columns a library stored for the emoji it was given. */
  readonly storedWidth?: number
  /** True when the library dropped the wide sample outright, so no cell was written for it (#45920 E11). */
  readonly droppedSample?: boolean
  /** True when the library answered a capability question with the empty list (#45920 E12). */
  readonly emptyList?: boolean
}

/** Style 5 bottom result line: centered, 3–6 words, green ✓ on pass or red ✕ on fail (#38269). */
export interface CardVerdict {
  readonly tone: "ok" | "no"
  readonly text: string
}

export interface CardModel {
  /** True for measured Supported/Unsupported cards (rendered with the Style 5 panel); false for Untestable/Derived/Differs/No result. */
  readonly measured: boolean
  /** True when a DECRPM mode answer is the only stored proof of a reply card's result. */
  readonly modeAnswerOnly?: boolean
  /** The sentence the card prints at the top: the test's own words where it has them, otherwise the verdict. */
  readonly topLine?: string
  /** The run's own report that the command was unknown: a library's unhandled state, a mux's no-pass, or its log. */
  readonly unknownCommand?:
    | "library"
    | "library-to-app"
    | "library-with-handlers"
    | "multiplexer"
    | "terminal-unknown"
    | "terminal-ignored"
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

/**
 * #45920 item 3 (@cpo/term's sheet): a passed card whose Expected and Actual read the same says it once, in one box
 * titled "As expected", showing the terminal's own reply once — every passed card today repeats the sentence under both
 * labels (427 of 427 across kitty, iTerm2 and WezTerm Linux). A failed card keeps both sides. So does a card whose
 * Expected side carries a note of its own: the folded box draws the received side, so a note only Expected holds would
 * otherwise be lost. A note on the received side survives the fold and stays.
 */
export function oneBoxAsExpected(model: Pick<CardModel, "verdict" | "expected" | "received">): boolean {
  const { verdict, expected, received } = model
  return (
    verdict?.tone === "ok" &&
    expected !== undefined &&
    received !== undefined &&
    expected.codeNote === undefined &&
    expected.words.trim() === received.words.trim()
  )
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
  /** The tested event's own report the run stored (null when none came back), apart from the control read. */
  readonly storedReport?: string | null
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
  "9": "X10 mouse mode",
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
  "1049": "alternate screen with saved cursor",
  "2004": "bracketed paste",
  "2026": "synchronized output",
  "2027": "grapheme cluster mode",
  "2031": "color scheme reporting",
  "9999": "the made-up mode 9999",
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
  // Nothing is sent here: the test reads a variable that the terminal gives its programs at the start.
  if (featureId === "device.term-features") return "iTerm2's feature list"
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

/** The reader's word for how a result was measured (#45920). Four are not already plain:
 * query_reply, buffer_state, input_bytes and process_environment. */
const METHOD_WORD: Record<AssertionType, string> = {
  query_reply: "reply",
  buffer_state: "screen state",
  screenshot: "screenshot",
  input_bytes: "sent bytes",
  clipboard: "clipboard",
  process_environment: "environment",
  notification: "notification",
}

const LIBRARY_HANDS_COPY = "The library hands the test text to the app"

export function methodWord(type: string | undefined): string | undefined {
  return type ? (METHOD_WORD as Record<string, string>)[type] : undefined
}

/**
 * How the result was measured, from the card itself. The stored type is how the harness read the run, and that is not
 * always what proves the result: a terminal's own log is no screen state (@cpo/term, Dec 24), and a library's clipboard
 * write is proved by what it handed to the app, not by a reply (page review of Dec 28, #45888). Its notifications are
 * read back from the list the library keeps, so they are library state.
 */
export function testedMethodOf(
  type: string | undefined,
  subjectKind: string | undefined,
  model: Pick<CardModel, "expected" | "received" | "steps">,
): string | undefined {
  const log = [model.expected?.codeNote, model.received?.codeNote].find(
    (note): note is string => note !== undefined && /^From .+’s own log$/u.test(note),
  )
  if (log !== undefined) return log.replace(/^From /u, "")
  if (type && subjectKind === "lib") {
    if (type === "buffer_state") return "library state"
    // An older run's clipboard write kept the bytes of a real reply; that one is a reply. A run whose commands we no
    // longer publish can't say which of the two it was, so its card names no method.
    if (type === "query_reply" && !model.received?.code && model.received?.words === LIBRARY_HANDS_COPY)
      return model.steps.some((step) => step.result === "pass" && step.words.startsWith("Put test text"))
        ? "callback"
        : undefined
  }
  return methodWord(type)
}

/** Shown in Technical details where a screenshot-tested card has no cropped terminal-grid picture (#34529 Piece 117). */
export const UNSHOWN_SCREENSHOT_NOTE = "This run's picture isn't shown: it wasn't cut to the terminal's text."

/** Returns the unshown-picture sentence iff the card says "Tested by screenshot" and has no picture to show. */
export function unshownScreenshotNote(
  testedMethod: string | undefined,
  captures: { readonly full?: unknown; readonly observed?: unknown; readonly textCells?: unknown } | undefined,
): string | undefined {
  if (testedMethod !== "screenshot") return undefined
  if (captures?.full || captures?.observed || captures?.textCells) return undefined
  return UNSHOWN_SCREENSHOT_NOTE
}

/**
 * Fixed allowlist of reviewed screenshot comparison sentences shown in Technical details (#34529 Piece 117,
 * @cpo/term 082232ea): 28 approved as stored (numbers left open) + 3 rewritten on the page. Never an open prefix
 * pattern; anything unlisted stays off the page and is named in the build log.
 */
const APPROVED_SCREENSHOT_DETAIL_PATTERNS: readonly RegExp[] = [
  /^Drew a colored cell without synchronized output and again with synchronized output turned on\. The cell stayed hidden while the mode was on and appeared once it was turned off\.$/,
  /^Scrolled up to older lines, printed new ones, and compared pictures of the view\. The older lines stayed in place, also when the new ones came inside a synchronized update; back at the bottom, the new ones were there\.$/,
  /^Cleared the history, wrote \d+ lines past the bottom of the screen, and scrolled to the top\. Scrolling to the top showed all \d+ extra lines retained in the history\.$/,
  /^Scrolled up to see the older lines, sent ESC \[ 3 J, wrote one more line, and scrolled up again\. Only the line written after ESC \[ 3 J was there, so the older lines were erased\.$/,
  /^Wrote lines past the bottom of the screen and scrolled up, matching the picture against the same lines drawn fresh\. Scrolling up showed \d+ written lines above the bottom\.$/,
  /^Wrote lines past the bottom of the screen, sent OSC 720, and compared the view with scrolling up using the app's own scroll key\. The view stayed at the bottom after OSC 720, while scrolling up with the key did show older lines\.$/,
  /^Wrote lines into the first screen's history, filled the second screen until lines left it, went back, and scrolled up\. The first screen came back unchanged and the history held only its own \d+ lines\.$/,
  /^Scrolled nine lines three times with mode 4 on and three times with it off, changing the order once, and watched where the lines were in between\. The lines jumped straight to the new place every time, with mode 4 on just as with it off\.$/,
  /^Turned the mouse wheel up before and after ESC \[ 3 J\. Before it the older lines came into view; after it the screen didn't move\.$/,
  /^Had the app mark two lines itself with its own menu command, and sent this command on two other lines\. The app's own marks showed up both times, but this command left none\.$/,
  /^Scrolled nine lines with mode 4 off and with mode 4 on, comparing where the marker landed against a paced scroll\. With mode 4 on, the marker jumped straight to the end just as with it off\. Asked about mode 4, the terminal answers \d+: it doesn't know it\.$/,
  /^Watched the whole window across three rounds of our own brief flash, a made-up command, and OSC 555\. The window stayed unchanged after OSC 555 in all three rounds, while our own brief flash showed before and after every round\.$/,
  /^Scrolled into history and wrote new output while watching the viewport\. The screen returned to the bottom instead of holding its scrolled position\.$/,
  /^Sent one message with OSC 99, two with OSC 9 and one more with OSC 99, and compared pictures of the whole window\. Only the two OSC 99 messages appeared\.$/,
  /^Took pictures with the mouse pointer over the window, outside it, after a made-up shape name, and after asking for “crosshair”\. The pointer changed its shape for “crosshair”, and the made-up name changed nothing\.$/,
  /^Wrote lines past the bottom of the screen and scrolled up with the mouse wheel, matching the pictures against the same lines drawn fresh\. We read back \d+ lines of history; we didn't reach the end of the history\.$/,
  /^Drew a colored block three times with synchronized output on and three times with it off, changing the order once, and checked when it appeared\. The block appeared right away while the mode was still on, all three times, just as without it\.$/,
  /^Drew a colored block three times with synchronized output on and three times with it off, changing the order once, and checked when it appeared\. The block stayed hidden while the mode was on and appeared once it was turned off, all three times; left open, the app lets go by itself after about \d+ ms\.$/,
  /^Drew a colored block three times with synchronized output on and three times with it off, changing the order once, and took pictures of the window each time\. The output appears at once, although the program asked the terminal to hold it back\.$/,
  /^Drew a colored cell without synchronized output and again with synchronized output turned on\. The cell appeared while the mode was still on, just as without it\.$/,
  /^Scrolled nine lines three times with mode 4 on and three times with it off, changing the order once, and watched where the lines were in between\. The lines jumped straight to the new place every time, with mode 4 on just as with it off; the app names the mode when asked, but does nothing with it\.$/,
  /^Scrolled nine lines with mode 4 off and with mode 4 on, comparing where the marker landed against a paced scroll\. With mode 4 on, the marker jumped straight to the end just as with it off\.$/,
  /^Scrolled up with the mouse wheel to read the first screen's history, switched to the alternate screen and filled it past one screen, then switched back and scrolled up again\. The first screen came back unchanged, and we read back the same \d+ lines of its history with none from the alternate screen; we didn't reach the end of the history\.$/,
  /^Scrolled up with the mouse wheel, printed new lines, and compared pictures of the view\. The older lines stayed in place, also when the new ones came inside a synchronized update; back at the bottom, the new ones were there\.$/,
  /^Tested the command that marks the start of a prompt \(OSC 133;A\) first, since the set cannot work without it\. The terminal doesn't take the command that marks the start of a prompt \(A\), and the set needs it\.$/,
  /^Tested the command that marks the start of a prompt \(OSC 633;A\) first, since the set cannot work without it\. The terminal doesn't take the command that marks the start of a prompt \(A\), and the set needs it\.$/,
  /^Took pictures for two seconds after the command, the first one \d+ ms after it\. None of them showed a flash\.$/,
  /^Wrote lines into the first screen's history, filled the second screen until lines left it, went back, and scrolled up\. Scrolling up showed \d+ lines, and some of them were written on the second screen\.$/,
]

const REWRITTEN_SCREENSHOT_DETAILS: readonly {
  readonly match: RegExp
  readonly render: (m: RegExpMatchArray) => string
}[] = [
  {
    match:
      /^Captured the viewport at the bottom and scrolled into history before sending OSC 720\. After OSC 720, the viewport matched the bottom frame and did not scroll up\.$/,
    render: () =>
      "We took pictures of the bottom and of the older lines, then sent OSC 720. After it, the picture was the same as at the bottom.",
  },
  {
    match:
      /^Pointer cursor matched the baseline after OSC 22\. Compared pointer-cursor captures after OSC 22 with the baseline capture\.$/,
    render: () =>
      "We took pictures of the mouse pointer before and after OSC 22 asked for “crosshair”. The pointer looked the same.",
  },
  {
    match:
      /^(Read back \d+ lines of history with the mouse wheel, sent ESC \[ 3 J, and tried the mouse wheel again\. The older lines are gone, and the screen stays as it was\.) In the picture, lines above that are not from our test are painted over\.$/,
    render: (m) => m[1]!,
  },
]

const REJECTED_SCREENSHOT_DETAILS: readonly RegExp[] = [
  /^The test sent \d+ sequences and got \d+ replies\. That can't show whether the feature works here\.$/,
]

const UNSAFE_METHOD_DETAIL_TEXT = /(?:(?:^|\s)(?:\/(?:Users|home|var|hh|tmp|etc|opt|usr)\/|~\/|[A-Za-z]:\\)|\x1b)/

const LEGACY_METHOD_DETAIL_PREFIX =
  /(?:text snapshot|console host's buffer|not from its pixels|^Compared |^Checked |^Sampled )/i

/** Returns the visitor-safe method comparison sentence for Technical details, or undefined if not approved. */
export function methodDetailsTextFor(evidence: readonly string[] | undefined): string | undefined {
  if (!evidence || evidence.length === 0) return undefined
  const joined = evidence.join(" ").replace(/\s+/g, " ").trim()
  if (!joined || UNSAFE_METHOD_DETAIL_TEXT.test(joined)) return undefined
  for (const rewrite of REWRITTEN_SCREENSHOT_DETAILS) {
    const matched = joined.match(rewrite.match)
    if (matched) return rewrite.render(matched)
  }
  if (APPROVED_SCREENSHOT_DETAIL_PATTERNS.some((pattern) => pattern.test(joined))) return joined
  const first = evidence[0] ?? ""
  if (LEGACY_METHOD_DETAIL_PREFIX.test(first)) return joined
  return undefined
}

/**
 * Returns the raw evidence string when a screenshot cell carries an unreviewed comparison sentence that is neither
 * approved nor explicitly excluded, so the build can log it for review without stopping (#34529 Piece 117).
 */
export function unreviewedScreenshotDetails(evidence: readonly string[] | undefined): string | undefined {
  if (!evidence || evidence.length === 0) return undefined
  const joined = evidence.join(" ").replace(/\s+/g, " ").trim()
  if (!joined) return undefined
  if (methodDetailsTextFor(evidence) !== undefined) return undefined
  if (REJECTED_SCREENSHOT_DETAILS.some((pattern) => pattern.test(joined))) return undefined
  return joined
}

/**
 * A title that belongs to the test, not to what it tests: a numbered one between two shell marks, which says that the
 * mark was read, and the start command that a multiplexer had as its title before, put back at the end.
 */
const isOwnTitle = (raw: string): boolean =>
  /^\x1b\]2;(?:[0-9a-f]{8}-\d+|\/nix\/store\/[^\x07\x1b]*)(?:\x07|\x1b\\)$/u.test(raw)

/** A multiplexer's title is read from its own list of panes, never from the window around it. */
const titleOf = (kind: string | undefined): string => (kind === "mux" ? "Pane title" : "Window title")

function isCollectorScaffoldingWrite(raw: string): boolean {
  if (
    /^(?:\x1b7)?\x1b\[\d+;\d+H\x1b\[0m(?:\x1b\[45m)?\s+\x1b\[\d+;\d+H(?:\x1b\[45m)?\s+\x1b\[0m(?:\x1b8(?:(?:\x1b\[[\d;]*m)*\x1b\[\d+;\d+H)?|\x1b\[\d+;\d+H)$/u.test(
      raw,
    )
  ) {
    return true
  }
  // The cursor goes back to its parking place between two frames, with the text style of the round.
  if (/^\x1b8(?:\x1b\[[\d;]*m)*\x1b\[\d+;\d+H$/u.test(raw)) return true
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
        if (replies && normalized[i + 2] === "M" && x10.length === 3 && /^[^\x00-\x1f]{3}$/.test(x10)) {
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
      } else if (next === "P" || next === "_" || next === "^" || next === "k") {
        // ESC k … ESC \ is Screen's own title command.
        const stIdx = normalized.indexOf("\x1b\\", i + 2)
        if (stIdx !== -1) {
          out.push({ raw: normalized.slice(i, stIdx + 2), isText: false })
          i = stIdx + 2
          continue
        }
      } else if (replies && next === "O" && /[A-Za-z]/.test(normalized[i + 2] ?? "")) {
        out.push({ raw: normalized.slice(i, i + 3), isText: false })
        i += 3
        continue
      } else if (next && /[78cDEHM=>NO\\]/.test(next)) {
        out.push({ raw: normalized.slice(i, i + 2), isText: false })
        i += 2
        continue
      } else if (next && /[()*/+#%-]/.test(next) && normalized[i + 2]) {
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
    const paramPattern = /^(?:\\\?)?0$/.test(params) ? `${params}?` : params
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

function isCursorPositionReply(raw: string): boolean {
  return /^\x1b\[\d+;\d+R$/.test(raw)
}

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

function storedModeValue(raw: string): string | undefined {
  return /\x1b\[\?\d+;([0-4])\$y/.exec(raw)?.[1]
}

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
    (featureId.startsWith("editing.") && !featureId.includes("decrq")) ||
    featureId.startsWith("erase.") ||
    featureId.startsWith("text.") ||
    featureId.startsWith("unicode.") ||
    featureId.startsWith("charsets.") ||
    featureId === "extensions.osc66-text-sizing" ||
    featureId.includes("margin") ||
    featureId.includes("wrap")
  )
}

/** Tests a reader can't follow without the cursor moves: which letter is replaced, which place is saved (#45920). */
const CURSOR_PLACE_MATTERS: ReadonlySet<string> = new Set(["editing.decrqcra", "modes.altscreen-1048"])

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
  if (isText) return { words: "Print text", fallback: false }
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
    // Not a switch: each command acts once, and a second "h" saves again (page review of Dec 28, #45888).
    if (mode === "1048")
      return { words: decset[2] === "h" ? "Save the cursor" : "Restore the saved cursor", fallback: false }
    if (mode === "40")
      return { words: decset[2] === "h" ? "Allow 132 columns" : "Don’t allow 132 columns", fallback: false }
    const label = DEC_PRIVATE_MODES[mode]
    const verb = decset[2] === "h" ? "Turn on" : "Turn off"
    return { words: label ? `${verb} ${label}` : `${verb} mode ${mode}`, fallback: false }
  }

  const sm = /^\x1b\[(\d+)([hl])$/.exec(raw)
  if (sm) {
    const verb = sm[2] === "h" ? "Turn on" : "Turn off"
    return { words: sm[1] === "4" ? `${verb} insert mode` : `${verb} mode ${sm[1]}`, fallback: false }
  }

  if (isDa1Fence(raw)) return { words: "Ask for the terminal ID", fallback: false }
  if (/^\x1b\[>0?c$/.test(raw)) return { words: "Ask for the secondary terminal ID", fallback: false }
  if (/^\x1b\[>0?q$/.test(raw)) return { words: "Ask for the terminal’s name and version", fallback: false }
  if (raw === "\x1b[6n") return { words: "Ask where the cursor is", fallback: false }
  if (raw === "\x1b[5n") return { words: "Ask if the terminal is ready", fallback: false }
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

  if (/^\x1b\[\?2;1;0S$/.test(raw)) return { words: "Ask for the Sixel image size it uses now", fallback: false }
  if (/^\x1b\[#P$/.test(raw)) return { words: "Push palette onto stack", fallback: false }
  if (/^\x1b\[#Q$/.test(raw)) return { words: "Pop palette from stack", fallback: false }
  if (/^\x1b\[#R$/.test(raw)) return { words: "Ask how many palettes are saved", fallback: false }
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
  if (cursorShape) {
    const shape = [
      "",
      "blinking block",
      "steady block",
      "blinking underline",
      "steady underline",
      "blinking bar",
      "steady bar",
    ]
    const name = shape[Number(cursorShape[1] || "0")] || cursorShape[1] || "default"
    return { words: `Set cursor shape: ${name === "0" ? "default" : name}`, fallback: false }
  }
  if (/^\x1b\[=0?c$/.test(raw)) return { words: "Ask for the tertiary terminal ID (DA3)", fallback: false }
  const decsca = /^\x1b\[(\d*)"q$/.exec(raw)
  if (decsca) {
    return {
      words: decsca[1] === "1" ? "Protect the next text from selective erase" : "Stop protecting new text",
      fallback: false,
    }
  }
  const decsace = /^\x1b\[(\d*)\*x$/.exec(raw)
  // Ps 2 is the rectangle; 0 and 1 change every cell from the first position through to the last.
  if (decsace)
    return { words: `Set ${decsace[1] === "2" ? "rectangular" : "line-by-line"} edit mode (DECSACE)`, fallback: false }
  const rectOp = /^\x1b\[([0-9;]*)\$([rzvtx\{])$/.exec(raw)
  if (rectOp) {
    const params = (rectOp[1] ?? "").split(";")
    const op = rectOp[2] ?? ""
    // DECFRA leads with the fill character (CSI Pch ; Pt ; Pl ; Pb ; Pr $ x); the rectangle follows it.
    const fillCode = op === "x" ? Number(params.shift()) : undefined
    const fillChar = fillCode && fillCode >= 0x20 && fillCode < 0x7f ? ` with “${String.fromCharCode(fillCode)}”` : ""
    const [pt, pl, pb, pr, ...rest] = params
    const [, toRow, toColumn] = rest
    const span = (one: string, from: string, to: string) => (from === to ? `${one} ${from}` : `${one}s ${from}–${to}`)
    const rectDesc = pt && pl && pb && pr ? `${span("row", pt, pb)}, ${span("column", pl, pr)}` : "rectangle"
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
          words: `Swap ${swapped.length > 0 ? swapped.join(", ") : "attributes"} in ${rectDesc} (DECRARA)`,
          fallback: false,
        }
      }
      return { words: `Set ${attrText} in ${rectDesc} (DECCARA)`, fallback: false }
    }
    const names: Record<string, string> = {
      v:
        pt && pl && pb && pr && toRow && toColumn
          ? `Copy ${rectDesc} to row ${toRow}, column ${toColumn} (DECCRA)`
          : "Copy rectangular area (DECCRA)",
      x: `Fill ${rectDesc}${fillChar} (DECFRA)`,
      z: `Erase ${rectDesc} (DECERA)`,
      "{": `Selectively erase ${rectDesc} (DECSERA)`,
    }
    return { words: names[op] ?? "Edit rectangular region", fallback: false }
  }
  const rectCksum = /^\x1b\[[0-9;]*\*y$/.exec(raw)
  if (rectCksum) return { words: "Ask for the rectangle’s checksum (DECRQCRA)", fallback: false }
  // The same six numbers with an ending no terminal knows (MUX_CHECKSUM_MADE_UP).
  if (raw === "\x1b[1;1;1;1;1;5*k") return { words: "Send an unknown command, to compare", fallback: false }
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
    return { words: base, fallback: false }
  }

  const winops = /^\x1b\[(\d+(?:;\d+)*)t$/.exec(raw)
  if (winops) {
    const code = winops[1]!.split(";")[0]
    if (code === "14") return { words: "Ask for the text area’s size in pixels", fallback: false }
    if (code === "16") return { words: "Ask for the cell size in pixels", fallback: false }
    if (code === "18") return { words: "Ask for the size in rows and columns", fallback: false }
    if (code === "20") return { words: "Ask for the icon label", fallback: false }
    if (code === "21") return { words: "Ask for the window title", fallback: false }
    const size = /^8;(\d+);(\d+)$/.exec(winops[1]!)
    if (size) return { words: `Set the window size: ${size[1]} rows, ${size[2]} columns`, fallback: false }
    if (code === "22") return { words: "Save window title", fallback: false }
    if (code === "23") return { words: "Restore window title", fallback: false }
    return { words: `Window op (CSI ${winops[1]} t)`, fallback: false }
  }

  if (raw === "\x1b[?u") return { words: "Ask for the Kitty keyboard flags", fallback: false }
  if (/^\x1b\[>[0-9;]*u$/.test(raw)) return { words: "Turn on Kitty keyboard flags", fallback: false }
  if (/^\x1b\[<[0-9]*u$/.test(raw)) return { words: POP_KITTY_FLAGS, fallback: false }
  if (/^\x1bP\$qm(?:\x1b\\)?$/.test(raw)) return { words: "Ask for the current text style", fallback: false }
  if (/^\x1bP\$qr(?:\x1b\\)?$/.test(raw)) return { words: "Ask for the scroll region", fallback: false }
  if (/^\x1bP\$q"p(?:\x1b\\)?$/.test(raw)) return { words: "Ask for the conformance level", fallback: false }
  if (/^\x1bP\$q q(?:\x1b\\)?$/.test(raw)) return { words: "Ask for the cursor shape", fallback: false }
  if (/^\x1bP\$q/.test(raw)) return { words: "Ask for a current setting (DECRQSS)", fallback: false }
  if (/^\x1b\[\d+(?:;\d+)*"p$/.test(raw)) return { words: "Set conformance level", fallback: false }
  if (/^\x1bP\+q/.test(raw)) return { words: "Ask for a terminfo value", fallback: false }
  if (/^\x1bP\+Q/.test(raw)) {
    // Two questions with the same words, and only the first is answered by the example beside them (page review of Dec 28).
    const hex = /^\x1bP\+Q((?:[0-9a-f]{2})+)/i.exec(raw)?.[1]
    const name = hex?.replace(/../g, (two) => String.fromCharCode(Number.parseInt(two, 16)))
    const words =
      name === "terminfoNoSuchXres"
        ? "Ask for a made-up xterm setting, to compare"
        : name && /^[\w.*]+$/.test(name)
          ? `Ask for the xterm setting “${name}”`
          : "Ask for an xterm setting"
    return { words, fallback: false }
  }

  const osc = /^\x1b\](\d+)(?:;([\s\S]*?))?(?:\x07|\x1b\\)$/.exec(raw)
  if (osc) {
    const code = osc[1]!
    const arg = osc[2] ?? ""
    if (code === "0") {
      return { words: arg === "" ? "Clear window title and icon name" : "Set window title", fallback: false }
    }
    if (code === "2") return { words: arg === "" ? "Clear window title" : "Set window title", fallback: false }
    if (code === "1") return { words: arg === "" ? "Clear icon title" : "Set icon title", fallback: false }
    if (code === "4")
      return { words: arg.endsWith("?") ? "Ask for a palette color" : "Set palette color", fallback: false }
    if (code === "5")
      return { words: arg.endsWith("?") ? "Ask for the bold text color" : "Set special color", fallback: false }
    if (code === "7") return { words: "Report working folder", fallback: false }
    if (code === "8") return { words: arg.includes("://") ? "Start hyperlink" : "End hyperlink", fallback: false }
    if (code === "9") {
      if (arg.startsWith("7999;")) return { words: "Send an unknown command, to compare", fallback: false }
      if (arg.startsWith("4;")) {
        const parts = arg.slice(2).split(";")
        const state = parts[0] ?? ""
        const pct = parts[1] && /^\d+$/.test(parts[1]) ? parts[1] : undefined
        if (state === "0") return { words: "Clear the progress bar", fallback: false }
        if (state === "1")
          return { words: pct !== undefined ? `Set progress bar to ${pct}%` : "Set progress bar", fallback: false }
        if (state === "2")
          return {
            words: pct !== undefined ? `Set error progress bar to ${pct}%` : "Set error progress bar",
            fallback: false,
          }
        if (state === "3") return { words: "Set a progress bar without a percentage", fallback: false }
        if (state === "4")
          return {
            words: pct !== undefined ? `Set paused progress bar to ${pct}%` : "Set paused progress bar",
            fallback: false,
          }
        return { words: "Set progress bar", fallback: false }
      }
      if (arg === "99999") return { words: "Send a made-up notification, to compare (OSC 9)", fallback: false }
      return { words: "Send notification (OSC 9)", fallback: false }
    }
    if (code === "10") return { words: arg === "?" ? "Ask for the text color" : "Set text color", fallback: false }
    if (code === "11")
      return { words: arg === "?" ? "Ask for the background color" : "Set background color", fallback: false }
    if (code === "12") return { words: arg === "?" ? "Ask for the cursor color" : "Set cursor color", fallback: false }
    if (/^(?:13|14|15|16|17|18|19)$/.test(code)) {
      const which = DYNAMIC_COLORS[code]!
      return { words: arg === "?" ? `Ask for the ${which}` : `Set the ${which}`, fallback: false }
    }
    if (/^1(?:04|10|11|12|13|14|15|16|17|18|19)$/.test(code)) {
      // Without a number OSC 104 resets every color, not one (XTerm Control Sequences, Ps = 104).
      if (code === "104" && arg === "") return { words: "Reset all palette colors (OSC 104)", fallback: false }
      const which = code === "104" ? "palette color" : DYNAMIC_COLORS[code.slice(1)]!
      return { words: `Reset the ${which} (OSC ${code})`, fallback: false }
    }
    if (code === "21")
      return {
        words: arg.endsWith("?")
          ? "Ask for the text color (OSC 21)"
          : arg.endsWith("=")
            ? "Clear the text color again (OSC 21)"
            : "Set the text color (OSC 21)",
        fallback: false,
      }
    if (code === "22")
      return {
        words: arg.startsWith("?")
          ? "Ask for the pointer shape"
          : arg === "terminfo-unknown-shape"
            ? MADE_UP_SHAPE_WORDS
            : arg === ""
              ? "Reset pointer shape"
              : `Set pointer shape to “${arg}”`,
        fallback: false,
      }
    if (code === "50") return { words: arg === "?" ? "Ask font name" : "Set font name", fallback: false }
    if (code === "52") {
      return { words: arg.endsWith("?") ? "Read the clipboard" : "Put test text on the clipboard", fallback: false }
    }
    if (code === "5522") {
      if (arg.startsWith("type=write")) return { words: "Write to the clipboard (OSC 5522)", fallback: false }
      if (arg.startsWith("type=wdata")) {
        return {
          words: arg.includes(";") ? "Send clipboard text (OSC 5522)" : "Finish sending clipboard text (OSC 5522)",
          fallback: false,
        }
      }
      if (arg.startsWith("type=read")) return { words: "Ask to read the clipboard (OSC 5522)", fallback: false }
      return { words: "Write to the clipboard (OSC 5522)", fallback: false }
    }
    if (code === "99") {
      const asks = /(?:^|[;:])p=\?(?:[;:]|$)/.test(arg)
      return { words: asks ? "Ask what notifications it can show" : "Send Kitty notification", fallback: false }
    }
    if (code === "176") return { words: "Set app ID (OSC 176)", fallback: false }
    if (code === "440") return { words: "Play audio bell (OSC 440)", fallback: false }
    if (code === "555") return { words: "Flash screen (OSC 555)", fallback: false }
    if (code === "776") return { words: "Ask: how big is a cell?", fallback: false }
    if (code === "777") return { words: "Send notification (OSC 777)", fallback: false }
    if (code === "3008") {
      if (arg.startsWith("start=")) return { words: "Start shell context (OSC 3008)", fallback: false }
      if (arg.startsWith("end=")) return { words: "End shell context (OSC 3008)", fallback: false }
      return { words: "Send shell context (OSC 3008)", fallback: false }
    }
    if (code === "66") {
      const params = arg.split(";")[0] ?? ""
      const width = /(?:^|:)w=(\d+)(?:$|:)/.exec(params)?.[1]
      const scale = /(?:^|:)s=(\d+)(?:$|:)/.exec(params)?.[1]
      if (width && !scale) return { words: `Print text at width ${width} (OSC 66)`, fallback: false }
      if (scale && !width) return { words: `Print text at scale ${scale}× (OSC 66)`, fallback: false }
      return { words: "Print text at another size (OSC 66)", fallback: false }
    }
    if (code === "88") {
      if (arg.startsWith("arm")) return { words: "Set the resume command (OSC 88)", fallback: false }
      if (arg === "clear") return { words: "Clear the resume command (OSC 88)", fallback: false }
      return { words: "Send a resume command (OSC 88)", fallback: false }
    }
    if (code === "7501") {
      if (arg === "?") return { words: "Ask program status support (OSC 7501)", fallback: false }
      const state = /(?:^|:)state=([a-z]+)(?:$|:)/.exec(arg)?.[1]
      const progress = /(?:^|:)progress=(\d+)(?:$|:)/.exec(arg)?.[1]
      if (state) {
        return {
          words:
            progress !== undefined
              ? `Send program status report: ${state}, ${progress}% (OSC 7501)`
              : `Send program status report: ${state} (OSC 7501)`,
          fallback: false,
        }
      }
      return { words: "Send program status report (OSC 7501)", fallback: false }
    }
    if (code === "7577") {
      if (arg === "?") return { words: "Send the reserved “?”, which must stay silent (OSC 7577)", fallback: false }
      const argvB64 = /(?:^|:)argv=([A-Za-z0-9+/=]+)(?:$|:)/.exec(arg)?.[1]
      if (argvB64) {
        try {
          const decoded = atob(argvB64)
          if (/^[A-Za-z0-9._-]{1,24}$/.test(decoded)) {
            const hasCwd = /(?:^|:)cwd=/.test(arg)
            const mac = /(?:^|:)mac=([0-9a-f]+)/i.exec(arg)?.[1]
            const tag = hasCwd ? " with folder" : mac && mac.length < 32 ? " with short tag" : ""
            return { words: `Send program resume report for “${decoded}”${tag} (OSC 7577)`, fallback: false }
          }
        } catch {
          // Malformed base64 falls through to the generic label.
        }
      }
      return { words: "Send program resume report (OSC 7577)", fallback: false }
    }
    const mark = /^([A-Z])/.exec(arg)?.[1]
    if ((code === "133" || code === "633") && mark) {
      // Without k=s, OSC 133;P starts a first prompt, as A does; OSC 633;P stays the property write it is.
      if (code === "133" && mark === "P") return { words: "Mark the start of the prompt", fallback: false }
      // VS Code sends its C before the command runs; one that prints nothing has no output to start.
      const known = code === "633" && mark === "C" ? "Mark that the command is about to run" : SHELL_MARKS[mark]
      return { words: known ?? "Send an unknown mark, to compare", fallback: false }
    }
    if (code === "1337")
      return {
        words: ITERM2_NAMES.find(([start]) => arg.startsWith(start))?.[1] ?? "Send an iTerm2 command",
        fallback: false,
      }
    const named = OSC_NAMES[code]
    if (named)
      return { words: typeof named === "string" ? named : arg.startsWith("?") ? named[0] : named[1], fallback: false }
    if (code === "105") return { words: "Reset the special color", fallback: false }
    if (code === "7654") return { words: "Send unknown OSC control (negative check)", fallback: false }
    if (code === "30001") return { words: "Push color stack (OSC 30001)", fallback: false }
    if (code === "30101") return { words: "Pop color stack (OSC 30101)", fallback: false }
    return { words: `OSC ${code} command`, fallback: true }
  }

  const modes = /^\x1b\[\?([\d;]+)([srl])$/.exec(raw)
  if (modes) {
    const list = modes[1]!.split(";")
    const which =
      list.length === 1
        ? list[0] === "7"
          ? "mode 7 (wrap at the edge)"
          : `mode ${list[0]}`
        : list.some((mode) => /^(?:9|1000|1002|1003)$/.test(mode))
          ? "all mouse modes"
          : "the mouse formats"
    const verb = { s: "Save", r: "Restore", l: "Turn off" }[modes[2] as "s" | "r" | "l"]
    return { words: `${verb} ${which}`, fallback: false }
  }
  if (/^\x1b\[\?[0-3]?J$/.test(raw)) return { words: "Selectively erase the screen", fallback: false }
  const margins = /^\x1b\[(\d+);(\d+)s$/.exec(raw)
  if (margins) return { words: `Set left and right margins: columns ${margins[1]}–${margins[2]}`, fallback: false }
  if (raw === "\x1b[!p") return { words: "Soft reset", fallback: false }
  const otherKeys = /^\x1b\[>4;(\d)m$/.exec(raw)
  if (otherKeys) {
    const words =
      otherKeys[1] === "0" ? "Turn off modified key reports" : `Turn on modified key reports (level ${otherKeys[1]})`
    return { words, fallback: false }
  }
  const keyFormat = /^\x1b\[>4;(\d+)f$/.exec(raw)
  if (keyFormat) {
    const words =
      keyFormat[1] === "0"
        ? "Turn off the CSI u key format"
        : keyFormat[1] === "1"
          ? "Turn on the CSI u key format"
          : `Set the key format option ${keyFormat[1]}`
    return { words, fallback: false }
  }
  if (raw === "\x1b#8") return { words: "Fill the screen with E", fallback: false }
  if (raw === "\r\n") return { words: "Start a new line", fallback: false }
  if (/^\x1bP[\d;]*q/.test(raw)) return { words: "Draw a Sixel image", fallback: false }
  if (raw.startsWith("\x1b_G")) {
    const action = /^\x1b_G(?:[^;]*,)?a=([a-zA-Z])/.exec(raw)?.[1] ?? "more"
    return { words: GRAPHICS_ACTIONS[action] ?? "Send a Kitty graphics command", fallback: false }
  }
  if (raw.startsWith("\x1b[")) return { words: "CSI sequence", fallback: true }
  if (raw.startsWith("\x1bP")) return { words: "DCS sequence", fallback: true }
  if (raw.startsWith("\x1b_")) return { words: "APC sequence", fallback: true }
  if (raw === "\x1b") return { words: "Send Escape", fallback: false }
  if (raw === "\x1b\\") return { words: "End the command", fallback: false }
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
  const osc5522Body = /^\x1b\]5522;([^;]*)(?:;[\s\S]*)?\x1b\\$/.exec(raw)?.[1]
  if (osc5522Body !== undefined) {
    const fields = new Map(
      osc5522Body.split(":").flatMap((part) => {
        const at = part.indexOf("=")
        return at > 0 ? [[part.slice(0, at), part.slice(at + 1)] as const] : []
      }),
    )
    const kind = fields.get("type")
    const status = fields.get("status")
    if (kind !== undefined && status !== undefined) {
      if (status === "DONE") return { words: "“Done”", fallback: false }
      if (status === "OK") return { words: "“OK”", fallback: false }
      if (status === "DATA") return { words: "returned clipboard text (OSC 5522)", fallback: false }
      return { words: `${kind} error: ${status}`, fallback: false }
    }
  }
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
  if (rec.wide === true) return `cell “${char}” takes two columns`
  if (rec.continuation === true) return `cell “${char}” is the second half of a wide glyph`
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

// `ascii` holds the control cells the probe writes beside its sample (the "A" before an emoji): our own test text,
// never the library state the test is about.
const LIBRARY_BOOKKEEPING_KEY_RE =
  /\b(?:raw|reason|query|fed|writes?|written|sent|input|payload|feeds?|sequence|target write|backend|keys|probe|ascii)\b/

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
  return (
    cells
      .slice(start, end)
      // The second half of a wide character is stored as no text too, but no blank stands there.
      .map((c, at, row) => (c === "" ? (WIDE.test(row[at - 1] ?? "") ? "" : " ") : c))
      .join("")
  )
}
const WIDE = /^(?:[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\uff00-\uff60]|\p{Emoji_Presentation})/u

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
        if (!d) return undefined
        // A cell record already says "cell “x”…": the key would only repeat it.
        return d.startsWith("cell “") ? d : `${stateKeyWords(k)} ${d}`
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
function unhandledTarget(parserState: unknown): { kind?: unknown; code?: unknown } | undefined {
  const unhandled = (parserState as { unhandled?: { target?: unknown } } | undefined)?.unhandled
  // A test that sends several commands stores a list; its first one is the command the test is named after.
  return (Array.isArray(unhandled?.target) ? unhandled.target[0] : unhandled?.target) as { code?: unknown } | undefined
}

export function summarizeLibraryState(
  parserState: unknown,
  traceEvidence?: readonly string[],
  opts: { keepDa1Reply?: boolean } = {},
): string {
  if (parserState && typeof parserState === "object" && !Array.isArray(parserState)) {
    const rec = parserState as Record<string, unknown>
    const target = unhandledTarget(parserState)
    if (typeof target?.code === "string") {
      const kind = typeof target.kind === "string" ? target.kind.toUpperCase() : ""
      return `The library reported ${kind ? `${kind} ` : ""}${target.code} as unhandled`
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
        // Moved away in between and back again is not "unchanged" (#45888, Dec 28).
        if (same && "displaced" in rec) return `back again: ${same}`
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
      if (before && after) {
        // The blanks an erase left in front of the letters are the result: "   DE", not "DE".
        const blanks = rowsAfter ? /^ */.exec(rowsAfter[0]?.map((cell) => cell || " ").join("") ?? "")![0] : ""
        return `before ${before}, after ${after.startsWith("“") ? `“${blanks}${after.slice(1)}` : after}`
      }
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
 * The command after which a failed library test has read its answer. Everything it feeds later only puts things back,
 * and a card that shows that part last reads as if we expected the feature right after switching it off (#45920).
 */
const LIBRARY_READ_AFTER: Readonly<Record<string, RegExp>> = {
  "modes.altscreen-47": /^\x1b\[\?47h$/,
  "modes.altscreen-1047": /^\x1b\[\?1047h$/,
  "modes.alt-screen.enter": /^\x1b\[\?1049h$/,
  "extensions.clipboard-paste": /^\x1b\[\?2004h$/,
}

/** The commands a failed library test fed up to the read that decided it; every command when nothing follows it. */
function fedUntilRead<T extends { readonly raw: string }>(
  commands: readonly T[],
  featureId: string,
  observed: string,
): readonly T[] {
  const read = LIBRARY_READ_AFTER[featureId]
  // A screen test decides at the switch only when the first screen's text was still there. Kitty's library cleared it
  // and failed at a later switch, so its card keeps every step.
  if (read && featureId.startsWith("modes.") && !/"blank[AB]":false/.test(observed)) return commands
  if (read) {
    const at = commands.findLastIndex((c) => read.test(c.raw))
    return at >= 0 ? commands.slice(0, at + 1) : commands
  }
  // The tab tests clear every stop, set one and tab to it; the second "clear" starts putting the usual stops back.
  if (featureId === "text.hts" || featureId === "text.tab") {
    const clears = commands.flatMap((c, at) => (c.raw === "\x1b[3g" ? [at] : []))
    if (clears.length > 1) return commands.slice(0, clears[1])
  }
  return commands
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
  /** What a failed test stored of its deciding read; undefined for a passed one, whose steps stay as they ran. */
  failedOn: string | undefined,
): { steps: CardStepRow[]; droppedPlumbing: number } {
  const pattern = declaredCommandPattern(declaredSequence)
  const all = fed.flatMap((write) => splitRawCommands(write)).filter((c) => !c.isText || c.raw.trim() !== "")
  const commands = failedOn === undefined ? all : fedUntilRead(all, featureId, failedOn)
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
    const namedSample = c.isText && underTest ? textSampleWords(c.raw, lastMoveColumn(rows)) : undefined
    const code = namedSample ? "" : c.isText ? c.raw : formatControlBytes(c.raw)
    const words =
      namedSample ?? (c.isText && underTest ? textWrittenWords(c.raw) : explainSentCommand(c.raw, c.isText).words)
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
 * An OS-injected input names the event and its route (#38790, @cpo/term de466ce4): "Key Ctrl+A, injected by the OS".
 * The event comes from the run's own criterion: "OS XTEST ctrl+a report …", "OS CGEvent ctrl+i arrives as …" or "OS XTEST
 * unmodified i report …"; undefined when it names none.
 */
const KEYPAD_KEY_WORDS: Readonly<Record<string, string>> = {
  Add: "+",
  Subtract: "−",
  Multiply: "*",
  Divide: "/",
  Decimal: ".",
  Enter: "Enter",
  Equal: "=",
}

function injectedInputWords(criterion: string | undefined): string | undefined {
  if (/^Up is CSI A with DECCKM reset\b/.test(criterion ?? "")) return "Press the Up key"
  const event = /\bOS (?:XTEST|CGEvent) (?:unmodified )?(\S+) (?:report|arrives|encodes)\b/.exec(criterion ?? "")?.[1]
  if (!event) return undefined
  // A number-pad key is said as the key a reader presses, never as the XTEST event name:
  // "Press + on the number pad", not "Key KP_Add, injected by the OS".
  const keypad = /^KP_([A-Za-z0-9]+)$/.exec(event)
  if (keypad) {
    const named = KEYPAD_KEY_WORDS[keypad[1]!]
    return named ? `Press ${named} on the number pad` : `Press the number pad's ${keypad[1]} key`
  }
  const button = /^button-(\d+)$/.exec(event)?.[1]
  if (button) return `${button === "1" ? "Left click" : `Mouse button ${button}`}, injected by the OS`
  const wheel = /^wheel-(\d+)$/.exec(event)?.[1]
  if (wheel) {
    return `Mouse wheel ${wheel === "4" ? "up" : wheel === "5" ? "down" : `button ${wheel}`}, injected by the OS`
  }
  if (/^(?:click|drag|move|motion)$/.test(event)) return `Mouse ${event}, injected by the OS`
  // One spelling with the result's words: "Ctrl+I" (@cpo/design 902c39ad). A key by itself stays as it is typed.
  const chord = event.includes("+") ? event.replace(/(^|\+)([a-z])/g, (all) => all.toUpperCase()) : event
  return `Key ${chord}, injected by the OS`
}

function inputProbeActionWords(featureId: string, criterion?: string): string {
  const injected = injectedInputWords(criterion)
  if (injected) return injected
  // A wheel turn is not a key press (@cpo/term 25 Dec): the alt-scroll test turns the wheel with the mode off, on and
  // off again, so its step says what was turned. An XTEST-injected wheel is already named by the row above.
  if (featureId.includes("alt-scroll")) return "Turn the mouse wheel"
  if (featureId.includes("paste")) {
    return criterion && /\bEdit > Paste\b/.test(criterion)
      ? "Paste the test text with the console’s own menu (Edit > Paste)"
      : "Paste test text"
  }
  if (featureId.includes("focus")) return "Move focus away and back"
  if (featureId.includes("mouse") || featureId.includes("click")) return "Click / move mouse in terminal"
  return "Send test key press"
}

const RAW_JSON_OR_STORE_PATH = /^\s*\{[\s\S]*"[\w-]+":|\/nix\/store\/[a-z0-9]{10,}/i

function sanitizeCardText(text: string | undefined): string | undefined {
  if (!text) return undefined
  // Inside “…” the blanks are the screen's own: "AX   Z" before the letter is repeated.
  const flat = text.replace(/“[^”\n]*”|\s+/g, (run) => (run.startsWith("“") ? run : " "))
  const trimmed = flat.trim().replace(/\.$/, "")
  if (!trimmed) return undefined
  if (RAW_JSON_OR_STORE_PATH.test(trimmed)) return undefined
  return trimmed
}

/** A name with its own small first letter keeps it: macOS, iTerm2, tmux. */
export function capitalizeFirst(text: string): string {
  if (/^(?:[a-z]+[A-Z]|tmux\b|xterm\b)/.test(text)) return text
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
  const color = /underline.*color/.test(featureId)
  for (const raw of color ? sentCommands.filter((sent) => /^\x1b\[58[;:]/.test(sent)) : sentCommands) {
    const m = /^\x1b\[([0-9;:]+)m$/.exec(raw)
    if (m && m[1] !== "0") {
      return { code: m[1], label: SGR_NAMES[m[1]!]?.replace(/^Turn on /i, "") ?? describeSgrParameters(m[1] ?? "") }
    }
  }
  return { label: "styled text" }
}

const METHOD_DESCRIPTION_RE =
  /(?:\bfrom the terminal's own text snapshot\b|\bfrom the console host's buffer\b|\bnot from its pixels\b|^Read rows?\b|^Compared rows?\b|^Compared pictures\b|^Checked (?:rows?|the screen)\b|^Sampled (?:rows?|the)\b|^Compared the\b|^Captured the\b|^Resized the terminal\b|^Scrolled into history\b|^Read the (?:(?:app|multiplexer)'s own record|outer terminal's own log|log of the terminal around the multiplexer)\b|^Set the (?:window title|working directory)\b|^Read the (?:icon name|window title)\b|^Printed two letters\b|^The terminal sent back \d+ replies:|^The terminal sent back ESC \[)/i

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
  if (featureId === "charsets.dec-line-drawing" && firstLine === "┘┐┌└─│j") {
    return `${rowLabel} ${verb} ┘┐┌└─│ (the “j” is in normal letters)`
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

function decodeOsc5522NonceFromWrites(writes: readonly string[]): string | undefined {
  for (const raw of writes) {
    for (const m of raw.matchAll(/\x1b\]5522;type=wdata:mime=[A-Za-z0-9+/=]+;([A-Za-z0-9+/=]+)\x1b\\/g)) {
      try {
        const decoded = typeof Buffer !== "undefined" ? Buffer.from(m[1]!, "base64").toString("utf8") : atob(m[1]!)
        if (/^terminfo-osc(?:52|5522)-[0-9a-f-]{36}$/.test(decoded)) return decoded
      } catch {
        continue
      }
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
    return "The terminal doesn’t answer when it gets a link (OSC 8), so our test can’t see where the link leads."
  }
  // One mark's card speaks only of that mark: the terminal may well store the others.
  const mark = /^extensions\.osc(133|633)-([a-z])$/.exec(featureId)
  if (mark) {
    const what = mark[1] === "633" ? { e: "the command line", p: "the shell property" }[mark[2]!] : undefined
    const code = `OSC ${mark[1]};${mark[2]!.toUpperCase()}`
    // Many runs never sent these, so the sentence speaks of our test, not of a missing answer (#45888).
    return `Our test can’t see whether the terminal stores ${what ? `${what} (${code})` : `the mark ${code}`}.`
  }
  if (featureId.startsWith("extensions.osc133-") || featureId === "extensions.semantic-prompts") {
    return "Our test can’t see whether the terminal stores prompt marks (OSC 133)."
  }
  if (featureId === "extensions.osc-633-vscode" || featureId.startsWith("extensions.osc633-")) {
    return "Our test can’t see whether the terminal stores VS Code’s shell marks (OSC 633)."
  }
  if (featureId === "extensions.osc176-app-id") {
    return "Our test can’t see whether the terminal stores the app ID (OSC 176)."
  }
  if (featureId === "extensions.osc3008-context") {
    return "Our test can’t see whether the terminal stores shell context tags (OSC 3008)."
  }
  if (featureId === "extensions.osc440-audio") {
    return "Our test can’t see whether the terminal plays sounds (OSC 440)."
  }
  if (featureId === "extensions.osc666-termprop") {
    return "Our test can’t see whether the terminal stores properties (OSC 666)."
  }
  if (featureId === "extensions.osc710-font-normal") {
    return "Our test can’t see whether the terminal changes its font (OSC 710)."
  }
  if (featureId === "extensions.osc7-cwd") {
    return "Our test can’t see whether the terminal stores the folder (OSC 7)."
  }
  if (featureId === "extensions.osc1-icon" || featureId === "extensions.osc0-icon-title") {
    return "With default settings, our test can’t read the terminal’s icon name."
  }
  if (featureId === "modes.color-scheme-reporting") {
    return "The terminal doesn’t answer questions about mode 2031, and we didn’t change the theme here."
  }
  if (featureId === "modes.decsclm") {
    const answeredZero = exchange?.queries?.some((q) => q.match?.some((m) => /^\x1b\[\?4;0\$y$/.test(m)))
    return answeredZero
      ? "Asked about mode 4, the terminal answers 0: it doesn't know it, and we couldn’t see its scroll speed."
      : "The terminal doesn’t answer questions about mode 4, and we couldn’t see its scroll speed."
  }
  if (featureId === "extensions.osc9-progress") {
    return "Progress bars appear in the tab bar or taskbar outside the text grid, where our screenshots cannot observe them."
  }
  if (featureId === "extensions.osc555-flash") {
    return "The terminal doesn’t answer this command, and we couldn’t see whether the screen flashed."
  }
  if (/^extensions\.osc1\d\d-reset-/.test(featureId)) {
    return "Our test couldn’t change the color here, so it can’t see whether the reset works."
  }
  const mode = recognizedModeFromQuery(exchange)
  if (mode !== undefined) return `The terminal recognized mode ${mode}. This run could not verify its effect.`
  return "The terminal doesn’t answer this command, so our test can’t see whether it worked."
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
      return "The terminal recognized mode 5522 in its DECRPM reply, but verifying its clipboard effect requires an OSC 5522 write read back through OSC 52 and OSC 5522."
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
  kittyTransmitSetting?: string,
  subjectName?: string,
): string {
  switch (cause) {
    case "permission":
      return "The test needed an OS permission that this run did not have."
    case "policy-refused":
      return "This run’s security settings did not allow the test."
    case "brief-flash":
      return "The terminal doesn’t answer this command, and we couldn’t see whether the screen flashed."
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
      return "The test machine had no notification service, so nothing could arrive."
    case "mux-no-forwarding":
      return "Our test couldn’t see whether the multiplexer passes our command to the terminal around it."
    case "mux-no-icon":
      return "The multiplexer keeps no icon label apart from the window title, so there’s nothing to read."
    case "mux-screen-icon-sets-title":
      return featureId === "extensions.osc0-icon-title"
        ? "Screen sets the window title and keeps no separate icon name: it turns an icon name into a new window title."
        : "Screen turns an icon name into a new window title instead of keeping a separate icon name."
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
      return "Our test can’t read this terminal’s scroll history."
    case "missing-run-locale":
      return "This run did not record a locale, so the expected width for East Asian Ambiguous characters could not be determined."
    case "non-utf8-locale":
      return "This run used a non-UTF-8 locale, where wcwidth gives no defined width for East Asian Ambiguous characters."
    case "cjk-ambiguous-locale":
      return "This run used a CJK locale, where C libraries disagree on East Asian Ambiguous character widths."
    case "sync-output-no-reply-or-hold":
      return "The terminal doesn’t answer questions about mode 2026, and the screen didn’t show whether it waited."
    case "no-separate-icon-label":
      return "The terminal keeps no icon label apart from the window title, so there’s nothing to read."
    case "progress-outside-grid":
      return "Progress bars appear in the tab bar or taskbar outside the text grid, where our screenshots cannot observe them."
    case "progress-nowhere":
      return "Nothing changed in the window, the tab bar, the title bar or the Dock, and the terminal gives no answer. Our test has nowhere else to look."
    case "command-end-nowhere":
      return `Nothing changed in the window or its title bar after ${featureId === "extensions.osc633-d" ? "OSC 633;D" : "OSC 133;D"}, and the terminal gives no other way to see whether it stored the end of a command.`
    case "iterm2-notifications-off-and-macos":
      return "iTerm2 ships with notifications turned off in its default profile, and macOS also asks the person before an app may show them. Our test uses default settings and never presses Allow."
    case "macos-asks-first":
      if (
        featureId === "extensions.notifications" &&
        subjectName &&
        /^iterm2$/i.test(shortTerminalName(subjectName, subjectKind))
      ) {
        return "iTerm2 ships with notifications turned off in its default profile, and macOS also asks the person before an app may show them. Our test uses default settings and never presses Allow."
      }
      return "macOS asks the person before an app may show notifications. Our test never presses Allow, so it can’t see whether one would arrive."
    case "color-changed-third-frame":
      return "The color changed, but not to the shade we expected, so our test stopped before it checked the reset."
    case "cursor-already-test-color":
      return "The cursor still had our test color from an earlier test, so setting it again couldn’t show a change."
    case "warp-parser-log-not-enabled":
      return "This run didn’t record Warp’s own log, which can show whether Warp handles this command."
    case "clipboard-read-asks-user": {
      const who = subjectName ? shortTerminalName(subjectName, subjectKind) : "The terminal"
      return `${who} asks before a program may read the clipboard, and our test can’t answer that question for the user.`
    }
    case "no-sound-output":
      return "The test machine has no sound output, so our test couldn’t check whether the terminal plays sounds."
    case "warp-prompt-mark-shell-only":
      return "Warp reads this mark only in the shell's own prompt, not from a running program. We read this in Warp's newest public source code, which may not match this version exactly."
    case "no-decrqm-baseline":
      return "The terminal never answers questions about modes, so silence here doesn’t tell us anything."
    case "prereq-deccara-absent":
      return "DECSACE changes how DECCARA works, and DECCARA doesn’t work here."
    case "prereq-kitty-transmit-absent":
      if (subjectKind === "lib" && featureId === "extensions.kitty-graphics.display" && kittyTransmitSetting) {
        return `The library takes no Kitty images as delivered, so there was nothing to show. Its setting ${kittyTransmitSetting} turns them on.`
      }
      return `The ${subjectKind === "lib" ? "library" : "terminal"} didn’t confirm our test image, so we couldn’t test showing or animating it.`
    case "prereq-color-setup-absent":
      return "We couldn’t set a color here first, so there was nothing to reset or save."
    case "prereq-alt-screen-absent":
      return "The second screen never appeared, so we couldn’t test leaving it."
    case "prereq-alt-screen-capture":
      // #45920 (@cpo/term 09:27Z): the pictures were good — the terminal had already emptied the second screen, so the
      // reason names the terminal's own retention (probe-defs modes.ts: DECSET47 keeps no alternate content), not ours.
      return "The test text was already gone from the second screen when we came back with mode 47, so we can’t tell whether leaving with mode 1047 clears it."
    case "lib-prereq-setup-unhandled":
      return "The library doesn’t handle a command this test needs first."
    case "lib-no-child-env":
      return "This is passed on to the programs that a terminal app starts; the library starts none."
    case "lib-no-window-pixels":
      return "A headless library has no window, so it has no pixel dimensions to report."
    case "lib-no-font-metrics":
      return "A headless library has no rendered font or physical cell pixel dimensions to report."
    case "lib-delegates-da1":
      return "The library delegates terminal ID (DA1) replies to the host app."
    case "lib-no-pixel-renderer":
      return "The library draws nothing itself, so there’s no picture to check."
    case "lib-no-os-surface":
      return "A library has no window, so it can’t receive keys or clicks from the system."
    case "lib-no-mouse-encoder":
      return "The library doesn’t turn clicks into codes; that’s left to the app that uses it."
    case "lib-no-paste-encoder":
      return "The library doesn’t turn pastes into codes; that’s left to the app that uses it."
    case "lib-no-key-encoder":
      return "The library has no function that turns keys into the codes of this mode; that’s left to the app that uses it."
    case "lib-key-encoder-no-mode":
      return "The library can turn keys into codes, but its function for that has no option for this mode."
    case "lib-marks-no-end":
      return featureId === "extensions.osc-633-vscode"
        ? "The library keeps the marks for prompt, command and output, but not the end of a command (D) or its text (E)."
        : "The library keeps the marks for prompt, command and output, but not the end of a command (D)."
    case "lib-clipboard-asks-person":
      return "Whether a program may read the clipboard is up to the app around the library, and in our test that app is our own."
    case "lib-no-clipboard-add-on":
    case "lib-no-clipboard":
      return "The library has no clipboard of its own; the app that uses it has to bring one."
    case "lib-no-sign":
      return "The library doesn’t say whether it knows this command. An app can catch the command and handle it itself."
    case "lib-empty-keypad":
      return "The library ignores the keypad commands, and our test setup can’t send it a keypad key."
    case "lib-alt-screen-off":
      return "The library ships with its alternate screen off, and this mode turns the wheel into arrow keys only there."
    case "lib-progress-as-notification":
      return "This older run didn’t check whether vterm.js stores OSC 9;4 as a plain notification instead of a progress bar."
    case "lib-app-draws-scrolling":
      return "The app draws the scrolling; the library only stores the setting, so there’s no scrolling speed to measure."
    case "lib-unused-keypad":
      return "The headless package sends no keys, and xterm.js’s own key handling never uses application keypad mode."
    case "lib-adapter-answers-notify":
      return "The app shows notifications, not the library. Our test setup answered the question in its place."
    case "lib-private-echo-value":
      return "The library answers with an internal value that no app can read, and changing it has no effect."
    case "lib-no-default-color":
      return "The library has no theme colors until the app that uses it sets them."
    case "lib-no-viewport":
      return "The library has no view that could scroll or stay in place."
    case "lib-headless-package":
      return "The headless package leaves this to the app. xterm.js in a browser handles it by itself."
    case "lib-headless-package-allowed":
      return "The headless package leaves this to the app. xterm.js in a browser answers by itself once the app allows it."
    case "lib-asks-app":
      return "The library asks the app for this answer, and the app in our test gives it none."
    case "lib-app-takes-reports":
      return "The library answers this only when the app takes the status reports. The app in our test doesn’t."
    case "lib-no-history":
      return "The library keeps no lines that scroll off the top; it hands them to the app that uses it."
    case "lib-no-title-stack":
      return "The library doesn’t remember earlier titles; that’s left to the app that uses it."
    case "lib-delegated-to-app":
      return "The library hands this command to the app that uses it, so there’s no result of its own to check."
    case "lib-mux-holds-output":
      return "The library leaves this to WezTerm, which holds the output back before it reaches the library."
    case "lib-wasm-omits-reply":
      return "This WASM build of the library omits the host-app reply handler for this query."
    case "lib-no-cell-attr":
      return "The library has no function that tells us whether a cell has this style."
    case "lib-no-icon":
      return "The library keeps no icon label apart from the window title, so there’s nothing to read."
    case "lib-no-readback":
      return "The library has no function that shows our test whether this command worked."
    case "remote-control-off-by-default":
      return "We could only read this through remote control, which is off by default."
    case "notify-off-by-default":
      return "The terminal sends these notifications only after a setting is changed, and we test with default settings."
    case "outer-terminal-unsupported":
      return "The outer terminal did not support this feature, so the multiplexer’s own handling could not be isolated."
    case "mux-screen-color-setup-blocked":
      return featureId === "extensions.osc30001-color-stack-push" ||
        featureId === "extensions.osc30101-color-stack-pop"
        ? "Even the plain text color change our test starts with didn’t get through Screen, so there was nothing to save or restore. Kitty supports this command; Screen dropped it."
        : "Even the plain color change our test starts with didn’t get through Screen, so there was nothing to reset. Kitty supports this command; Screen dropped it."
    case "mux-or-outer-no-change":
      return "Even the plain color change our test starts with didn’t reach the screen. Either the multiplexer or its outer terminal could have dropped it."
    case "no-readback-surface":
      return subjectKind === "lib"
        ? "The library has no function that shows our test whether this command worked."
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
    if (featureId === "extensions.clipboard-paste") return "lib-no-paste-encoder"
    if (featureId.startsWith("input."))
      return featureId.includes("mouse") ? "lib-no-mouse-encoder" : "lib-no-key-encoder"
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
  declaredSequence?: string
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
    if (featureId === "modes.application-keypad") return apply("ESC O k", "Application keypad sequence")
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
      return apply(`ESC P 1 $ r ${sgr.code ? `0;${sgr.code}` : "…"} m ESC \\`, `“Style: ${sgr.label}”`)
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
    // D4 (@cpo/term, repairs-1225-2 part D, 25 Dec): the reply's flags value is the terminal's own answer, so the
    // Expected row shows the shape it must take, never a number taken from the question we asked.
    return apply("ESC [ ?… u", "The terminal’s own flags")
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
  const labelQ = queryCommands.find((q) => q === "\x1b[20t" || q === "\x1b[21t")
  if (labelQ) {
    const icon = labelQ === "\x1b[20t"
    const label = sentCommands
      .map((sent) => (icon ? /^\x1b\]1;([^\x07\x1b]+)/ : /^\x1b\]2;([^\x07\x1b]+)/).exec(sent)?.[1])
      .find((text) => text !== undefined)
    return apply(
      `ESC ]${icon ? "L" : "l"}${label ?? "…"} ESC \\`,
      icon ? "An answer with our icon label" : "An answer with our window title",
    )
  }
  const winopQ = queryCommands.find((q) => /^\x1b\[(14|16|18)(?:;\d+)*t$/.exec(q))
  if (winopQ) {
    const m = /^\x1b\[(14|16|18)/.exec(winopQ)!
    if (m[1] === "14") return apply("ESC [ 4;<h>;<w> t", "Text area’s size in pixels")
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
      const named = /^\x1b\]\d+;(?:(\d+);|([a-z_]+)=)\?/.exec(oscQ)
      const which = named?.[1] ? `${named[1]};` : named?.[2] ? `${named[2]}=` : ""
      return apply(`ESC ]${code};${which}rgb:… BEL`, "Current RGB color")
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

/** A terminal can draw the reference bytes wrong too. Keep the original pair for color specimens. */
export function expectedCaptureFor(status: AppCellStatus | undefined, captures?: TraceCaptures) {
  const expected = captures?.expected
  return status === "unsupported" && expected?.sha256 === captures?.observed?.sha256 ? undefined : expected
}

/** The first capture checks restoration. Only a later capture can show retention or clearing. */
function alternateScreenWords(featureId: string, captures?: TraceCaptures) {
  if (featureId !== "modes.altscreen-47" && featureId !== "modes.altscreen-1047") return
  if (!captures?.observed && !captures?.textCells) return
  switch (captures.part?.name) {
    case "retention":
      return {
        command: /^ESC \[ \?47 h$/,
        expected: "The old text is still on the second screen",
        no: "The old text is missing from the second screen",
      }
    case "clear-on-exit":
      return {
        command: /^ESC \[ \?1047 l$/,
        expected: "The test text is gone from the second screen",
        no: "The test text is still on the second screen",
      }
    case "":
    case undefined:
      return {
        command: /^ESC \[ \?(?:10)?47 l$/,
        expected: "The original screen is back",
        no: "The original screen isn’t back",
      }
  }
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
    if (featureId === "charsets.dec-line-drawing") {
      return "Line-drawing glyphs: ┘┐┌└─│"
    }
    if (featureId === "charsets.g0-g1-switching") return "Switched charset glyphs on screen"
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
const TEXT_SAMPLE_WORDS: Readonly<Record<string, string>> = {
  "👨\u200d👩\u200d👧": "a family emoji",
}

/**
 * A joined emoji sample said as what it is and where it lands, never as a run of code points:
 * "Print a family emoji in column 2". Every other sample keeps its code points: "e + U+0301" stays readable and exact.
 */
function textSampleWords(text: string, column?: number): string | undefined {
  if (!/\u200d/.test(text)) return undefined
  // A probe may add a plain letter after the sample ("👨‍👩‍👧X") to read the width past it; the name is of the sequence.
  const name = TEXT_SAMPLE_WORDS[text.replace(/[A-Za-z ]+$/, "")] ?? "a joined emoji"
  return `Print ${name}${column ? ` in column ${column}` : ""}`
}

/** The column of the last cursor placement a card already shows, so a written sample can say where it landed. */
function lastMoveColumn(rows: ReadonlyArray<{ raw: string }>): number | undefined {
  for (let i = rows.length - 1; i >= 0; i--) {
    const move = /^\x1b\[(\d+);(\d+)[Hf]$/.exec(rows[i]!.raw)
    if (move) return Number(move[2])
  }
  return undefined
}

function textWrittenWords(text: string): string {
  const tail = /^(.*[^\x20-\x7e])X$/su.exec(text)
  if (tail) return `Print ${tail[1]} and X`
  if (/^[\ufe0e\ufe0f]$/.test(text)) return "Print the mark that asks for an emoji"
  if (/[^\x20-\x7e]/.test(text)) return `Print ${text}`
  const repeated = /^(.)\1{3,}$/.exec(text)
  if (repeated) return `Print “${repeated[1]}” ×${text.length}`
  return text.length > 24 ? `Print “${text.slice(0, 24)}…”, ${text.length} characters` : `Print “${text}”`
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
  if (wrap) return { code: `ESC [ ${wrap};… R`, words: `Back to the last column of row ${wrap}` }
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
    /\blands the cursor at row (\d+), column (\d+)\b()/.exec(text) ??
    (base.code === CPR_FORMAT_CODE
      ? (/\b(?:to|at)\s+(\d+);(\d+)\b()/.exec(text) ?? /\brow (\d+), col(?:umn)? (\d+)\b()/i.exec(text))
      : null)
  if (target) {
    const shift = target[3] ? 1 : 0
    const pos = `${Number(target[1]) + shift};${Number(target[2]) + shift}`
    return apply(`ESC [ ${pos} R`, `“At ${pos}”`)
  }
  if (/\bDECRQSS reports\b/.test(text)) {
    const last = replies.findLast((reply) => /^\x1bP1\$r[\d;:]*m/.test(reply.raw))
    const words = /\breports none of\b/.test(text)
      ? "The style is off again"
      : featureId.includes("underline") && featureId.includes("color")
        ? "The style has our underline color"
        : base.words
    return status === "supported" && last ? apply(last.code, words) : { ...base, words }
  }
  const attribute = /\badvertises (?:(\w+) )?attribute (\d+)/i.exec(text)
  if (attribute) {
    const name = attribute[1] ? ` (${attribute[1]})` : ""
    return apply(`ESC [ ?…;${attribute[2]};… c`, `Terminal ID lists attribute ${attribute[2]}${name}`)
  }
  const mask = /\bflags include mask (\d+)/i.exec(text)
  if (mask) return apply(base.code?.endsWith(" u") ? base.code : "ESC [ ?… u", `Keyboard flags include ${mask[1]}`)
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
        return apply(`ESC [ ${modeReply.m[1]}${mode};… $ y`, `An answer for mode ${mode}: on or off`)
      }
      if (status !== "supported") {
        if (/^DECSTR resets\b/.test(text))
          return apply(`ESC [ ${modeReply.m[1]}${modeReply.m[2]};2 $ y`, "The mode is off")
        const demanded = plainAssertionSentence(text)
        if (demanded) return apply(`ESC [ ${modeReply.m[1]}${modeReply.m[2]};… $ y`, demanded)
      }
      return apply(
        `ESC [ ${modeReply.m[1]}${modeReply.m[2]};${modeReply.m[3]} $ y`,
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
    const advances = /^Each OSC 66 .* advances two columns/.test(text)
      ? /^\x1b\[(\d+);(\d+)R$/.exec(replies.find((r) => /^\x1b\[\d+;\d+R$/.test(r.raw))?.raw ?? "")
      : null
    if (advances) return apply(`ESC [ ${advances[1]};${Number(advances[2]) + 4} R`, sentence ?? base.words)
    if (/\boccupies two columns after ASCII calibration$/.test(text))
      return apply("ESC [ 1;4 R", sentence ?? base.words)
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

/** The step that takes the Kitty keyboard flags back off. */
const POP_KITTY_FLAGS = "Pop Kitty keyboard flags"

interface NoiseRow {
  readonly code: string
  readonly words: string
  readonly raw: string
  readonly underTest: boolean
  readonly isQuery?: boolean
}

/** The step list omits bare line plumbing; the card says so only when it did. */
const STEPS_SHORT_NOTE = "This is a short list: cursor moves, clears, resets and repeats are left out."
const STEPS_PLUMBING_NOTE = "Line breaks and tabs between the steps aren’t listed."

/** Rows a card of this size can drop because they say nothing: bare CR/LF/tab/backspace plumbing. */
function dropNoiseRows<T extends NoiseRow>(rows: readonly T[], dropPlumbing: boolean): T[] {
  return dropPlumbing ? rows.filter((r) => r.underTest || !isLinePlumbing(r.raw)) : [...rows]
}

/** A write that only resets or restores state: a style reset, clear, mode restore or keypad restore. */
/** The feature is the text itself, so the text drawn last decides, not the command before it. */
function screenShowsText(featureId: string): boolean {
  return /^(?:text|unicode|charsets|scrollback)\./.test(featureId)
}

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
    // The click-events test first proves its click with mouse tracking on, then turns tracking off: that is part of the
    // test, not its clean-up. Without the step the card says "tracking on, click, nothing reported" (#45888).
    const turnsControlOff = featureId === "input.kitty-click-events" && i < enableIdx
    if (enableIdx >= 0 && !turnsControlOff && isInputBytesTeardownWrite(ev.sequence)) continue
    const isPrimary = enableIdx === i || (enableIdx < 0 && !isInputBytesTeardownWrite(ev.sequence))
    for (const cmd of splitRawCommands(ev.sequence)) {
      if (isDa1Fence(cmd.raw) || isResetOrClearCommand(cmd.raw) || cmd.raw === "\x1b[2K") continue
      if (cmd.isText && !isPrimary) continue
      if (/^\x1b\[\d+;\d+H$/.test(cmd.raw)) continue
      const rawCode = cmd.isText ? cmd.raw.trim() : formatControlBytes(cmd.raw)
      if (!rawCode) continue
      const trimmed = trimCode(rawCode)
      const words = explainSentCommand(cmd.raw, cmd.isText, false).words
      // A command sent once more is listed once, unless the run took the Kitty flags off in between. Then the first
      // round only checked that the terminal takes a key at all, and the card shows the round that decides: without
      // the second "Turn on" the key press would stand after the "Pop", where nothing is expected of it (#45920).
      const before = builtSteps.findLastIndex((s) => s.code === trimmed.code && s.words === words)
      if (before >= 0) {
        if (!builtSteps.slice(before + 1).some((s) => s.words === POP_KITTY_FLAGS)) continue
        builtSteps.length = 0
      }
      builtSteps.push({
        num: builtSteps.length + 1,
        code: trimmed.code,
        ...(trimmed.fullCode ? { fullCode: trimmed.fullCode } : {}),
        // Rule 2: on an input-bytes card the run judges the input it injected (the paste, the key press), so every
        // command it only sent is setup, never the marked step.
        setup: true,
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
    steps.push({
      num: 1,
      code: "",
      codeMuted: "not recorded",
      words: featureName,
      note: "This run didn’t record the exact bytes",
    })
  }
  steps.push({
    num: steps.length + 1,
    code: "",
    ...(status === "supported" || status === "unsupported"
      ? { result: status === "supported" ? ("pass" as const) : ("fail" as const) }
      : {}),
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
    exchange?.storedReport !== undefined
      ? (exchange.storedReport ?? undefined)
      : (decidingRaw ??
        (typeof targetEvent?.match?.[0] === "string" && targetEvent.match[0].length > 0
          ? targetEvent.match[0]
          : undefined))
  if (rawReply && rawReply.startsWith("\x1b") && rawReply.endsWith("a") && !rawReply.endsWith("\x1b[a")) {
    rawReply = rawReply.slice(0, -1)
  }

  let received: CardReceivedRow
  let customVerdict: string | undefined

  if (!rawReply) {
    const storedNothing = exchange?.storedReport === null
    received = {
      codeMuted: "nothing",
      words: storedNothing
        ? "Nothing arrived"
        : featureId.includes("paste")
          ? "No pasted text received"
          : featureId.includes("mouse") || featureId.includes("click")
            ? "No mouse report sent"
            : "No input sequence received",
      ...(storedNothing ? { nothingArrived: true } : {}),
    }
    customVerdict = storedNothing
      ? "Nothing arrived"
      : featureId.includes("mouse") || featureId.includes("click")
        ? "No report received"
        : "No input sent"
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
    const invisible = /^[\x00-\x1f\x7f]$/.test(rawReply) ? explainReplyCommand(rawReply).words : undefined
    received = {
      code: invisible ?? t.code,
      ...(!invisible && t.fullCode ? { fullCode: t.fullCode } : {}),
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
/** The emoji tests try one plain emoji first and stop when even that is gone, so the card speaks of that one. */
const DROPPED_EMOJI = "The library drops even a plain emoji"

function libraryDecidingText(state: unknown, ok: boolean, featureId: string): LibraryCardText | undefined {
  const rec = libraryStateRecord(state)
  if (!rec) return undefined

  const cellIn = (value: unknown): Record<string, unknown> | undefined =>
    value && typeof value === "object" && typeof (value as { char?: unknown }).char === "string"
      ? (value as Record<string, unknown>)
      : undefined

  // E11 (@cpo/term, repairs-1225-3): the JS libraries drop the supplementary-plane scalar before it reaches a cell,
  // so the row holds only the marker printed after it and that marker sits in column 0. A library that stores the
  // sample as two one-column letters keeps both cells; this one keeps none, and the card must not call that a split.
  const controlRow = rec.control
  if (
    /^text\.wide\.emoji-/.test(featureId) &&
    Array.isArray(controlRow) &&
    rec.controlIndex === 0 &&
    (() => {
      const cells = controlRow.map((cell) => (typeof cell === "string" ? cell.trim() : ""))
      const first = cells.findIndex((cell) => cell !== "")
      return first === 0 && cells[0]!.length === 1 && cells[0]!.charCodeAt(0) < 0x80
    })()
  ) {
    return {
      expected: "The emoji is two columns wide",
      received: DROPPED_EMOJI,
      closing: `${DROPPED_EMOJI}.`,
      history: ["The marker printed after the sample sits in column 0, so no cell was written for the sample"],
    }
  }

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
          ? `It knows mode ${mode.mode}: ${mode.value} after setting it, ${reset.value} after resetting it`
          : mode.value === "not recognized"
            ? `Mode ${mode.mode}: not recognized after setting it`
            : `It knows mode ${mode.mode}: ${mode.value} after setting it`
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
    // Bytes are named, as on every other card: printed raw, the ESC of a reply is invisible.
    const received = `${label}: ${/[\x00-\x1f\x7f]/.test(value) ? formatControlBytes(value) : `“${value}”`}`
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

const KIND_PATTERNS: ReadonlyArray<{ readonly pattern: RegExp; readonly kind: "mode" | "arrival" | "environment" }> =
  KIND_ROWS.map(({ pattern, kind }) => ({ pattern: new RegExp(pattern), kind }))

function wordingKind(featureId: string): "mode" | "arrival" | "environment" | undefined {
  return KIND_PATTERNS.find(({ pattern }) => pattern.test(featureId))?.kind
}

function storedFacts(model: CardModel): Readonly<Record<string, string | boolean | undefined>> {
  const received = model.received
  return {
    unknown: model.unknownCommand,
    silent: received?.silent,
    codeMuted: received?.codeMuted,
    nothingArrived: received?.nothingArrived,
    modeValue: received?.modeValue,
    unchanged: received?.unchanged,
    cursorRow: received?.cursor ? String(received.cursor.row) : undefined,
    cursorColumn: received?.cursor ? String(received.cursor.column) : undefined,
    storedWidth: received?.storedWidth === undefined ? undefined : String(received.storedWidth),
    withheld: received?.withheld,
    outerToken: received?.outerToken,
    notImplemented: / not implemented$/.test(received?.words ?? ""),
  }
}

/** What the stored library state itself shows, for the tests whose own sentence would say more than the run did. */
function storedRead(featureId: string, parserState: unknown): string | undefined {
  if (!parserState || typeof parserState !== "object" || Array.isArray(parserState)) return undefined
  const state = parserState as {
    after?: { col?: unknown } | readonly (readonly unknown[])[]
    rect?: unknown
    stream?: unknown
    setMode?: unknown
    resetMode?: unknown
    hostHistory?: { available?: unknown }
  }
  if (featureId === "scrollback.alt-screen" || featureId === "erase.screen.scrollback")
    return state.hostHistory?.available === false ? "no-history" : undefined
  if (featureId === "text.tbc")
    return !Array.isArray(state.after) && (state.after as { col?: unknown } | undefined)?.col === 1
      ? "no-tab-stop"
      : undefined
  if (featureId === "editing.decsace")
    return typeof state.rect === "string" && state.rect === state.stream ? "same-cells" : undefined
  if (featureId === "modes.reverse-video")
    return state.setMode === true && state.resetMode === false ? "mode-answer-differs" : undefined
  if (featureId !== "charsets.utf8" || !Array.isArray(state.after)) return undefined
  const row = (state.after as readonly (readonly unknown[])[])[0] ?? []
  if (row[1] !== "é") return undefined
  return row[2] === "世" ? "wide-in-one-column" : "only-e-acute"
}

/** The rules the history tests of the alternate screen grade; the older test's rule compared the main screen's text. */
const ALT_SCREEN_HISTORY_RULE = /^ESC \[ \? 1049 .*scrollback/

/**
 * Whether a stored result comes from the older form of its test, whose sentences are in OLDER_SENTENCE_ROWS. The
 * wheel test counts as the newer one only with an answer read after mode 1007 went on and off again.
 */
function fromOlderTest(input: BuildCardInput): boolean {
  if (input.featureId === "scrollback.alt-screen")
    return !input.exchange?.assertions?.some((assertion) => ALT_SCREEN_HISTORY_RULE.test(assertion.expected))
  if (input.featureId !== "modes.alt-scroll-1007" || input.subjectKind === "lib") return false
  const events = input.exchange?.events ?? []
  const wrote = (event: TraceEvent, bytes: string) => event.kind === "write" && event.sequence?.includes(bytes) === true
  const on = events.findIndex((event) => wrote(event, "\x1b[?1007h"))
  const offAgain = events.findIndex((event, index) => index > on && wrote(event, "\x1b[?1007l"))
  return on < 0 || offAgain < 0 || !events.slice(offAgain).some((event) => event.kind === "query" && event.match)
}

function factHolds(facts: Readonly<Record<string, string | boolean | undefined>>, row: FactRow): boolean {
  return row.facts.every((condition) => {
    const value = facts[condition.path]
    if (value === undefined) return false
    if (condition.equals !== undefined) return value === condition.equals
    if (condition.oneOf) return condition.oneOf.includes(String(value))
    return true
  })
}

/** The plain name and mode number of a mode question, for the words beside its reply (rule 18). */
const MODE_PLAIN: Readonly<Record<string, { readonly name: string; readonly mode: string }>> = {
  "modes.decsclm": { name: "smooth scrolling", mode: "4" },
  "modes.decsscls": { name: "smooth scrolling", mode: "4" },
  "input.urxvt-mouse": { name: "urxvt mouse mode", mode: "1015" },
  "modes.alt-scroll-1007": { name: "alternate scroll", mode: "1007" },
  "modes.synchronized-output": { name: "synchronized output", mode: "2026" },
  "modes.color-scheme-reporting": { name: "color scheme reporting", mode: "2031" },
  "extensions.osc5522-clipboard": { name: "the clipboard protocol from OSC 5522", mode: "5522" },
}

/**
 * The modes whose card may only say the terminal knows them, when the run stored a DECRPM answer and no effect.
 * The probe asks "do you know mode N?"; that answer proves knowledge of the mode, never that turning it on did
 * anything, so the card names the mode instead of claiming the effect.
 */
const MODE_KNOWLEDGE: Readonly<Record<string, { readonly name: string; readonly mode: string }>> = {
  "modes.application-cursor": { name: "application cursor keys", mode: "1" },
  "modes.auto-wrap": { name: "auto-wrap", mode: "7" },
  "modes.bracketed-paste": { name: "bracketed paste", mode: "2004" },
  "modes.mouse-all": { name: "all-motion mouse", mode: "1003" },
  "modes.mouse-sgr": { name: "SGR mouse mode", mode: "1006" },
  "modes.mouse-tracking": { name: "mouse tracking", mode: "1000" },
  "input.x10-mouse": { name: "X10 mouse reporting", mode: "9" },
  "modes.alt-screen.enter": { name: "the alternate screen", mode: "1049" },
  "modes.deccolm": { name: "the 80/132 column switch", mode: "3" },
  "modes.focus-tracking": { name: "focus tracking", mode: "1004" },
  "modes.utf8-mouse-1005": { name: "UTF-8 mouse mode", mode: "1005" },
  "modes.synchronized-output": { name: "synchronized output", mode: "2026" },
  "modes.color-scheme-reporting": { name: "color scheme reporting", mode: "2031" },
  "modes.reverse-video": { name: "reverse video", mode: "5" },
  "modes.decsclm": { name: "smooth scrolling", mode: "4" },
}

/** The one sentence a mode-knowledge card may print, or undefined for a feature that has an effect of its own. */
export function modeKnowledgeSentence(featureId: string): string | undefined {
  const plain = MODE_KNOWLEDGE[featureId]
  return plain ? `The terminal knows ${plain.name} (mode ${plain.mode})` : undefined
}

/** The command a feature sends, in its shortest form: "OSC 52", "mode 2004", "SGR 3", else its CSI sequence. */
function commandName(featureId: string, declaredSequence: string | undefined): string | undefined {
  if (COMMAND_NAMES[featureId]) return COMMAND_NAMES[featureId]
  const sequence = declaredSequence?.split(" → ")[0]?.replace(/^ESC \[/, "CSI") ?? ""
  // A shell mark is one letter of its command, and 9;4 one number: a library asked for one says nothing about the others.
  const part = /^extensions\.(?:semantic-prompts|osc-633-vscode)$/.test(featureId)
    ? /^ESC \] (\d+)/
    : /^ESC \] (\d+(?: ; (?:[A-Z]\b|4\b))?)/
  const osc = part.exec(sequence)?.[1]?.replaceAll(" ", "")
  const mode = /^CSI \? (\d+) h/.exec(sequence)?.[1]
  const style = /^CSI (\d[\d:–]*) m$/.exec(sequence)?.[1]
  return osc
    ? `OSC ${osc}`
    : mode
      ? `mode ${mode}`
      : style
        ? `SGR ${style}`
        : sequence.startsWith("CSI ")
          ? sequence
          : undefined
}

/** The color or distance this run sent, for the sentences that name it. */
function sentNumber(model: CardModel, featureId: string): string | undefined {
  const pattern = featureId.startsWith("sgr.") ? /[34]8[;:]5[;:](\d+)/ : /\[ (\d+) [ABCD](?= |$)/
  return model.steps.map((step) => pattern.exec(step.fullCode ?? step.code ?? "")?.[1]).findLast(Boolean)
}

const APP_OWN_LOG_READ = /^Read the app['’]s own log of commands it does not handle\.?$/i
const APP_OWN_LOG_LISTED = /^It listed ((?:OSC|CSI) [A-Za-z0-9;]+)\b/

/** The command an app's own unhandled-command log listed, from trace evidence (works for any program, #34529 Piece 119). */
function appLogListedCommand(evidence: readonly string[] | undefined): string | undefined {
  if (!evidence?.some((line) => APP_OWN_LOG_READ.test(line.trim()))) return undefined
  return evidence.map((line) => APP_OWN_LOG_LISTED.exec(line.trim())?.[1]).find(Boolean)
}

/** Decode Alacritty's `[unhandled osc_dispatch]: [['1''3''3'],['B'],]` into `OSC 133;B`, `OSC 9;4`, `OSC 555`, etc. */
function vteOscLogCommand(text: string): string | undefined {
  const m = /\[unhandled osc_dispatch\]:\s*\[((?:\[[^\]]*\],?\s*)+)\]/.exec(text)
  if (!m?.[1]) return undefined
  const parts = [...m[1].matchAll(/\[([^\]]*)\]/g)].map((part) => part[1]!.replaceAll("'", ""))
  const num = parts[0]
  if (!num || !/^\d+$/.test(num)) return undefined
  const sub = parts[1]
  if ((num === "133" || num === "633") && sub && /^[A-Z]$/.test(sub)) return `OSC ${num};${sub}`
  if (num === "9" && sub === "4") return "OSC 9;4"
  return `OSC ${num}`
}

/** When an own-log entry names only the top-level OSC number (133, 633, or 9), refine from the sent step. */
function refineOwnLogSubcommand(command: string, model: CardModel): string {
  if (command === "OSC 133" || command === "OSC 633") {
    const num = command.slice(4)
    const re = new RegExp(`ESC \\]${num};([A-Z])(?:\\b|;|\\s)`)
    const letter = model.steps.map((step) => re.exec(step.fullCode ?? step.code ?? "")?.[1]).findLast(Boolean)
    if (letter) return `OSC ${num};${letter}`
  }
  if (command === "OSC 9") {
    if (model.steps.some((step) => /ESC \]9;4(?:;|\s|\b)/.test(step.fullCode ?? step.code ?? ""))) return "OSC 9;4"
  }
  return command
}

/** The OSC or CSI number a stored log line names ("Unknown OSC escape code: 113" -> "OSC 113"), falling back to trace evidence. */
function logCommandName(model: CardModel, evidence?: readonly string[]): string | undefined {
  const text = model.received?.words ?? ""
  const vte = vteOscLogCommand(text)
  if (vte) return vte
  // A shell mark is one letter of its command: the log of one says nothing about the others.
  const osc = /\bOSC\b[^0-9]{0,30}(\d+)(?:[; ]([A-Z]|4)(?![A-Za-z0-9]))?/.exec(text)
  if (osc) {
    const sub = osc[2] && (osc[2] !== "4" || osc[1] === "9") ? `;${osc[2]}` : ""
    return refineOwnLogSubcommand(`OSC ${osc[1]}${sub}`, model)
  }
  const csi = /\bCSI\b[^0-9]{0,30}(\d+)/i.exec(text)
  if (csi) return `CSI ${csi[1]}`
  const listed = appLogListedCommand(evidence)
  return listed ? refineOwnLogSubcommand(listed, model) : undefined
}

/** Widths in words, so the Actual sentence differs from "two columns wide" in the number alone. */
const SMALL_NUMBERS = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"] as const

/** The terminal's own log line as the Actual strip, with the number it names marked. */
function logStrip(line: string, command: string | undefined, name: string): Partial<CardReceivedRow> {
  const code = line.replace(/^\[[A-Z ]+\]\s*/, "")
  const digits = /\d+/.exec(command ?? "")?.[0]
  const at = digits ? code.lastIndexOf(digits) : -1
  return {
    code,
    ...(code === line ? {} : { fullCode: line }),
    ...(digits && at >= 0 ? { differs: [at, at + digits.length] as const } : {}),
    codeNote: `From ${name}’s own log`,
  }
}

/**
 * Whether the run stored an answer at all (#45920, @cpo/term): a card may say the terminal "answers with something
 * else" only when the trace holds a reply — its bytes, or the value read back from the terminal's own state. A screen
 * or outer-log result whose trace holds neither records no answer, so the card says the terminal doesn't answer.
 */
function storedAnswer(model: CardModel): boolean {
  const received = model.received
  return Boolean(
    received && (received.code !== undefined || received.fullCode !== undefined || received.value !== undefined),
  )
}

function failingFact(
  model: CardModel,
  kind: "mode" | "arrival" | "environment" | undefined,
  who: string,
  featureId: string,
  subjectKind: string | undefined,
  name: string,
  sent: string | undefined,
  read: string | undefined,
  evidence?: readonly string[],
):
  | (Pick<FactRow, "id" | "expected" | "expectedWins" | "note" | "preferTestSentence"> & { readonly words: string })
  | undefined {
  const facts = { ...storedFacts(model), read }
  const subject = subjectKind === "lib" ? "lib" : subjectKind === "mux" ? "mux" : "app"
  // The two pages about a whole family of marks speak of the family, though the log names one mark.
  const family = /^extensions\.(?:semantic-prompts|osc-633-vscode)$/.test(featureId)
  const rawCommand = logCommandName(model, evidence)
  const command = family ? rawCommand?.replace(/;[A-Z]$/, "") : rawCommand
  const plain = MODE_PLAIN[featureId] ?? MODE_KNOWLEDGE[featureId]
  for (const row of FACT_ROWS) {
    if (row.kinds && (kind === undefined || !row.kinds.includes(kind))) continue
    if (row.except?.includes(featureId)) continue
    if (row.only && !row.only.includes(featureId)) continue
    if (row.onlyKind && !row.onlyKind.includes(subject)) continue
    if (!factHolds(facts, row)) continue
    const own = row.sentenceByTest?.[featureId]
    const words = own ?? row.sentence
    if (!words) continue
    if (words.includes("{osc}") && command === undefined) continue
    if (words.includes("{mode}") && plain === undefined) continue
    // The wide-character rows read the width from the stored column; the sample starts in column 2. A column that
    // cannot give a width of at least one leaves the row to the next fact (the cursor position, said plainly).
    const width =
      facts.storedWidth !== undefined
        ? Number(facts.storedWidth)
        : facts.cursorColumn === undefined
          ? undefined
          : Number(facts.cursorColumn) - 2
    if (words.includes("{width}") && (width === undefined || !(width >= 1))) continue
    if (words.includes("{widthColumns}") && (width === undefined || !(width >= 1))) continue
    const fill = (text: string): string =>
      text
        .replaceAll("{who}", who)
        .replaceAll("{name}", name)
        .replaceAll("{osc}", command ?? "")
        .replaceAll("{command}", sent ?? "this command")
        .replaceAll("{row}", String(facts.cursorRow))
        .replaceAll("{column}", String(facts.cursorColumn))
        .replaceAll("{width}", String(width))
        .replaceAll(
          "{widthColumns}",
          `${SMALL_NUMBERS[width ?? -1] ?? String(width)} ${width === 1 ? "column" : "columns"}`,
        )
        .replaceAll("{modeName}", plain ? plain.name.replace(/^./, (c) => c.toUpperCase()) : "")
        .replaceAll("{plainMode}", plain?.name ?? "")
        .replaceAll("{mode}", plain?.mode ?? "")
    return {
      id: row.id,
      words: fill(words),
      ...(row.expected ? { expected: fill(row.expected) } : {}),
      ...(row.expectedWins ? { expectedWins: true } : {}),
      ...(row.note ? { note: row.note } : {}),
      ...(row.preferTestSentence && own === undefined ? { preferTestSentence: true } : {}),
    }
  }
  return undefined
}

/** The Expected sentence turned negative (rule 18): "The image is on screen" -> "The image isn't on screen". */
const NEGATED_VERBS = new Set([
  "join",
  "rewrap",
  "move",
  "arrive",
  "change",
  "wrap",
  "stay",
  "appear",
  "take",
  "show",
  "draw",
  "send",
  "come",
  "blink",
  "flash",
  "scroll",
  "erase",
  "fill",
  "insert",
  "remove",
  "swap",
  "mark",
  "record",
  "report",
  "reset",
  "restore",
  "pass",
  "start",
  "end",
  "go",
  "get",
  "leave",
  "remain",
  "follow",
  "split",
  "cover",
])
const NOT_A_VERB = new Set([
  "in",
  "on",
  "at",
  "to",
  "up",
  "down",
  "into",
  "over",
  "from",
  "with",
  "by",
  "for",
  "of",
  "out",
  "off",
  "left",
  "right",
  "again",
  "now",
  "back",
  "the",
  "a",
  "an",
  "two",
  "three",
  "one",
  "four",
  "its",
  "their",
  "his",
  "her",
])

function negativeSentence(sentence: string): string | undefined {
  const text = sentence.trim().replace(/\.+$/, "")
  const negative: Record<string, string> = { is: "isn’t", are: "aren’t", was: "wasn’t", were: "weren’t" }
  const aux = /\b(is|are|was|were|has|have)\s/.exec(text)
  if (aux) {
    const word = aux[1]!
    if (word === "has" || word === "have") {
      return `${text.slice(0, aux.index)}${word === "has" ? "doesn’t have" : "don’t have"} ${text.slice(aux.index + word.length + 1)}`
    }
    return `${text.slice(0, aux.index)}${negative[word]} ${text.slice(aux.index + word.length + 1)}`
  }
  const words = text.split(" ")
  for (let i = 1; i < words.length; i++) {
    const token = words[i]!
    if (!/^[a-z]+s$/.test(token) || NOT_A_VERB.has(token)) continue
    const next = words[i + 1]?.toLowerCase()
    // "The letters join ..." — the noun ends in s and a base verb follows: the subject is plural.
    if (next !== undefined && NEGATED_VERBS.has(next)) {
      return [...words.slice(0, i + 1), "don’t", ...words.slice(i + 1)].join(" ")
    }
    const stem = token.endsWith("ies")
      ? `${token.slice(0, -3)}y`
      : /(?:ch|sh|ss|x|z)es$/.test(token)
        ? token.slice(0, -2)
        : token.slice(0, -1)
    return [...words.slice(0, i), "doesn’t", stem, ...words.slice(i + 1)].join(" ")
  }
  return undefined
}

function isHarnessLabel(words: string): boolean {
  const text = words.trim()
  return HARNESS_LABELS.some((label) =>
    label.exact !== undefined ? label.exact === text : text.startsWith(label.prefix ?? "\u0000"),
  )
}

function stripStoredRead(received: CardReceivedRow | undefined, words: string): CardReceivedRow | undefined {
  if (!received || received.isLog === true) return undefined
  const stored = received.words
  const readback = !received.code && stored && !sameLine(stored, words) && !isHarnessLabel(stored) ? stored : undefined
  return { ...received, words, ...(readback ? { value: readback } : {}) }
}

function swapSubject(sentence: string, who: string): string {
  return who === "The terminal" ? sentence : sentence.replace(/^The terminal /, `${who} `)
}

function modeAnswerSentence(value: string | undefined, noun: string): string | undefined {
  const subject = noun === "this setting" ? "This setting" : "The mode"
  return value === "1"
    ? `${subject} is on`
    : value === "2"
      ? `${subject} is off`
      : value === "3"
        ? `${subject} is always on`
        : value === "4"
          ? `${subject} is always off`
          : undefined
}

function sameLine(a: string, b: string): boolean {
  const flat = (text: string) => text.trim().replace(/\.+$/, "").replace(/\s+/g, " ").toLowerCase()
  return flat(a) === flat(b)
}

function applyTestSentences(
  model: CardModel,
  featureId: string,
  subjectKind: string | undefined,
  shortSubjectName: string | undefined,
  declaredSequence: string | undefined,
  read?: string,
  older = false,
  evidence?: readonly string[],
): CardModel {
  const side = subjectKind === "lib" ? "lib" : subjectKind === "mux" ? "mux" : "app"
  const table = (older ? OLDER_SENTENCE_ROWS : TEST_SENTENCES)[featureId]
  const entry = table && "sides" in table ? (table.sides[side] ?? table.sides.app) : table
  if (!model.measured || !model.verdict) return model
  const who = side === "lib" ? "The library" : side === "mux" ? "The multiplexer" : "The terminal"
  const tone = model.verdict.tone
  const kind = wordingKind(featureId)
  const modeNoun = /^extensions\.kitty-keyboard/.test(featureId) ? "this setting" : "the mode"
  const asked = Boolean(entry && "asked" in entry)
  const name = shortSubjectName?.trim() || who
  const fact =
    tone === "ok"
      ? undefined
      : failingFact(model, kind, who, featureId, subjectKind, name, commandName(featureId, declaredSequence), read, evidence)
  const logFact = fact?.id === "log-unhandled"
  const modeAnswered = fact?.id.startsWith("mode-") === true && !asked
  // Rule 18: both sides are whole sentences in the present, and the Actual changes only what differs.
  const modeExpected = `${who} answers that ${modeNoun} is on`
  const explicitExpected = entry && "expected" in entry ? entry.expected : undefined
  const unanswered = fact?.id === "silent" || fact?.id === "no-reply" ? UNANSWERED_ROWS[featureId] : undefined
  const expected = unanswered
    ? `${who} ${unanswered}`
    : fact?.expectedWins || (entry && logFact)
      ? fact?.expected
      : !entry
        ? undefined
        : explicitExpected
          ? explicitExpected
          : fact?.expected
            ? fact.expected
            : modeAnswered
              ? modeExpected
              : asked && entry && "asked" in entry
                ? kind === "mode"
                  ? modeExpected
                  : (entry.expected ?? `${who} answers with ${entry.asked}`)
                : "expected" in entry
                  ? entry.expected
                  : undefined
  // Rule 18: the subject is the same on both sides, so a library card's Expected says "The library" where its Actual
  // does.
  const number = sentNumber(model, featureId)
  const say = (words: string): string =>
    swapSubject(
      number === undefined
        ? words.replace("color {n} of the 256 colors", "the color we sent").replace("color {n}", "the color we sent")
        : words.replaceAll("{n}", number),
      who,
    )
  const expectedText = expected === undefined ? undefined : say(expected)
  const withExpected: CardModel =
    !model.expected || !expectedText || model.expected.words === expectedText
      ? model
      : { ...model, expected: { ...model.expected, words: expectedText } }
  if (tone === "ok" && !entry && subjectKind === "lib" && model.received?.ownSentence === true) {
    const stored = stripStoredRead(model.received, model.verdict.text.replace(/\.+$/, ""))
    return stored ? { ...withExpected, received: stored } : withExpected
  }
  if (tone === "ok") {
    if (!entry) return model
    const knowledge = withExpected.modeAnswerOnly ? modeKnowledgeSentence(featureId) : undefined
    const answer = withExpected.modeAnswerOnly
      ? modeAnswerSentence(withExpected.received?.modeValue, modeNoun)
      : undefined
    const yes = answer
      ? "It knows this mode."
      : asked
        ? (entry.yes ?? `The terminal answered with ${entry.asked}.`)
        : entry.yes
    if (!yes) return withExpected
    const text = swapSubject(yes, who)
    const known = knowledge === undefined ? undefined : swapSubject(knowledge, who)
    // A run that stored only a mode answer proves that the terminal knows the mode, never that its effect happened,
    // so both sides carry the same sentence from what was checked.
    const base =
      known !== undefined && withExpected.expected
        ? { ...withExpected, expected: { ...withExpected.expected, words: known } }
        : withExpected
    // Rule 18: a passed card's Actual is its Expected sentence; the closing line keeps its own words.
    const present = base.expected?.words
    const stripped = stripStoredRead(base.received, (present ?? text).replace(/\.+$/, ""))
    const said = stripped && present ? { ...stripped, ownSentence: true } : stripped
    const received = said
      ? known !== undefined
        ? { ...said, words: known, ...(answer ? { value: answer } : {}) }
        : answer
          ? { ...said, value: answer }
          : said
      : undefined
    return { ...base, ...(received ? { received } : {}), verdict: { tone, text }, closing: text }
  }
  const sentCode = model.received?.code?.trim()
  const otherCode =
    featureId === "modes.application-keypad" && sentCode === "+"
      ? "The + key still sends a plain +"
      : older && featureId === "modes.alt-scroll-1007" && sentCode === "ESC O A"
        ? "The mouse wheel sends the arrow key in its other form"
        : undefined
  const rowPrefers = fact?.preferTestSentence === true && entry?.no !== undefined
  const negated =
    (fact?.words === "Nothing arrived" || fact?.id === "unchanged") && !rowPrefers && expectedText
      ? negativeSentence(expectedText)
      : undefined
  // E11 (@cpo/term, repairs-1225-3): a library that drops the wide sample has no split to name, and the test's
  // two-letters sentence would describe one it never made.
  const sentence =
    model.received?.droppedSample === true
      ? DROPPED_EMOJI
      : model.received?.emptyList === true
        ? "The library answers with an empty list"
        : rowPrefers
          ? say(entry!.no!)
          : (negated ??
            fact?.words ??
            otherCode ??
            (entry?.no === undefined ? undefined : say(entry.no)) ??
            (asked
              ? storedAnswer(model)
                ? `${who} answers with something else`
                : `${who} doesn’t answer`
              : entry
                ? model.received?.words
                : undefined))
  if (!sentence) return withExpected
  const plain = sentence.replace(/\.+$/, "")
  // When the run stored only the terminal's own log line, the Actual row says what that line proves and the strip
  // shows the line itself, so a reader gets the verdict first and the proof under it.
  const received = !model.received
    ? undefined
    : model.received.isLog === true
      ? model.received.words.startsWith("Listed ")
        ? { words: plain, codeNote: `From ${name}’s own log` }
        : { words: plain, ...logStrip(model.received.words, logCommandName(model, evidence), name) }
      : { ...model.received, words: plain, ...(fact?.note ? { codeNote: fact.note } : {}) }
  return {
    ...withExpected,
    ...(received ? { received } : {}),
    ...(model.received?.isLog === true && withExpected.expected && !withExpected.expected.code
      ? { expected: { ...withExpected.expected, codeNote: "No error" } }
      : {}),
    verdict: { tone, text: `${plain}.` },
    closing: `${plain}.`,
  }
}

/** Rules 4, 7, 19, 20: the strip never shows a cut or placeholder code, and marks the part that differs, from stored
 * values only. A mode report's required value is the one the test asks for; the note names what each value means. */
const MODE_VALUE_NOTE: Readonly<Record<string, string>> = {
  "0": "0 = unknown mode",
  "1": "1 = on",
  "2": "2 = known, off right now",
  "3": "3 = always on",
  "4": "4 = always off",
}

/** #45920: a gray note stays only when it says something the card's own sentences do not already say. */
export function codeNoteSaidElsewhere(note: string, texts: readonly (string | undefined)[]): boolean {
  const meaning = note.replace(/^\d+\s*=\s*/u, "")
  return meaning !== "" && texts.some((text) => Boolean(text?.includes(meaning)))
}

function decorateStrips(model: CardModel, featureId: string): CardModel {
  let expected = model.expected
  let received = model.received
  // Rule 7: an Expected row never shows <w>;<h>; a range form ("?1003;… $ y") is what the test requires.
  const isPlaceholder = (code: string | undefined): boolean => Boolean(code && /<w>;<h>/.test(code))
  if (expected?.code && isPlaceholder(expected.code)) {
    const compared: Record<string, string> = {
      // The reply is width, height and baseline in pixels, never columns and rows.
      "extensions.osc1337-cellsize": "Cell width and height, in pixels",
      "extensions.osc776-cell-size": "Cell width and height, in pixels",
      "extensions.sixel-geometry-report": "Image width and height it uses now, in pixels",
    }
    const { code: dropped, ...rest } = expected
    // Rule 4: the whole code stays in Technical details; rule 7: never <w>;<h> on the card; rule 20: the strip says
    // what was compared, and the run stored no value because the terminal never answered.
    expected = {
      ...rest,
      ...(rest.fullCode === undefined ? { fullCode: dropped } : {}),
      ...(compared[featureId] === undefined
        ? { codeNote: "What a reply would hold" }
        : { codeNote: compared[featureId] }),
    }
  }
  // The run got its answer, but its bytes may not be published (a unit ID can name a device): never "No answer".
  if (received?.withheld === true && !received.code && model.verdict?.tone === "ok") {
    // Beside a labelled example the strip is drawn anyway: the note stands in it, where the bytes would.
    const said = "An answer came, but we don’t publish its value"
    received = { ...received, ...(expected?.code ? { codeNote: said } : { value: said }) }
  }
  // On a passed card the reply to our control question is the answer (the ID itself, or the cursor after a reset).
  if (received?.silent === true && received.code && model.verdict?.tone !== "ok") {
    const { code: _silentCode, ...rest } = received
    received = rest
  }
  // A Supported card that rests on the mode answer keeps the gray value line built for the library's mode cards
  // ("2 = known, off right now"), so the strip's value reads in words as well as bytes.
  if (
    model.modeAnswerOnly &&
    MODE_KNOWLEDGE[featureId] !== undefined &&
    model.verdict?.tone === "ok" &&
    received?.modeValue &&
    received.codeNote === undefined
  ) {
    const note = MODE_VALUE_NOTE[received.modeValue]
    if (
      note &&
      received.modeValue !== "1" &&
      !codeNoteSaidElsewhere(note, [expected?.words, received.words, received.value, model.verdict?.text])
    )
      received = { ...received, codeNote: note }
  }
  const modeReply = model.verdict?.tone === "no" ? /^ESC \[ \?(\d+);(\d+) \$ y$/.exec(received?.code ?? "") : null
  if (modeReply && model.expected?.code && model.expected.code.includes("…")) {
    const [, mode, value] = modeReply
    const required = `ESC [ ?${mode};1 $ y`
    const expectedAt = required.indexOf(";1") + 1
    expected = { ...model.expected!, code: required, differs: [expectedAt, expectedAt + 1] }
    const receivedAt = received!.code!.indexOf(";") + 1
    received = {
      ...received!,
      differs: [receivedAt, receivedAt + value!.length],
      ...(MODE_VALUE_NOTE[value!] &&
      value !== "1" &&
      !codeNoteSaidElsewhere(MODE_VALUE_NOTE[value!]!, [
        expected?.words,
        received?.words,
        received?.value,
        model.verdict?.text,
      ])
        ? { codeNote: MODE_VALUE_NOTE[value!] }
        : {}),
    }
  }
  // Rule 19 for the cursor replies: the stored position is the low-level value, so the gray line says it in words —
  // unless the sentence already names that row and column, which the 1048 card's own does (E1, @cpo/term
  // repairs-1225-3), and then the gray line would only say it twice.
  const cursorReply = /^ESC \[ (\d+);(\d+) R$/.exec(received?.code ?? "")
  if (cursorReply && received?.codeNote === undefined) {
    const [, row, column] = cursorReply
    if (!(received?.words.includes(`row ${row}`) && received?.words.includes(`column ${column}`))) {
      received = { ...received!, codeNote: `Cursor in row ${row}, column ${column}` }
    }
  }
  if (expected === model.expected && received === model.received) return model
  return { ...model, ...(expected ? { expected } : {}), ...(received ? { received } : {}) }
}

function applyTopLine(model: CardModel, featureId: string, hasPicture: boolean): CardModel {
  const { received, verdict } = model
  if (!verdict) return model
  const useReceived =
    Boolean(received?.words) &&
    received?.ownSentence === true &&
    (verdict.tone === "ok" || !TEST_SENTENCES[featureId]) &&
    (verdict.tone === "no"
      ? (hasPicture || Boolean(received?.code || received?.codeMuted)) && !/^[“"]/.test(received?.words ?? "")
      : true)
  const top = (useReceived ? received!.words : verdict.text).replace(/\.+$/, "")
  return { ...model, topLine: top }
}

/** A parts-graded card's step words: what that half did, with the protocol's real name (rule 8). */
function derivedPartStepWords(feature: string, name: string): string {
  if (feature === "extensions.osc52-write") return "Put test text on the clipboard (OSC 52)"
  if (feature === "extensions.osc52-read") return "Read the clipboard (OSC 52)"
  return name
}

interface BuildCardInput {
  /** The library gives every command it doesn't handle to the app that uses it (app-supplies.ts). */
  readonly handsUnhandledToApp?: boolean
  /** An app can add a handler of its own for a command the library doesn't handle (app-supplies.ts). */
  readonly takesHandlersFromApp?: boolean
  readonly status: AppCellStatus | undefined
  readonly featureId: string
  readonly featureName: string
  readonly shortSubjectName?: string
  readonly subjectKind?: string
  readonly subjectPage?: string
  readonly subjectVersion?: string
  readonly subjectOs?: string | null
  readonly nonDefaultSetting?: Parameters<typeof nonDefaultSettingQualifier>[0]
  readonly assertionType?: string
  readonly declaredSequence?: string
  readonly expectedSentence?: string
  readonly derived?: boolean
  readonly derivedParts?: {
    readonly parts: ReadonlyArray<{ readonly feature: string; readonly name: string; readonly status?: string }>
    readonly words: string
  }
  readonly reason?: string
  /**
   * A withdrawn cell's own sentence (the public context carries it): an open card prints it instead of the plain
   * "We don't have a result for this yet.", so a reader learns why the grade went.
   */
  readonly reopenedReason?: string
  /** Why a blank cell has no result, in the one sentence its class carries (#45920, @chief/chat 16:23). */
  readonly noResultReason?: string
  readonly untestableCause?: string
  readonly traceEvidence?: readonly string[]
  readonly logLine?: string
  /** Rule 16: this card's terminal has under half its tests decided, so an open card says "Not measured here yet". */
  readonly measuredSoon?: boolean
  readonly clipboardRead?: string
  readonly exchange?: ExchangeInput
  /** The terminal ID reply the run stored for itself (`identity.currentRuleCheck.da1`), when it kept one. */
  readonly identityDa1?: string
  readonly parserState?: unknown
  readonly captures?: TraceCaptures
  readonly hasExpectedPicture?: boolean
  /** True when the card shows a picture beside its words; an Unsupported card then gives Received's sentence as its reason. */
  readonly hasPicture?: boolean
  /** Per-context statuses when `status === "differs-by-context"`. */
  readonly joinedFrom?: ReadonlyArray<{ readonly context: string; readonly status: string }>
}

/**
 * E10 (@cpo/term, repairs-1225-3): the read card's Expected says "the text that was written", but the run sends no
 * write at all — the text stands on a clipboard the test owns, put there before the terminal was asked. The card
 * names that first step in words, because the run stored no bytes for it, so the sentence above it has a referent and
 * the card never shows bytes the terminal did not send.
 */
function clipboardReadNamesItsFixture(
  model: CardModel,
  featureId: string,
  subjectKind: string | undefined,
  exchange:
    | {
        readonly events?: readonly { readonly kind: string }[]
        readonly assertions?: readonly { readonly expected?: string }[]
        readonly evidence?: readonly string[]
      }
    | undefined,
  traceEvidence?: readonly string[],
): CardModel {
  if (featureId !== "extensions.osc52-read" || subjectKind === "lib" || !model.measured) return model
  if ((exchange?.events ?? []).some((event) => event.kind === "write")) return model
  if (model.steps.length === 0) return model
  // The Windows real-clipboard probe writes and restores the OS clipboard rather than a test-owned fixture clipboard;
  // tell it apart from the run's own record (its assertion and evidence), not from a program name (#34529 Piece 111b).
  const realClipboard =
    (exchange?.assertions ?? []).some(
      (assertion) => assertion.expected === "OSC 52 c returns the independently written invented text",
    ) ||
    [...(traceEvidence ?? []), ...(exchange?.evidence ?? [])].some((line) =>
      /^Put a made-up text on the clipboard and asked for it twice\.$/.test(line),
    )
  const fixture: CardStepRow = realClipboard
    ? {
        num: 1,
        code: "",
        words: "Put our test text on the clipboard",
        note: "Our test put this text on the clipboard before it asked the terminal",
        setup: true,
      }
    : {
        num: 1,
        code: "",
        codeMuted: "by our fixture",
        words: "Put our test text on the clipboard",
        note: "The clipboard is the test’s own, so the text is there before the terminal is asked",
        setup: true,
      }
  return { ...model, steps: [fixture, ...model.steps.map((row, index) => ({ ...row, num: index + 2 }))] }
}

function buildCardModelInner(input: BuildCardInput, partWords: ReturnType<typeof alternateScreenWords>): CardModel {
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
    reopenedReason,
    noResultReason,
    untestableCause,
    traceEvidence,
    logLine,
    measuredSoon,
    clipboardRead,
    exchange,
    parserState,
    captures,
    joinedFrom,
    handsUnhandledToApp,
    takesHandlersFromApp,
  } = input

  const recordText = [traceEvidence?.[0], traceEvidence?.[1], reason].filter(Boolean).join(" ")
  const appLogCmd = appLogListedCommand(traceEvidence ?? exchange?.evidence)
  const unknownCommand: CardModel["unknownCommand"] =
    (subjectKind === "lib" || subjectKind === "mux") &&
    (typeof unhandledTarget(parserState)?.code === "string" ||
      /reported this sequence as unhandled/i.test(reason ?? ""))
      ? handsUnhandledToApp
        ? "library-to-app"
        : takesHandlersFromApp
          ? "library-with-handlers"
          : "library"
      : /multiplexer[^.]{0,100}(?:did not|does not|didn[’']t|doesn[’']t)[^.]{0,60}(?:forward|pass)/i.test(recordText)
        ? "multiplexer"
        : (logLine && /unknown|unhandled|not (?:recognized|supported|handled|implemented)/i.test(logLine)) ||
            appLogCmd !== undefined
          ? "terminal-unknown"
          : logLine && /ignor/i.test(logLine)
            ? "terminal-ignored"
            : undefined

  // Non-measured: No result yet. Rule 16: on a terminal with under half its tests decided, the open cards
  // say "Not measured here yet" instead of a reason that would read as this feature alone. A withdrawn cell
  // keeps its own sentence: the grade went, but the reason it went is exactly what the reader needs.
  if (status === undefined || status === "probe-todo" || status === "probe-invalid" || status === "probe-conflict") {
    return {
      measured: false,
      steps: [],
      readouts: [],
      closing:
        reopenedReason !== undefined
          ? `${reopenedReason}.`
          : noResultReason !== undefined
            ? noResultReason
            : measuredSoon
              ? "Not measured here yet."
              : categoryOf(undefined, featureId).meaning,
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
  // A row graded from its two halves names them below; its own stored words are the grade's, not a reader's.
  if (status === "untestable" && !derivedParts?.parts.length) {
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
    const kittyTransmitSetting = kittyTransmitSettingForDisplay({
      page: input.subjectPage,
      subjectKind,
      featureId,
      status,
      version: input.subjectVersion,
      os: input.subjectOs,
      nonDefaultSetting: input.nonDefaultSetting,
    })
    const specific =
      cleanReview && causeSlug !== "warp-prompt-mark-shell-only"
        ? capitalizeFirst(/[.!?]$/.test(cleanReview) ? cleanReview : `${cleanReview}.`)
        : unansweredColorQuery
          ? `${subjectKind === "lib" ? "This library" : "This terminal"} did not answer the OSC ${unansweredColorQuery} color query, so there was no starting color to change and reset.`
          : causeSlug
            ? untestableCauseExplanation(
                featureId,
                subjectKind,
                causeSlug,
                exchange,
                kittyTransmitSetting,
                input.shortSubjectName ?? input.subjectName,
              )
            : ""
    return {
      measured: false,
      steps: [],
      readouts: [],
      closing: subjectKind === "mux" ? specific.replace(/\b(The|This|the) terminal /, "$1 multiplexer ") : specific,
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
    // The steps above name the halves, so the sentence under them drops "(OSC 52 write)" and ", see OSC 52 read".
    const names = derivedParts.parts.map((part) => part.name)
    const composite = capitalizeFirst(
      [names.join(" and "), ...names].reduce(
        (words, name) => words.replaceAll(` (${name})`, "").replaceAll(`, see ${name}`, ""),
        derivedParts.words,
      ),
    )
    return {
      measured: false,
      // Rule 11: the headline always agrees with its parts, and each part is one step. The half's own card
      // carried the check, so a Supported half shows ✓ and a refused half ✕; a half not decided shows a gray number.
      steps: derivedParts.parts.map((part, index) => ({
        num: index + 1,
        code: "",
        words: derivedPartStepWords(part.feature, part.name),
        ...(part.status === "supported"
          ? { result: "pass" as const }
          : part.status === "unsupported"
            ? { result: "fail" as const }
            : {}),
      })),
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
        ? explainSentCommand(fedCommands[0].raw, false).words
        : "Feed sequence to library parser"
    const fedWrites = exchange?.writes?.length ? exchange.writes : undefined
    // A probe that feeds nothing and asks the library's own encoder names the key it asked for (#38788).
    const encodedKey = /\blibrary key-event encoder (\S+) report\b/.exec(
      exchange?.assertions?.find((a) => a.expected)?.expected ?? "",
    )?.[1]
    const fedSteps = fedWrites
      ? libraryFedSteps(
          fedWrites,
          featureId,
          declaredSequence,
          trimCode,
          status === "unsupported" ? (exchange?.assertions ?? []).map((a) => a.observed ?? "").join("\n") : undefined,
        )
      : undefined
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
                words: testSubjectName(featureName),
                note: "This run didn’t record the exact bytes",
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
    const libReplyBytes = deciding ? undefined : /^The library sent back (.+)$/.exec(libSummary)?.[1]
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
    const libDecrpm =
      typeof parserState === "string"
        ? splitRawCommands(parserState, true)
            .map((part) => storedModeValue(part.raw))
            .find((value) => value !== undefined)
        : undefined
    const libReport =
      parserState !== null && typeof parserState === "object" && !Array.isArray(parserState) && "report" in parserState
        ? (parserState as { report?: unknown }).report
        : undefined
    const libModeValue =
      [libState?.setReply, libState?.setMode].map(storedMode).find((value) => value !== undefined) ?? libDecrpm
    // The DECRQM answer itself, when the library stored the bytes it got back: the mode number and the value are what
    // the strip shows (rule 19), and its question step is the one the run judged (rule 2).
    const libModeBytes =
      typeof parserState === "string"
        ? parserState
        : [libState?.setReply, libState?.resetReply, libState?.setMode].find(
            (value): value is string => typeof value === "string",
          )
    const libModeReply = libModeBytes
      ? splitRawCommands(libModeBytes.trim(), true)
          .map((part) => /^\x1b\[\?(\d+);(\d+)\$y$/.exec(part.raw))
          .find((m): m is RegExpExecArray => Boolean(m))
      : undefined
    const droppedSample = deciding?.received === DROPPED_EMOJI
    // E12 (@cpo/term, repairs-1225-3): vterm-js answered OSC 1337 Capabilities with the list it stored, and that list
    // is empty (`]1337;Capabilities=`), so the card says so rather than "answers with something else".
    const emptyList =
      featureId === "extensions.osc1337-capabilities" &&
      (exchange?.assertions ?? []).some((assertion) => {
        const match = /^(?:\x1b)?\]?1337;Capabilities=(.*?)(?:\x1b\\|\x07)?$/.exec((assertion.observed ?? "").trim())
        return match !== null && match[1]!.replace(/[;\s]/g, "") === ""
      })
    const received: CardReceivedRow = {
      ...(libReplyBytes ? { code: libReplyBytes } : {}),
      words: emptyList
        ? "The library answers with an empty list"
        : (deciding?.received ?? capitalizeFirst(libSummary.replace(/^Library state:\s*/i, ""))),
      ...(deciding ? { ownSentence: true } : {}),
      ...(controlOnly ? { silent: true } : {}),
      ...(libReport === null ? { nothingArrived: true } : {}),
      ...(libModeValue ? { modeValue: libModeValue } : {}),
      ...(libCursor ? { cursor: libCursor } : {}),
      ...(exchange?.unchanged === true || libUnchanged ? { unchanged: true } : {}),
      ...(exchange?.withheldReply === true ? { withheld: true } : {}),
      ...(droppedSample ? { droppedSample: true } : {}),
      ...(emptyList ? { emptyList: true } : {}),
    }
    // Rule 19 for an emoji's width: the number the library stored, against the two columns the test asks for.
    const libWidth = /^text\.wide\.emoji-/.test(featureId) ? libState?.width : undefined
    if (status === "unsupported" && typeof libWidth === "number" && libWidth >= 1 && libWidth !== 2) {
      expected.code = "width = 2"
      expected.differs = [8, 9]
      received.storedWidth = libWidth
      received.code = `width = ${libWidth}`
      received.differs = [8, received.code.length]
      received.codeNote = "The width the library stored"
    }
    // Rule 19: the mode question's low level is its DECRQM reply — what the test required against
    // what came back, with only the value half marked, and "0 = unknown mode" under it (rule 20: stored bytes only).
    if (libModeReply && status === "unsupported" && libModeReply[2] !== "1") {
      const [, mode, value] = libModeReply
      const required = `ESC [ ?${mode};1 $ y`
      const got = `ESC [ ?${mode};${value} $ y`
      expected.code = required
      expected.differs = [required.indexOf(";1") + 1, required.indexOf(";1") + 2]
      received.code = got
      received.differs = [got.indexOf(";") + 1, got.indexOf(";") + 1 + value!.length]
      const note = MODE_VALUE_NOTE[value!]
      if (note) received.codeNote = note
    }
    // A run that stored the DECRQM reply but not the bytes it fed still proves the question it asked: the reply names
    // the mode, so the card's one step is that question, and the mark belongs on it (rule 2), never on "not recorded".
    if (
      !fed &&
      libModeReply &&
      libSteps.length === 1 &&
      (libSteps[0] as { codeMuted?: string }).codeMuted === "not recorded"
    ) {
      const asked = `\x1b[?${libModeReply[1]}$p`
      const question = trimCode(formatControlBytes(asked))
      libSteps.splice(0, libSteps.length, {
        num: 1,
        code: question.code,
        ...(question.fullCode ? { fullCode: question.fullCode } : {}),
        words: explainSentCommand(asked, false).words,
      })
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
    // Rule 2: a Supported or Unsupported library card marks the step it judged, as app cards do;
    // the last step under test is the sample or command the library was asked about.
    const libStepMarked = libSteps.some((step) => step.result !== undefined)
    const libQuestionIdx = libModeReply ? libSteps.findIndex((step) => /\$ p$/.test(step.code)) : -1
    // E11: the dropped sample is named in the Actual strip, so no step carries the mark for it.
    const markedLibSteps =
      libStepMarked || deciding?.received === DROPPED_EMOJI
        ? libSteps
        : libSteps.map((step, index) => {
            const last = libSteps.findLastIndex(
              (row) =>
                !(row.code === "ESC [ c" && !isDa1Feature(featureId)) &&
                !/^ESC \[ \?[\d;]+ l$|^ESC _Ga=d,/.test(row.fullCode ?? row.code),
            )
            const at =
              libQuestionIdx >= 0
                ? libQuestionIdx
                : libSteps.reduce(
                    (found, row, i) => (row.underTest ? i : found),
                    last >= 0 ? last : libSteps.length - 1,
                  )
            return index === at
              ? { ...step, result: status === "supported" ? ("pass" as const) : ("fail" as const) }
              : step
          })
    // E9 (@cpo/term, repairs-1225-3): the ID question the library did answer is proof it was listening, so that
    // step says it answered and carries a ✓. Left unmarked it read as a second failure on a card whose one fault is
    // the question above it (the Kitty keyboard flags). A run that stored no ID reply keeps its step untouched.
    const libDa1Reply = [
      ...(typeof parserState === "string" ? splitRawCommands(parserState, true).map((part) => part.raw) : []),
      ...(exchange?.assertions ?? []).map((assertion) => (assertion.observed ?? "").trim()),
    ].find((raw) => isDa1Reply(raw))
    const withListening = markedLibSteps.map((step) =>
      libDa1Reply !== undefined && step.code === "ESC [ c" && step.result === undefined && !isDa1Feature(featureId)
        ? {
            ...step,
            result: "pass" as const,
            note: `It answered ${trimCode(formatControlBytes(libDa1Reply)).code}, so it was listening`,
          }
        : step,
    )
    return {
      measured: true,
      unknownCommand,
      steps: markWhereSeen(withListening, featureId),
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
    const outerToken =
      featureId === "extensions.osc7577-token" &&
      subjectKind === "mux" &&
      /passed the outer\b[^.]*\bon\b/i.test(reason ?? "")
    const received: CardReceivedRow = {
      words: receivedWords,
      ...(outerToken ? { outerToken: true } : {}),
      ...(exchange?.withheldReply === true ? { withheld: true } : {}),
    }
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
      steps: [
        {
          num: 1,
          code: "",
          words: `Read ${variable} at launch`,
          result: status === "supported" ? ("pass" as const) : ("fail" as const),
        },
      ],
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
  const isAppLog = Boolean(logLine) || appLogCmd !== undefined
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
  // The folder test on macOS and the multiplexer outer-title log tests send the made-up command before the command under test (#34529).
  const madeUpComesFirst =
    /^\x1b\]7654;file:/.test(activeSteps[0]?.sequence ?? "") ||
    activeSteps.some((s) => /^\x1b\]7654;tdv-made-/.test(s.sequence))
  if (isTitleOrCwdCalibrationProbe && activeSteps.length > 1 && !madeUpComesFirst) {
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
      // Between frames the test asks for the cursor only to know that the screen is drawn: no step of the card, and
      // never an answer beside another question (#45888, Dec 28). Every other question keeps its place.
      const asks = (s: (typeof activeSteps)[number]) => s.kind === "query" && s.sequence !== "\x1b[6n"
      activeSteps = [
        ...activeSteps.slice(0, w0Idx).filter(asks),
        ...targetWindow.filter((s) => s.kind === "write" || asks(s)),
        ...activeSteps.slice(w1Idx).filter(asks),
      ]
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
  // Rule 5: the device check answering is the proof the terminal was listening, even when the probe
  // kept that answer as unmatched bytes and published no match for it.
  // A run that kept the ID reply in its own identity (`identity.currentRuleCheck.da1`) answered the fence too
  // (the clipboard card's "It answered, so it was listening"); the stored reply is published on the step.
  const storedIdentityDa1 = input.identityDa1 && isDa1Reply(input.identityDa1) ? input.identityDa1 : undefined
  const fenceAnswered = Boolean(da1FenceReply) || hasEndMarkerProof || Boolean(storedIdentityDa1)

  type StepRow = CardStepRow & {
    isQuery: boolean
    isSeed: boolean
    isContext: boolean
    raw: string
    /** The command this card's feature declares (features.json `sequence`): never cut, never grey (#38777). */
    underTest: boolean
    /** A teardown write sent after the command under test (a reset or mode restore). */
    teardown?: boolean
    /** Which command of the run this row is, counted without the listening check. */
    sentAt?: number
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
  let modeAnswerOnly = false

  // Every command in send order, so a cursor move can be kept when the very next command is the one under test: the
  // effect of EL, ECH, DCH and friends depends on where the cursor stands (#38777).
  const flatCommands = activeSteps.flatMap((step) =>
    splitRawCommands(step.sequence).filter((c) => da1Feature || !isDa1Fence(c.raw)),
  )
  // Rule 5: the check that the terminal was listening is its own step. The ID-fence command asks it;
  // count the commands really sent before that ask so the row sits where it ran.
  const listeningAhead = da1Feature
    ? -1
    : (() => {
        const all = activeSteps.flatMap((step) => splitRawCommands(step.sequence))
        const at = all.findIndex((c) => isDa1Fence(c.raw))
        return at < 0 ? -1 : all.slice(0, at).filter((c) => !isDa1Fence(c.raw)).length
      })()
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
            ? `Print ${lines.length} lines, “${first}” to “${last}”`
            : lines.length > 1
              ? `Print the line “${first}” ×${lines.length}`
              : `Print the line “${first}”`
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

  // A reset is left out as tidying, except where it ends a style the card turned on and text follows: without it the
  // steps say that the next text has that style too (page review of Dec 28, #45888).
  let styleOn = false
  const endsAStyleBeforeText = (raw: string): boolean => {
    if (!styleOn || featureId.startsWith("sgr.") || !/^\x1b\[0?m$/.test(raw)) return false
    for (let j = flatIdx + 1; j < flatCommands.length; j++) {
      const next = flatCommands[j]
      if (!next || /^\x1b\[0?m$/.test(next.raw)) return false
      if (next.isText && next.raw.trim()) return true
    }
    return false
  }

  for (const step of activeSteps) {
    if (writtenLineSteps.has(step)) {
      flatIdx += splitRawCommands(step.sequence).length
      for (const row of writtenLineRowsAt.get(step) ?? []) {
        const numbered = { ...row, num: orderedSteps.length + 1, sentAt: flatIdx }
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
      if (isOwnTitle(cmd.raw)) continue
      const underTest = (!cmd.isText && isUnderTest(cmd.raw)) || (!isQuery && isTextUnderTest(cmd))
      // A cursor placement right before the command under test is where that command acts: keep it as setup.
      const placesUnderTest =
        !isQuery && !underTest && /^\x1b\[\d*(?:;\d*)?H$/.test(cmd.raw) && positionsCommandUnderTest()
      if (!isQuery && !underTest && !placesUnderTest) {
        if (!keepResets && isResetOrClearCommand(cmd.raw)) {
          const shown = endsAStyleBeforeText(cmd.raw)
          if (/^\x1b\[0?m$/.test(cmd.raw)) styleOn = false
          if (!shown) continue
        }
        const nothingSentYet = orderedSteps.every((r) => r.isQuery)
        if (nothingSentYet && (cmd.raw === "\x0f" || cmd.raw === "\x1b(B" || cmd.raw === "\x1b)B")) continue
        if (!keepResets && cmd.raw === "\x1b[2K") continue
        const cupMatch = /^\x1b\[(\d+);(\d+)H$/.exec(cmd.raw)
        if (cupMatch) {
          if (!keepCursorMoves && !CURSOR_PLACE_MATTERS.has(featureId)) continue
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
                words: `Print “${textStr}” at ${cupMatch[1]};${cupMatch[2]}`,
                isQuery: false,
                isSeed: true,
                isContext: false,
                raw: cmd.raw,
                underTest: false,
                sentAt: flatIdx,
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
        if (cmd.isText && hasCaptures && featureId.startsWith("sgr.")) {
          // The sample text gets no step of its own on a style card, so the style set right before it says that it prints.
          const last = orderedSteps.length - 1
          const styled = orderedSteps[last]
          if (
            styled &&
            /^\x1b\[[\d;:]+m$/.test(styled.raw) &&
            styled.raw !== "\x1b[0m" &&
            !styled.words.endsWith(PRINTS)
          ) {
            const row = { ...styled, words: styled.words + PRINTS }
            orderedSteps[last] = row
            const written = writeSteps.lastIndexOf(styled)
            if (written >= 0) writeSteps[written] = row
          }
          continue
        }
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
      else if (/^\x1b\[(?!0?m)[\d;:]+m$/.test(raw)) styleOn = true
      const decrqmMatch = DEC_MODE_QUERY.exec(raw)
      if (decrqmMatch) {
        sawDecrqm = true
        decrqmMode = decrqmMatch[2]
      }

      const newLines = (raw.match(/\n/g) ?? []).length
      const crlfRun = /^(?:\r\n)+$/.test(raw) && newLines > 1
      const namedSample =
        underTest && cmd.isText && !crlfRun ? textSampleWords(raw.trim(), lastMoveColumn(orderedSteps)) : undefined
      const rawCode = namedSample
        ? ""
        : crlfRun
          ? `CR LF ×${newLines}`
          : cmd.isText
            ? raw.trim()
            : formatControlBytes(raw)
      if (!rawCode && !namedSample) continue
      let words = crlfRun
        ? `Move down ${newLines} lines`
        : namedSample
          ? `${namedSample}${testsLigatures ? ", in the terminal's configured font" : ""}`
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
      if (!isQuery && prev && !prev.isQuery && prev.code === trimmed.code && withoutPrint(prev.words) === words)
        continue
      if (
        !isQuery &&
        !underTest &&
        (featureId.startsWith("sgr.") || isAppLog || isTitleOrCwdCalibrationProbe) &&
        orderedSteps.some((r) => !r.isQuery && withoutPrint(r.words) === words)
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
        sentAt: flatIdx,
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
  // A style set repeats on a card that first sets it to ask the terminal for the style (the DECRQSS read sits in the
  // frame, not in the steps): the set that drew is the last one, so the earlier set is calibration, not a second drawing
  // (Kitty Bold read "Turn on bold and print text" twice).
  const rawStepsPool = visiblePool.length > 6 ? foldRepeatedRuns(visiblePool) : visiblePool
  const lastDrawnAt = new Map<string, number>()
  rawStepsPool.forEach((row, index) => {
    if (row.underTest && row.words.endsWith(PRINTS)) lastDrawnAt.set(row.raw, index)
  })
  const shownPool = rawStepsPool.map((row, index) => {
    const drawn = lastDrawnAt.get(row.raw)
    return !row.underTest || drawn === undefined || drawn === index ? row : { ...row, underTest: false }
  })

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
  const underTestAt = keptOrdered.findIndex((r) => r.underTest)
  // The step the run judged: the command under test, or, on a reply card with no flagged command, the read that
  // decided (its answer is what failed). Never guessed beyond those two.
  const judgedIdx = underTestAt >= 0 ? underTestAt : keptOrdered.reduce((last, r, i) => (r.isQuery ? i : last), -1)
  // When a later read decides the result (a mode read, a saved position read back, the key press that shows the
  // keypad code), the mark goes on that row, not on the command under test, and the frame follows it.
  // A deciding read that the plumbing pass dropped leaves the mark where it was.
  const decisiveKeptIdx = decisiveRow ? keptOrdered.indexOf(decisiveRow) : -1
  const resultIdx = decisiveKeptIdx >= 0 ? decisiveKeptIdx : judgedIdx
  // Rule 2: a Supported or Unsupported card that lists steps always shows its ✓ or ✕ on one. When no
  // read or command was flagged (a card decided by a write, a paste or a picture), the last step that did the work
  // carries it, never a reset or restore.
  const fallbackResultIdx =
    resultIdx >= 0
      ? -1
      : (() => {
          for (let i = keptOrdered.length - 1; i >= 0; i--) {
            const row = keptOrdered[i]!
            if (row.isQuery || row.underTest) return i
          }
          const did = (row: StepRow) => !isResetOrClearCommand(row.raw) && !isCursorPlacement(row)
          const command = keptOrdered.findLastIndex((row) => did(row) && !row.isSeed && row.raw.startsWith("\x1b"))
          if (command >= 0 && !screenShowsText(featureId)) return command
          for (let i = keptOrdered.length - 1; i >= 0; i--) {
            if (!isResetOrClearCommand(keptOrdered[i]!.raw)) return i
          }
          return -1
        })()
  const markIdx = resultIdx >= 0 ? resultIdx : fallbackResultIdx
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
      ...(i === markIdx ? { result: status === "supported" ? ("pass" as const) : ("fail" as const) } : {}),
      words: r.words,
    }
  })

  // Rule 5: the listening check is its own step, never a gray number without words, and its reply (the
  // terminal ID) stays off the Actual strip. "It answered" is exactly what a reply to the fence proves.
  // A picture decides without any answer: there the check goes, unless a question on the card needs it.
  const pictureDecides = assertionType === "screenshot" || assertionType === "visual"
  if (listeningAhead >= 0 && !(pictureDecides && !keptOrdered.some((r) => r.isQuery))) {
    // Rows were left out above, so the row goes behind the last one that was sent before the check.
    const at = keptOrdered.findLastIndex((r) => r.sentAt !== undefined && r.sentAt < listeningAhead) + 1
    // With the reply in the run's own events the step only says it answered; when the reply survives only in the
    // run's identity, the step publishes those stored bytes.
    const answeredCode =
      !da1FenceReply && storedIdentityDa1 ? trimCode(formatControlBytes(storedIdentityDa1)).code : undefined
    shownSteps.splice(at, 0, {
      num: at + 1,
      code: trimCode(formatControlBytes("\x1b[c")).code,
      words: "Check that the terminal is listening",
      ...(fenceAnswered
        ? {
            note: answeredCode
              ? `It answered ${answeredCode}, so it was listening`
              : "It answered, so it was listening",
            result: "pass" as const,
          }
        : { setup: true }),
    })
    shownSteps.forEach((r, i) => {
      shownSteps[i] = { ...r, num: i + 1 }
    })
  }

  // Add the non-byte action step with an empty bytes column
  if (assertionType === "clipboard" && shownSteps.length > 0) {
    shownSteps.push({
      num: shownSteps.length + 1,
      code: "",
      setup: true,
      words: "Read the clipboard",
    })
  } else if (featureId === "extensions.osc7-cwd" && shownSteps.length === 0) {
    const sent = exchange?.events?.find((event) => event.sequence?.startsWith("\x1b]7;file:"))?.sequence
    shownSteps.push({
      num: 1,
      ...(sent ? trimCode(formatControlBytes(sent)) : { code: "", codeMuted: "not recorded" as const }),
      words: isAppLog ? "Send working folder (OSC 7)" : "Send working folder (OSC 7) and read app state",
    })
  } else if (shownSteps.length === 0 && declaredSequence) {
    shownSteps.push({
      num: 1,
      code: "",
      codeMuted: "not recorded",
      words: featureName,
      note: "This run didn’t record the exact bytes",
    })
  }

  // Rule 2: whatever produced the steps, a Supported or Unsupported card marks exactly one.
  if (status !== "untestable" && shownSteps.length > 0 && !shownSteps.some((row) => row.result !== undefined)) {
    const at = shownSteps.reduce((last, row, index) => (row.setup ? last : index), shownSteps.length - 1)
    shownSteps[at] = { ...shownSteps[at]!, result: status === "supported" ? ("pass" as const) : ("fail" as const) }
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
              declaredSequence,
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
  } else if (isAppLog && appLogCmd) {
    received = { words: `Listed ${appLogCmd} as unhandled`, isLog: true }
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
    modeAnswerOnly =
      featureId !== "device.decrpm" &&
      shownReplies.length > 0 &&
      shownReplies.every((r) => storedModeValue(r.raw) !== undefined)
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
      // Rule 5: the terminal ID reply is the listening step's proof, never the Actual strip. What
      // the test asked went unanswered, so the strip stays empty and the listening step carries "It answered".
      received = {
        codeMuted: "nothing",
        words: "No reply",
        silent: true,
        ...(replyMode ? { modeValue: replyMode } : {}),
      }
      readouts.push({
        label: "Reply",
        text: "no reply",
        code: "",
        codeMuted: "nothing",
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
      status !== "supported" &&
        cleanEv &&
        /never changed|did not change|didn’t change|didn't change|changed nothing/i.test(cleanEv),
    )
    if (partWords) {
      words = status === "supported" ? partWords.expected : partWords.no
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
    const label = featureId === "extensions.osc2-title" ? titleOf(input.subjectKind) : "Working folder"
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
              ? `${titleOf(input.subjectKind)} updated to test text`
              : `${titleOf(input.subjectKind)} stayed unchanged`,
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

  if (replyModeValue !== undefined && received.modeValue === undefined && wordingKind(featureId) === "mode")
    received = { ...received, modeValue: replyModeValue }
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
    ...(modeAnswerOnly ? { modeAnswerOnly: true } : {}),
    unknownCommand,
    ...(isReplyFamily ? { replyFamily: true } : {}),
    steps: markWhereSeen(shownSteps, featureId, partWords?.command, exchange?.events),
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

/** Replies that passed the same test, each from the terminal named with it, for tests that accept more than one value. */
const PASSING_REPLIES: Readonly<Record<string, readonly [code: string, from: string]>> = {
  "device.dsr-996-color-scheme": ["ESC [ ?997;1 n", "Kitty"],
  "device.primary-da": ["ESC [ ?62;52; c", "Kitty"],
  "device.secondary-da": ["ESC [ >1;4000;49 c", "Kitty"],
  "device.tertiary-da": ["ESC P!|00000000 ESC \\", "WezTerm"],
  "device.xtgettcap": ["ESC P1+r544e=787465726d2d6b69747479 ESC \\", "Kitty"],
  "device.xtgetxres": ["ESC P1+R7465726d4e616d65=767465726d ESC \\", "vterm"],
  "device.xtreportcolors": ["ESC [ ?0;0 # Q", "Kitty"],
  "device.xtversion": ["ESC P>|kitty(0.49.2) ESC \\", "Kitty"],
  "device.xtwinops-14": ["ESC [ 4;600;793 t", "Kitty"],
  "device.xtwinops-16": ["ESC [ 6;25;13 t", "Kitty"],
  "device.xtwinops-18": ["ESC [ 8;24;61 t", "Kitty"],
  "cursor.reverse-wrap": ["ESC [ 1;61 R", "Kitty"],
  "device.decrqss": ["ESC P 1 $ r m ESC \\", "Kitty"],
  "extensions.osc104-reset-palette": ["ESC ]4;0;rgb:0000/0000/0000 ESC \\", "Kitty"],
  "extensions.osc110-reset-fg": ["ESC ]10;rgb:dddd/dddd/dddd ESC \\", "Kitty"],
  "extensions.osc112-reset-cursor": ["ESC ]12;rgb:cccc/cccc/cccc ESC \\", "Kitty"],
  "extensions.osc113-reset-pointer-fg": ["ESC ]13;rgb:0000/0000/0000 BEL", "xterm"],
  "extensions.osc114-reset-pointer-bg": ["ESC ]14;rgb:ffff/ffff/ffff BEL", "xterm"],
  "extensions.osc1337-capabilities": ["ESC ]1337;Capabilities=T3LrMSc7UUw9Ts3BFGsSyHNoSxFP ESC \\", "iTerm2"],
  "extensions.osc1337-cellsize": ["ESC ]1337;ReportCellSize=20.0;10.0 ESC \\", "WezTerm"],
  "extensions.osc22-pointer": ["ESC ]22;pointer ESC \\", "Kitty"],
  "extensions.osc10-fg-color": ["ESC ]10;rgb:dddd/dddd/dddd ESC \\", "Kitty"],
  "extensions.osc11-bg-color": ["ESC ]11;rgb:0000/0000/0000 ESC \\", "Kitty"],
  "extensions.osc30001-color-stack-push": ["ESC ]10;rgb:dddd/dddd/dddd ESC \\", "Kitty"],
  "extensions.osc30101-color-stack-pop": ["ESC ]10;rgb:dddd/dddd/dddd ESC \\", "Kitty"],
  "extensions.osc12-cursor-color": ["ESC ]12;rgb:cccc/cccc/cccc ESC \\", "Kitty"],
  "extensions.osc17-highlight-bg": ["ESC ]17;rgb:ffff/fafa/cdcd ESC \\", "Kitty"],
  "extensions.osc19-highlight-fg": ["ESC ]19;rgb:0000/0000/0000 ESC \\", "Kitty"],
  "extensions.osc21-kitty-color": ["ESC ]21;foreground=rgb:dd/dd/dd ESC \\", "Kitty"],
  "extensions.osc4-palette": ["ESC ]4;0;rgb:0000/0000/0000 ESC \\", "Kitty"],
  "extensions.osc5-special-color": ["ESC ]5;0;rgb:0000/0000/0000 ESC \\", "vterm"],
  "extensions.osc701-locale": ["ESC ]701;en_US.UTF-8 ESC \\", "vterm"],
  "extensions.osc702-version": ["ESC ]702;vterm.js;vterm;0;2 ESC \\", "vterm"],
  "extensions.osc7770-font-size": ["ESC ]7770;12 ESC \\", "vterm"],
  "extensions.osc7777-font-window-size": ["ESC ]7777;12 ESC \\", "vterm"],
  "extensions.sixel-da1": ["ESC [ ?65;4;6;18;22 c", "WezTerm"],
  "input.button-event-mouse": ["ESC [<32;35;11M", "Kitty"],
  "input.kitty-click-events": ["ESC [<0;31;11M", "Kitty"],
  "input.pixel-mouse": ["ESC [<0;397;300M", "Kitty"],
  "input.urxvt-mouse": ["ESC [ 32;31;13 M", "Kitty"],
  "input.x10-mouse": ["ESC [ M SP ? +", "Ghostty"],
  "input.xtest-click": ["ESC [<0;31;13M", "Kitty"],
  "input.xtest-wheel": ["ESC [<64;31;13M", "Kitty"],
  "modes.mouse-all": ["ESC [<35;30;11M", "Kitty"],
  "modes.mouse-sgr": ["ESC [<0;31;11M", "Kitty"],
  "modes.mouse-tracking": ["ESC [<0;31;11M", "Kitty"],
}
/** The one right reply of a test, or its start and what follows in words. */
const RIGHT_REPLIES: Readonly<Record<string, readonly [code: string, then?: string]>> = {
  "cursor.shape": ["ESC P 1 $ r 6   q ESC \\"],
  "device.decrpm": ["ESC [ ?7;1 $ y"],
  "editing.decrqcra": ["ESC P1!~", "then four hexadecimal digits, the checksum, and ESC \\"],
  "extensions.clipboard-paste": ["ESC [ 200~", "then the pasted text and ESC [ 201~"],
  "extensions.kitty-graphics": ["ESC _Gi=31;OK ESC \\"],
  "extensions.kitty-graphics.display": ["ESC _Gi=1;OK ESC \\"],
  "extensions.kitty-graphics.transmit": ["ESC _Gi=1;OK ESC \\"],
  "extensions.osc52-clipboard": ["ESC ]52;c;", "then our test text in base64"],
  "extensions.osc52-read": ["ESC ]52;c;", "then our test text in base64"],
  "extensions.osc7501-query": ["ESC ]7501;?", "then the states it knows"],
  "extensions.osc776-cell-size": ["ESC ]776;", "then the cell’s width and height"],
  "extensions.osc99-kitty-notify": ["ESC ]99;", "then what its notifications can do"],
  "extensions.sixel-geometry-report": ["ESC [ ?2;0;", "then the width and height it uses now"],
  "input.csi-u": ["ESC [ 105;5 u"],
  "input.modify-other-keys": ["ESC [ 27;5;105 ~"],
  "input.modify-other-keys-3": ["ESC [ 27;1;105 ~"],
  "modes.bracketed-paste": ["ESC [ 200~", "then the pasted text and ESC [ 201~"],
  "modes.utf8-mouse-1005": ["ESC [ M", "then button, column and row as UTF-8"],
  "unicode.wrap-boundary": ["ESC [ 2;3 R"],
}
const OPEN_REPLY = /…|<[a-z0-9]+>|row;col|\d\|\d/

/**
 * The Expected strip of a test that accepts more than one value: a passed card shows the reply that passed, any other
 * card a reply that passed elsewhere, named as an example.
 */
function showRealReply(model: CardModel, input: BuildCardInput): CardModel {
  const { expected, received } = model
  // The test asks for one setting after the other; the refusals before the answer are not what we expected (#34529).
  const named = (received?.fullCode ?? received?.code ?? "").match(/ESC P ?1 ?\$ ?r .*? ESC \\/g)?.at(-1)
  if (input.featureId === "device.decrqss" && input.status === "supported" && !expected?.code && received && named)
    return { ...model, received: { words: received.words, code: named } }
  const open = expected?.fullCode ?? expected?.code ?? ""
  const eitherKey = input.featureId === "modes.alt-scroll-1007" && input.assertionType === "input_bytes"
  if (!expected || (!OPEN_REPLY.test(open) && !eitherKey)) return model
  const { differs: _differs, fullCode: _fullCode, ...plain } = expected
  const start = open.split(OPEN_REPLY)[0]!.replace(/\s+/g, "")
  if (input.status === "supported" && received?.code?.replace(/\s+/g, "").startsWith(start.slice(0, 4))) {
    const { code, fullCode } = received
    const good =
      input.featureId === "device.decrqss" && (fullCode ?? code ?? "").match(/ESC P 1 \$ r .*? ESC \\/g)?.at(-1)
    if (good) return { ...model, expected: { ...plain, code: good }, received: { words: received.words, code: good } }
    return { ...model, expected: { ...plain, code, ...(fullCode ? { fullCode } : {}) } }
  }
  const right = /row;col\+(\d+)/.exec(open)?.[1]
  const place = right && placeAfter(model.steps, Number(right))
  if (place) return { ...model, expected: { ...plain, code: place } }
  const color = /^(ESC \]\d+;(?:\d+;)?rgb:)…/.exec(open)?.[1]
  const saved = /rgb:(\w\w)\/(\w\w)\/(\w\w) is restored/.exec(input.exchange?.assertions?.[0]?.expected ?? "")
  if (color && saved) {
    const channels = saved.slice(1).map((channel) => channel + channel)
    return { ...model, expected: { ...plain, code: `${color}${channels.join("/")} BEL` } }
  }
  const first =
    color && /color-stack/.test(input.featureId) && model.steps.find((step) => /→ color rgb:/.test(step.words))
  if (first) {
    const code = `${color}${first.words.replace(/.*→ color rgb:/, "")} BEL`
    if (!received?.code?.startsWith(code.slice(0, -4))) return { ...model, expected: { ...plain, code } }
  }
  const exact = RIGHT_REPLIES[input.featureId]
  if (exact) return { ...model, expected: { ...plain, code: exact[0], ...(exact[1] ? { codeNote: exact[1] } : {}) } }
  const example = PASSING_REPLIES[input.featureId]
  if (!example || !example[0].replace(/\s+/g, "").startsWith(start.slice(0, 4))) return model
  return { ...model, expected: { ...plain, code: example[0], codeNote: `For example, from ${example[1]}` } }
}

/** The key test's sentences name the key this run pressed; older runs pressed Ctrl+A. */
function nameOwnKey(model: CardModel, featureId: string): CardModel {
  const key = featureId === "input.xtest-key" && /^Key Ctrl\+(\w), /.exec(model.steps.at(-1)?.words ?? "")?.[1]
  if (!key) return model
  const own = (words: string) => words.replaceAll("Ctrl+E", `Ctrl+${key.toUpperCase()}`)
  const { expected, received, verdict } = model
  return {
    ...model,
    ...(expected ? { expected: { ...expected, words: own(expected.words) } } : {}),
    ...(received ? { received: { ...received, words: own(received.words) } } : {}),
    ...(verdict ? { verdict: { ...verdict, text: own(verdict.text) } } : {}),
    closing: own(model.closing),
  }
}

/** Some tests read the same value several times; the read that decides them isn’t the last one. */
function showDecidingRead(model: CardModel, featureId: string, criterion = ""): CardModel {
  const { expected, received, steps } = model
  const result = steps.findLast((step) => step.result !== undefined)?.result
  if (!expected || !received || !result) return model
  const end = received.code?.endsWith("ESC \\") ? "ESC \\" : "BEL"
  let read = -1
  let wanted = ""
  let got = ""
  if (featureId === "modes.deccolm") {
    const set = steps.findIndex((step) => step.words === "Turn on 132-column mode")
    read = set < 0 ? -1 : steps.findIndex((step, i) => i > set && step.words.startsWith("Ask for the size in rows"))
    const sizes = new Set((received.fullCode ?? received.code ?? "").match(/8;\d+;\d+(?= t)/g))
    const size =
      / → grid (\d+)×(\d+)$/.exec(steps[read]?.words ?? "") ??
      (sizes.size === 1 ? /8;(\d+);(\d+)/.exec([...sizes][0]!) : null)
    if (!size || (result === "pass") !== (size[2] === "132")) return model
    wanted = `ESC [ 8;${size[1]};132 t`
    got = `ESC [ 8;${size[1]};${size[2]} t`
  } else if (featureId === "text.wrap" && result === "pass") {
    const last = steps.findLastIndex((step) => step.result !== undefined)
    read = steps.findLastIndex((step, i) => i < last && step.words.endsWith("→ “At 2;2”"))
    wanted = got = "ESC [ 2;2 R"
  } else if (featureId === "extensions.osc30101-color-stack-pop") {
    const pops = steps.flatMap((step, i) => (step.words.startsWith("Pop color stack") ? [i] : []))
    if (pops.length < 2) return model
    read = steps.findIndex((step, i) => i > pops[0]! && i < pops[1]! && step.words.includes("→ color rgb:"))
    wanted = expected.code ?? ""
    got = `ESC ]10;${steps[read]?.words.replace(/.*→ color /, "")} ${end}`
  }
  // A reset test whose color never changed has nothing to reset: the card shows that, and claims nothing about the reset.
  const unchanged = result === "fail" && /^OSC \d+ changes the queried color$/.test(criterion)
  if (unchanged) {
    const set = steps.findIndex((step) => /^Set .*color$/.test(step.words))
    const color = /^(ESC \]\d+;(?:\d+;)?)rgb:(\w\w)\/(\w\w)\/(\w\w) /.exec(
      steps[set]?.fullCode ?? steps[set]?.code ?? "",
    )
    read = steps.findIndex((step, i) => i > set && step.words.includes("→ color rgb:"))
    if (!color || read < 0) return model
    const channels = color.slice(2).map((channel) => channel + channel)
    wanted = `${color[1]}rgb:${channels.join("/")} ${end}`
    got = `${color[1]}${steps[read]!.words.replace(/.*→ color /, "")} ${end}`
  }
  if (read < 0) return model
  const { fullCode: _expectedFull, ...expectedRow } = expected
  const { fullCode: _receivedFull, ...receivedRow } = received
  return {
    ...model,
    steps: steps.map((step, i) => {
      const { result: _result, ...plain } = step
      return i === read ? { ...plain, words: plain.words.replace(/ → .*/, ""), result } : plain
    }),
    expected: { ...expectedRow, code: wanted, ...(unchanged ? { words: "The color we set is there" } : {}) },
    received: { ...receivedRow, code: got, ...(unchanged ? { words: "The color we set isn’t there" } : {}) },
    ...(unchanged
      ? { verdict: { tone: "no" as const, text: "The color we set isn’t there, so there was nothing to reset." } }
      : {}),
  }
}

/**
 * #45920 A1 (@cpo/term aff1f402): the reverse-wrap test has two failures and one sentence cannot be true for both.
 * The probe asks twice: with mode 45 set the cursor must be at the last column of the row above, and with the mode
 * reset it must stay at the start of its own row. A terminal whose backspace goes back either way passes the first
 * read and fails the second, and there "The cursor isn’t at the end of the row above" is false: it is. So the stored
 * held read names the shape, and with it both strips; a run too old to hold the control read keeps the one sentence
 * such a run can support.
 */
export function reverseWrapNamesItsFailure(
  model: CardModel,
  featureId: string | undefined,
  observed: string | undefined,
): CardModel {
  if (featureId !== "cursor.reverse-wrap" || model.verdict?.tone !== "no") return model
  const { expected, received } = model
  if (!expected || !received || typeof observed !== "string") return model
  let held: { row?: unknown; col?: unknown } | null | undefined
  let library = false
  try {
    const parsed = JSON.parse(observed) as { measured?: unknown; held?: unknown }
    if (Array.isArray(parsed?.measured)) {
      const measured = parsed.measured as ReadonlyArray<{
        step?: unknown
        report?: { row?: unknown; col?: unknown } | null
      }>
      held = measured.find((step) => step.step === "held")?.report
    } else if (parsed?.held && typeof parsed.held === "object") {
      // F5 (@cpo/term, repairs-1225-3): a library stores the same reads as one state object, numbered from 0, so the
      // held read in row 0 is row 1 and the sentence is the one the app cards already print.
      held = parsed.held as { row?: unknown; col?: unknown }
      library = true
    } else {
      return model
    }
  } catch {
    return model
  }
  // A library counts rows from 0, an app's answer from 1. A cursor that stayed in row 2 failed the other way round.
  if (!held || held.row !== (library ? 0 : 1) || typeof held.col !== "number") return model
  if (library) {
    // A library sends no answer: its cursor was read from its own state, so the strips carry words and no bytes.
    const back = `The cursor went back to row 1, column ${held.col + 1}, although reverse wrap is off`
    const { code: _code, codeNote: _note, ...read } = received
    return {
      ...model,
      steps: markLastStep(model.steps, /^BS/),
      expected: { words: "With reverse wrap off, the cursor stays in row 2, column 1" },
      received: { ...read, words: back },
      verdict: { tone: "no", text: `${back}.` },
      closing: `${back}.`,
    }
  }
  const wanted = "With reverse wrap off, the cursor stays at the start of the row"
  const went = "The cursor went back to the row above, although reverse wrap is off"
  return {
    ...model,
    expected: { code: "ESC [ 2;1 R", words: wanted },
    received: { ...received, code: `ESC [ 1;${held.col} R`, words: went },
    verdict: { tone: "no", text: `${went}.` },
    closing: `${went}.`,
  }
}

/**
 * E2 (@cpo/term, repairs-1225-3, 25 Dec): the `modes.left-right-margin` run draws the row three times — a control
 * without margins, then the print under the margins it set — and the step the run judged is that guarded print. The
 * mark stood on the mode step that opens the round, or on the control's own print, so a red card pointed at a command
 * that worked. It stands on the text printed after "Set left and right margins", never on the control.
 */
export function marginPrintCarriesTheMark(model: CardModel, featureId: string | undefined): CardModel {
  if (featureId !== "modes.left-right-margin") return model
  const steps = model.steps
  const markedAt = steps.findIndex((step) => step.result !== undefined)
  if (markedAt < 0) return model
  const setAt = steps.findLastIndex((step) => /^ESC \[ \d+;\d+ s$/.test(step.code))
  if (setAt < 0) return model
  const printAt = steps.findIndex((step, index) => index > setAt && step.code !== "" && !step.code.startsWith("ESC"))
  if (printAt < 0 || printAt === markedAt) return model
  const result = steps[markedAt]!.result!
  return {
    ...model,
    steps: steps.map((step, index) => {
      if (index === markedAt) {
        const { result: _result, ...row } = step
        return row
      }
      if (index !== printAt) return step
      const { setup: _setup, ...row } = step
      return { ...row, underTest: true, result }
    }),
  }
}

/**
 * D1 (@cpo/term, repairs-1225-2 part D, 25 Dec): `modes.altscreen-1048` asks the cursor's place three times and the run
 * stores all three, so a red card that says the terminal doesn't answer is wrong — the terminal answered "15;20" and the
 * cursor was never put back. The stored read is {before, displaced, after}; a run where the cursor came back is not a red
 * card, so a red one is the cursor left where it was moved to. Nothing is said unless all four numbers are stored.
 */
export function cursorRestoreNamesItsFailure(
  model: CardModel,
  featureId: string | undefined,
  observed: string | undefined,
  events?: readonly { readonly kind?: string; readonly match?: readonly string[] }[],
  subjectKind?: string,
): CardModel {
  if (featureId !== "modes.altscreen-1048" || model.verdict?.tone !== "no") return model
  if (!model.expected || !model.received) return model
  /** A stored cursor read, from the library's own state object or from a CSI 6 n reply's bytes. */
  const place = (value: unknown): { row: number; col: number } | undefined => {
    if (typeof value === "string") {
      const reply = /\[(\d+);(\d+)R$/.exec(value)
      return reply ? { row: Number(reply[1]), col: Number(reply[2]) } : undefined
    }
    const at = value as { row?: unknown; col?: unknown } | undefined
    return typeof at?.row === "number" && typeof at?.col === "number" ? { row: at.row, col: at.col } : undefined
  }
  let saved: { row: number; col: number } | undefined
  let stayed: { row: number; col: number } | undefined
  /** The reply bytes that placed the cursor after the restore, when the run stored a reply rather than a state object. */
  let stayedRaw: string | undefined
  if (typeof observed === "string") {
    try {
      const parsed = JSON.parse(observed) as { before?: unknown; after?: unknown }
      saved = place(parsed?.before)
      stayed = place(parsed?.after)
      // H1 (repairs-1225-4): a library's state counts rows and columns from 0, the commands on the card from 1.
      if (subjectKind === "lib" && saved && stayed) {
        saved = { row: saved.row + 1, col: saved.col + 1 }
        stayed = { row: stayed.row + 1, col: stayed.col + 1 }
      }
    } catch {
      saved = undefined
    }
  }
  if (saved === undefined || stayed === undefined) {
    // A terminal or multiplexer run stores the three answers instead of a state object: the first asks where the
    // cursor started, the last asks after the restore.
    const replies = (events ?? [])
      .filter((event) => event.kind === "query" && event.match?.[0] !== undefined)
      .map((event) => ({ placed: place(event.match?.[0]), raw: event.match![0]! }))
      .filter((reply): reply is { placed: { row: number; col: number }; raw: string } => reply.placed !== undefined)
    if (replies.length >= 2) {
      saved = replies[0]!.placed
      stayed = replies[replies.length - 1]!.placed
      stayedRaw = replies[replies.length - 1]!.raw
    }
  }
  if (saved === undefined || stayed === undefined || (saved.row === stayed.row && saved.col === stayed.col))
    return model
  const wanted = `The cursor is back at row ${String(saved.row)}, column ${String(saved.col)}`
  const did = `The cursor stayed at row ${String(stayed.row)}, column ${String(stayed.col)}`
  // The run answered the last question with the place it stayed at, so the Actual strip shows that reply's own bytes
  // instead of "No answer" — the card was reading its own control-question fence over a stored answer.
  // The sentence names the row and column itself, so rule 19's gray line would only say it twice.
  const { silent: _silent, codeNote: _note, ...heard } = model.received
  const answered = stayedRaw === undefined ? heard : { ...heard, code: formatControlBytes(stayedRaw) }
  return {
    ...model,
    expected: { ...model.expected, words: wanted },
    received: { ...answered, words: did },
    verdict: { tone: "no", text: `${did}.` },
    closing: `${did}.`,
  }
}

/**
 * D2 (@cpo/term, repairs-1225-2 part D, 25 Dec): conhost's VS16 run answered every cursor question, so the card can say
 * what it measured instead of "the emoji is three columns wide" — a number that reads as the glyph's own width. The run
 * prints the base character alone and then the pair, each after its own move, so the two replies give both advances:
 * the character alone two columns, the pair three, which is the selector taking a column of its own. Nothing is said
 * unless the run holds both samples.
 */
export function variationSelectorNamesItsFailure(
  model: CardModel,
  featureId: string | undefined,
  events:
    | readonly { readonly kind?: string; readonly sequence?: string; readonly match?: readonly string[] }[]
    | undefined,
): CardModel {
  if (featureId !== "text.wide.emoji-vs16" || model.verdict?.tone !== "no" || !model.received) return model
  const samples = new Map<string, number>()
  let lastWrite: string | undefined
  for (const event of events ?? []) {
    if (event.kind === "write") {
      lastWrite = event.sequence
      continue
    }
    if (event.kind !== "query" || lastWrite === undefined || event.match?.[0] === undefined) continue
    const placed = /^\x1b\[\d+;(\d+)H([\s\S]*)$/.exec(lastWrite)
    const replied = /\x1b\[\d+;(\d+)R$/.exec(event.match[0])
    if (!placed || !replied || placed[2] === undefined || placed[2] === "") continue
    samples.set(placed[2], Number(replied[1]) - Number(placed[1]))
  }
  // The selector on its own is one of the samples too, so a pair is a sample over a base the run also printed alone.
  // This test's failure is the WIDE base taking a column for the selector, so the pair over the widest base is the one
  // the card says.
  const pair = [...samples.keys()]
    .filter((sample) => sample.length > 1 && sample.endsWith("\ufe0f") && samples.has(sample.slice(0, -1)))
    .sort(
      (left, right) =>
        (samples.get(right.slice(0, -1)) ?? 0) - (samples.get(left.slice(0, -1)) ?? 0) || left.length - right.length,
    )[0]
  const alone = pair?.slice(0, -1)
  const wide = alone === undefined ? undefined : samples.get(alone)
  const both = pair === undefined ? undefined : samples.get(pair)
  if (wide === undefined || both === undefined || wide < 1 || both <= wide) return model
  // H3 (repairs-1225-4): the emoji itself came out two wide; what failed is the selector after a wide character.
  const did = `The emoji selector after ${alone} takes a column of its own`
  return {
    ...model,
    ...(model.expected
      ? { expected: { ...model.expected, words: `The emoji selector adds no column after ${alone}` } }
      : {}),
    received: { ...model.received, words: did },
    verdict: { tone: "no", text: `${did}.` },
    closing: `${did}.`,
  }
}

/**
 * D6 (@cpo/term, repairs-1225-2 part D, 25 Dec): where the multiplexer never sent the query on, "the multiplexer doesn't
 * answer" is the wrong sentence — it did not pass the command on at all. The run proves which of the two it is with its
 * own control: the outer terminal's log shows the query absent while the title change sent after it arrived. Only that
 * pairing earns the sentence; anything else keeps the words it has.
 */
const MUX_NOT_FORWARDED =
  /The (?:OSC \d+ \S+ query|SGR 5[89] .+ (?:command|reset)) did not reach it, but the title change sent after it did\.|did not reach it, but the text (?:and the title sent|printed) after it did\b/

/**
 * D7 (@cpo/term, repairs-1225-2 part D, 25 Dec): a screenshot card whose trace keeps no cell contents answered with
 * "Individual cell contents were not recorded in this run's trace" — true about the trace, useless about the test, and
 * the same words for every picture test. The run's own assertion says what the picture had to show, so a failed one
 * says what it showed instead, in that row's own words. A run whose assertion is not one of these keeps its sentence.
 */
const SCREEN_PLACEHOLDER = /^Individual cell contents were not recorded in this run's trace\.?$/
const SCREEN_PICTURE_FAILURES: readonly (readonly [RegExp, string])[] = [
  // OSC 110/111/112 and their relatives: the reset is judged by the after-picture matching the before-picture.
  [/^The picture after OSC \d+ matches the one from before the colour was provably set$/, "The color stayed changed"],
  // OSC 555: a flash is judged by more than half the window changing and the baseline coming back in two seconds.
  [
    /^OSC \d+ changes more than half the window pixels and restores the baseline within two seconds$/,
    "The screen didn’t flash",
  ],
]

const SCREEN_GENERIC_FAILURE = /^Screen did not match expected output\.?$/

export function picturePlaceholderNamesItsFailure(model: CardModel, exchange: BuildCardInput["exchange"]): CardModel {
  if (model.verdict?.tone !== "no" || !model.received) return model
  if (!SCREEN_PLACEHOLDER.test(model.received.words) && !SCREEN_GENERIC_FAILURE.test(model.received.words)) return model
  const expected = exchange?.assertions?.find((assertion) => assertion.expected)?.expected ?? ""
  const row = SCREEN_PICTURE_FAILURES.find(([pattern]) => pattern.test(expected))
  if (!row) return model
  const did = row[1]
  return {
    ...model,
    received: { ...model.received, words: did },
    verdict: { tone: "no", text: `${did}.` },
    closing: `${did}.`,
  }
}

/**
 * D8 (@cpo/term, repairs-1225-2 part D, 25 Dec): the column-switch card says the width goes "from 80 to 132 columns and
 * back", but some runs stored a window that was never 80 wide — 61 columns inside a multiplexer, 88 or 133 in an editor —
 * and the width stayed there. The card names the width those runs stored and says it stayed there. A run that stored 80
 * among its own size reads (a real 80/132 switch), or stored no width at all, keeps today's words.
 */
export function columnSwitchNamesItsWidth(model: CardModel, featureId: string | undefined): CardModel {
  if (featureId !== "modes.deccolm" || model.verdict?.tone !== "no") return model
  if (!model.expected || !model.received) return model
  const widths = [
    ...new Set(
      model.steps
        .map((step) => /→ grid \d+×(\d+)$/.exec(step.words)?.[1])
        .filter((width): width is string => width !== undefined),
    ),
  ]
  if (widths.length !== 1) return model
  const [width] = widths
  if (width === undefined || width === "80" || width === "132") return model
  const wanted = `The width goes from ${width} to 132 columns`
  const did = `The width stayed at ${width} columns`
  return {
    ...model,
    expected: { ...model.expected, words: wanted },
    received: { ...model.received, words: did },
    verdict: { tone: "no", text: `${did}.` },
    closing: `${did}.`,
  }
}

/**
 * D9 (@cpo/term, repairs-1225-2 part D, 25 Dec): the OSC 66 card answered with `ESC [ 1;5 R` as its target, but its own
 * Expected sentence names one double-size space and the steps show one answered read after the first print — two spaces,
 * four columns, is arithmetic a reader cannot do from the card. The strip names the read that answered instead (one
 * double-size space after 1;1 is 1;3), and the failing mark stands on that read rather than on the ask whose reply the
 * card already keeps for the strip. A card with no answered read after the print keeps the words it has.
 */
export function osc66NamesItsAnsweredRead(
  model: CardModel,
  featureId: string | undefined,
  criterion: string | undefined,
): CardModel {
  if (featureId !== "extensions.osc66-text-sizing" || model.verdict?.tone !== "no") return model
  if (!model.expected || !model.received) return model
  const advance = /row;col\+(\d+)/.exec(relativeCursorExpectation(criterion ?? "")?.code ?? "")?.[1]
  if (advance === undefined) return model
  const steps = model.steps
  const from = steps.findLastIndex((step) => /^Move to \d+;\d+$/.test(step.words))
  const at = /(\d+);(\d+)/.exec(steps[from]?.words ?? "")
  if (!at) return model
  const printed = steps.findIndex((step) => step.words.startsWith("Print "))
  const judged = steps.findLastIndex((step) => step.result !== undefined)
  const read = steps.findIndex(
    (step, i) => i > from && i > printed && i !== judged && /^Ask .* → “At \d+;\d+”$/.test(step.words),
  )
  if (printed < 0 || read < 0) return model
  const code = `ESC [ ${at[1]};${Number(at[2]) + Number(advance)} R`
  return {
    ...model,
    expected: { ...model.expected, code },
    steps: steps.map((step, i) => {
      if (i === read) return { ...step, result: "fail" as const }
      if (i !== judged || step.result === undefined) return step
      const { result: _result, ...plain } = step
      return plain
    }),
  }
}

/**
 * D5 (@cpo/term, repairs-1225-2 part D, 25 Dec): tmux's OSC7577_TOKEN card said "The token isn't valid" for a run that
 * stored the token present, 22 characters, equal to the outer sentinel it was planted with — so the multiplexer passed
 * the outer one on instead of minting its own. The card then says exactly that, in the subject's own name and with no
 * outer terminal's. A run whose stored token differs, or that stores no comparison, keeps the words it has.
 */
const MUX_TOKEN_IS_THE_OUTER_ONE = /equal to (?:the )?planted outer sentinel/

export function muxTokenPassedOnNamesItsFailure(
  model: CardModel,
  featureId: string | undefined,
  observed: string | undefined,
  shortSubjectName: string | undefined,
): CardModel {
  if (featureId !== "extensions.osc7577-token" || model.verdict?.tone !== "no" || !model.received) return model
  if (typeof observed !== "string" || !MUX_TOKEN_IS_THE_OUTER_ONE.test(observed)) return model
  const who = shortSubjectName ?? "The multiplexer"
  const did = `${who} passes on a token instead of making its own`
  return {
    ...model,
    received: { ...model.received, words: did },
    verdict: { tone: "no", text: `${did}.` },
    closing: `${did}.`,
  }
}

/**
 * F3 (@cpo/term, repairs-1225-3): xterm-js `0cf2ede2` sent the image and got nothing back — the stored observation is
 * "DA1 answered at +0ms; no reply through the 250 ms window", and the query's capture is empty. The card said "answers
 * with an error", which is a reply the run never saw. A run that stored a reply keeps its own sentence.
 */
const NO_REPLY_IN_WINDOW = /no reply through the \d+ ms window/i

export function imageQueryNamesNoReply(
  model: CardModel,
  featureId: string | undefined,
  observed: string | undefined,
  subjectKind: string | undefined,
): CardModel {
  if (featureId === undefined || !/^extensions\.kitty-graphics(?:\..+)?$/.test(featureId)) return model
  if (model.verdict?.tone !== "no" || !model.received || observed === undefined) return model
  if (!NO_REPLY_IN_WINDOW.test(observed)) return model
  const who = subjectKind === "lib" ? "The library" : subjectKind === "mux" ? "The multiplexer" : "The terminal"
  const said = `${who} doesn’t answer`
  return {
    ...model,
    received: { ...model.received, words: said },
    verdict: { tone: "no", text: `${said}.` },
    closing: `${said}.`,
  }
}

/** Which flag each Kitty-keyboard report test turns on, so the card can ask whether the run's own flags carry it. */
const KITTY_REPORT_FLAG: Readonly<Record<string, number>> = {
  "extensions.kitty-keyboard.report-all-keys": 8,
  "extensions.kitty-keyboard.report-events": 2,
  "extensions.kitty-keyboard.report-text": 16,
}

/**
 * F4 (@cpo/term, repairs-1225-3): on app-wezterm `d841b1c5` / `bc904930` and warp `0fdf985c` the flag the test turned
 * on IS on — the run stored `flags` 9, 25 and 3 — and what failed is the delivery of the key. The cards said "the
 * terminal answers that flag 8 is off", negating a flag their own run proved, so the Actual names what arrived
 * instead. A run whose stored flags lack the bit keeps the flag sentence, which is then the true fault.
 */
export function kittyKeyReportNamesItsDelivery(
  model: CardModel,
  featureId: string | undefined,
  observed: string | undefined,
): CardModel {
  const flag = featureId === undefined ? undefined : KITTY_REPORT_FLAG[featureId]
  if (flag === undefined || model.verdict?.tone !== "no" || !model.received || observed === undefined) return model
  let seen: { flags?: unknown; key?: unknown; report?: unknown; control?: unknown }
  try {
    seen = JSON.parse(observed) as typeof seen
  } catch {
    return model
  }
  const flags = typeof seen.flags === "number" ? seen.flags : undefined
  if (flags === undefined || (flags & flag) === 0) return model
  const key = typeof seen.key === "string" ? seen.key : ""
  const keyWords = /^[a-z]$/.test(key) ? `The letter “${key}”` : key
  const report = typeof seen.report === "string" ? seen.report : ""
  const control = typeof seen.control === "string" ? seen.control : ""
  const said =
    featureId === "extensions.kitty-keyboard.report-all-keys"
      ? `${keyWords} arrives as plain ${control}`
      : featureId === "extensions.kitty-keyboard.report-text"
        ? report.startsWith("\u001b")
          ? `${keyWords} arrives without its text`
          : `${keyWords} arrives as plain ${report || key}, not as a key report`
        : `The key press arrives, its release doesn’t`
  const ownCode =
    featureId === "extensions.kitty-keyboard.report-all-keys" && [...key].length === 1
      ? `ESC [ ${key.codePointAt(0)} u`
      : undefined
  const expected =
    ownCode === undefined
      ? model.expected
      : model.expected === undefined
        ? undefined
        : { ...model.expected, code: ownCode, words: `${keyWords} arrives as its own code` }
  const expectedWords = ownCode === undefined ? undefined : { words: `${keyWords} arrives as its own code` }
  return {
    ...model,
    ...(expected !== undefined ? { expected } : {}),
    ...(expectedWords !== undefined && model.expected === undefined ? { expected: expectedWords } : {}),
    received: { ...model.received, words: said },
    verdict: { tone: "no", text: `${said}.` },
    closing: `${said}.`,
  }
}

export function muxForwardingNamesItsFailure(
  model: CardModel,
  featureId: string | undefined,
  evidence: readonly string[] | undefined,
  subjectKind: string | undefined,
): CardModel {
  if (subjectKind !== "mux" || model.verdict?.tone !== "no" || !model.received) return model
  if (!(evidence ?? []).some((line) => MUX_NOT_FORWARDED.test(line))) return model
  const did = "The multiplexer doesn’t pass the command on"
  // #34529 Piece 119: whenever Actual says the multiplexer doesn't pass the command on, Expected asks whether it passes it on.
  const expects =
    model.expected !== undefined
      ? { expected: { words: "The multiplexer passes the command on" } }
      : {}
  return {
    ...model,
    ...expects,
    received: { ...model.received, words: did },
    verdict: { tone: "no", text: `${did}.` },
    closing: `${did}.`,
  }
}

/**
 * #34529: the classic Windows console reports on each command it got. Those rows were decided from that report alone,
 * so the card says what the console said, not that a mark or a notification is missing: nobody looked for one.
 */
export function consoleReportNamesItsFailure(model: CardModel, evidence: readonly string[] | undefined): CardModel {
  if (model.verdict?.tone !== "no" || !model.received) return model
  const said = /^It reported (this command|all \d+ commands of this test) as not handled\b/
  const [, which] = (evidence ?? []).map((line) => said.exec(line)).find(Boolean) ?? []
  if (!which) return model
  const command = which === "this command" ? "the command" : "the commands"
  const did = `The console says it doesn’t handle ${command}`
  return {
    ...model,
    expected: { ...model.expected, words: `The console handles ${command}` },
    received: { ...model.received, words: did },
    verdict: { tone: "no", text: `${did}.` },
    closing: `${did}.`,
  }
}

/**
 * #34529: VS Code, Cursor, iTerm2 and Warp list the commands they don't know in a log of their own; Ghostty's parser and
 * xterm's trace say so when asked. The card shows the command as it went out, not the question the test had asked
 * before, and says who doesn't know it: nobody looked for a flash or listened for a sound.
 */
const OWN_WORD: readonly { says: RegExp; app: string; no: (several: boolean) => string }[] = [
  {
    says: /^It lists ESC (?:\[|\]).* as unknown, just like a made-up command/,
    app: "The editor",
    no: (several) => `The editor’s own log lists the ${several ? "commands" : "command"} as unknown`,
  },
  {
    says: /^It lists ESC \].* as not supported, just like a made-up command/,
    app: "iTerm2",
    no: (several) => `iTerm2’s own debug log lists the ${several ? "commands" : "command"} as not supported`,
  },
  {
    says: /^It lists ESC \].* as unhandled by its parser, just like a made-up command/,
    app: "Alacritty",
    no: (several) => `Alacritty’s own debug log lists the ${several ? "commands" : "command"} as unhandled`,
  },
  {
    says: /^It lists ESC (?:\[|\]).* as unhandled, just like a made-up command/,
    app: "Warp",
    no: (several) => `Warp’s own debug log lists the ${several ? "commands" : "command"} as unhandled`,
  },
  {
    says: /^It doesn't recognize ESC \].*, just like a made-up command/,
    app: "Ghostty",
    no: (several) => `Ghostty’s own parser doesn’t know the ${several ? "commands" : "command"}`,
  },
  {
    says: /^It (?:calls ESC \].* an unrecognized code|drops ESC \].* calls its number an unrecognized code when it has some), just like a made-up command/,
    app: "xterm",
    no: (several) => `xterm’s own trace doesn’t recognize the ${several ? "commands" : "command"}`,
  },
]

export function editorLogNamesItsFailure(model: CardModel, evidence: readonly string[] | undefined): CardModel {
  if (model.verdict?.tone !== "no" || !model.received) return model
  const word = OWN_WORD.find(({ says }) => (evidence ?? []).some((line) => says.test(line)))
  const listed = word && evidence!.find((line) => word.says.test(line))
  const commands = [
    ...(listed ?? "").matchAll(/ESC \][^]*? BEL|ESC \[(?:[0-9;:]+ )?(?:[\x20-\x2f]+ )?[\x40-\x7e]/g),
  ].map(([code]) => code)
  if (!word || commands.length === 0) return model
  const several = commands.length > 1
  const did = word.no(several)
  const named =
    !several && model.steps.length === 1
      ? model.steps[0]!.words
      : !several && /^ESC \]5522;type=read\b/.test(commands[0]!)
        ? "Read the clipboard (OSC 5522)"
        : "Send the command"
  return {
    ...model,
    steps: commands.map((code, index) => ({
      num: index + 1,
      words: named,
      code,
      underTest: true,
      // The program's own word names every one of them, so each step failed.
      result: "fail" as const,
    })),
    // Words only: a reply stored with the row answers another question, such as Warp's for mode 2026 beside OSC 5522.
    expected: { words: `${word.app} knows the ${several ? "commands" : "command"}` },
    received: { words: did },
    verdict: { tone: "no", text: `${did}.` },
    closing: `${did}.`,
  }
}

/**
 * Where a run clicked on links, the commands around each click are the test's own way to find the place on screen. The
 * card shows the click itself, after each text it was made on (#34529). Text written right beside a link on macOS gets
 * no click before it.
 */
export function linkClicksAreShown(
  model: CardModel,
  featureId: string,
  evidence: readonly string[] | undefined,
): CardModel {
  if (featureId !== "extensions.osc8") return model
  if (
    evidence?.some((line) =>
      /^Compared pictures of the same word underlined, plain.*clicked.*with Ctrl held/i.test(line),
    )
  ) {
    const cleaned = model.steps
      .filter((step) => !/^ESC \[ \?100[0236] [hl]$/.test(step.code))
      .map(({ num: _num, ...step }) => step)
    const targetStart = cleaned.findLastIndex((step) => /^ESC \]8;;\S/.test(step.fullCode ?? step.code))
    const steps: Omit<CardStepRow, "num">[] = cleaned.map((step, index) => {
      if (targetStart > 0 && index < targetStart) {
        const { result: _result, underTest: _underTest, ...plain } = step
        return { ...plain, setup: true }
      }
      const { underTest: _underTest, ...rest } = step
      return rest
    })
    steps.push({ words: "Click the link with Ctrl held", code: "", underTest: true })
    return { ...model, steps: steps.map((step, index) => ({ ...step, num: index + 1 })) }
  }
  const clicked = evidence
    ?.map((line) =>
      /^(Clicked|Double-clicked) \d+ places with (Ctrl|Cmd) held|^(Clicked) \d+ places with no key held/.exec(line),
    )
    .find(Boolean)
  if (!clicked) return model
  const click = clicked[3]
    ? "Click it"
    : `${clicked[1] === "Clicked" ? "Click" : "Double-click"} it with ${clicked[2]} held`
  const mac = clicked[2] === "Cmd"
  const steps: Omit<CardStepRow, "num">[] = []
  let [open, closed] = [false, false]
  const press = () => {
    steps.push({ words: click, code: "" })
    open = false
  }
  for (const { num: _num, ...step } of model.steps) {
    if (/^ESC \[ \?100[0236] [hl]$/.test(step.code)) continue
    // The command that closes the link comes between the text and the click.
    const closes = /^ESC \](?:8|99991);; ?BEL$/.test(step.code)
    const beside = mac && closed && step.words === "Print text"
    if (open && !closes && !beside) press()
    steps.push(step)
    if (step.words === "Print text") open = true
    closed = closes
  }
  if (open) press()
  return { ...model, steps: steps.map((step, index) => ({ ...step, num: index + 1 })) }
}

/**
 * Where a run read shell marks by a triple click, asking for mouse reports is only its way to find the text on screen
 * (#34529). The card shows the triple click, and names the two marks it compared with: N and I are marks an app knows.
 */
export function selectedTextIsShown(model: CardModel, evidence: readonly string[] | undefined): CardModel {
  if (!evidence?.some((line) => line.includes("triple-clicked the text after it"))) return model
  const steps = model.steps.flatMap(({ num: _num, ...step }): Omit<CardStepRow, "num">[] => {
    if (/^ESC \[ \?(?:1000 h|1006 [hl])$/.test(step.code)) return []
    if (step.code === "ESC [ ?1000 l") return [{ words: "Triple-click the text and copy it", code: "" }]
    if (step.code === "ESC ]133;N BEL") return [{ ...step, words: "Mark the start of a new prompt, to compare" }]
    if (step.code === "ESC ]133;I BEL")
      return [{ ...step, words: "Mark the command up to the end of the line, to compare" }]
    return [step]
  })
  return { ...model, steps: steps.map((step, index) => ({ ...step, num: index + 1 })) }
}

/** The switches happen in the system, so the run records no command for them: the card names each one (#34529). */
export function themeSwitchesAreShown(model: CardModel, evidence: readonly string[] | undefined): CardModel {
  if (!evidence?.some((line) => line.startsWith("Switched the system between light and dark"))) return model
  const passed = model.verdict?.tone === "ok"
  const asked = evidence.some((line) => line.includes("each time we asked"))
  const asks = model.steps.filter((step) => step.code === "ESC [ ?996 n")
  const first = model.steps.findIndex((step) => step.code === "ESC [ ?996 n" || step.code === "ESC [ 6 n")
  // The question before the switches may turn the mode on and off once itself; those steps stay up there.
  const mode = (end: string) =>
    model.steps.slice(Math.max(first, 0)).filter((step) => step.code === `ESC [ ?2031 ${end}`)
  const turn = (index: number, theme: "dark" | "light", report = ""): Omit<CardStepRow, "num">[] => [
    { words: `Switch the system to ${theme}${passed ? report : ""}`, code: "" },
    ...(asked && asks[index] ? [asks[index]] : []),
  ]
  const steps = [
    ...model.steps.slice(0, Math.max(first, 0)),
    ...turn(0, "dark"),
    ...mode("h"),
    ...turn(1, "light", " → “Light theme”"),
    ...turn(2, "dark", " → “Dark theme”"),
    ...mode("l"),
    ...turn(3, "light"),
  ].map(({ result: _result, ...step }, index) => ({ ...step, num: index + 1 }))
  const judged = steps.findLastIndex((step) => step.words.startsWith("Switch the system to dark"))
  return {
    ...model,
    ...(!passed && {
      // The run stores the mode's own answer beside this; what stayed away is the report of the switch marked below.
      ...(model.expected && { expected: { words: model.expected.words, code: "ESC [ ?997;1 n" } }),
      ...(model.received && { received: { words: model.received.words, codeMuted: "nothing" as const } }),
    }),
    steps: steps.map((step, index) =>
      index === judged ? { ...step, underTest: true, result: passed ? ("pass" as const) : ("fail" as const) } : step,
    ),
  }
}

/**
 * Warp's new-tab folder test keeps the host and run folder out of `writes`, so the card shows the four tab checks it
 * ran — with the OSC 7654 comparison and the two OSC 7 folder commands — instead of internal focus pings (#34529).
 */
export function warpFolderTabsAreShown(
  model: CardModel,
  featureId: string,
  evidence: readonly string[] | undefined,
): CardModel {
  if (featureId !== "extensions.osc7-cwd") return model
  if (!evidence?.some((line) => line.startsWith("Opened a new tab before sending anything"))) return model
  const passed = model.verdict?.tone === "ok"
  const steps: CardStepRow[] = [
    { num: 1, code: "", words: "Open a new tab (control)" },
    {
      num: 2,
      code: "ESC ]7654;file://<host>/… BEL",
      words: "Send an unknown command, to compare, and open a new tab",
    },
    {
      num: 3,
      code: "ESC ]7;file://<host>/… BEL",
      words: "Set working folder (OSC 7) to folder A and open a new tab",
    },
    {
      num: 4,
      code: "ESC ]7;file://<host>/… BEL",
      words: "Set working folder (OSC 7) to folder B and open a new tab",
      underTest: true,
      result: passed ? ("pass" as const) : ("fail" as const),
    },
  ]
  const { replyFamily: _replyFamily, ...rest } = model
  return { ...rest, steps }
}

/**
 * The rewrap test prints a long line, widens the window and looks, then prints another and narrows it. All its other
 * output draws pictures to compare with: tmux's card listed 3,941 steps before the one that changed the width (#34529).
 */
export function reflowTellsItsTwoTries(
  model: CardModel,
  featureId: string | undefined,
  evidence: readonly string[] | undefined,
  events: readonly TraceEvent[] = [],
): CardModel {
  if (featureId !== "extensions.reflow") return model
  const texts = model.steps.filter((step) => step.words === "Print text")
  const starting = (start: string) => texts.filter((step) => (step.fullCode ?? step.code).startsWith(start))
  const library = starting("ABCDEFGHIJKLMNOPQR")
  const [grow, shrink] = library.length > 1 ? library : [starting("G1-alpha")[0], starting("S1-alpha")[0]]
  const mark = model.steps.find((step) => step.result)?.result
  if (!grow || !shrink || !mark) return model
  // A library's test first fills one row with W and lets a Z wrap: that is the width it has just set.
  const rows = texts.flatMap((step) => /^(W+)Z$/.exec(step.fullCode ?? step.code)?.[1]?.length ?? [])
  const widths =
    twoWidths(events) ?? (library.length > 1 && rows.length > 1 ? [Math.min(...rows), Math.max(...rows)] : undefined)
  const [narrow, wide] = widths ?? []
  const change = (verb: string, from?: number, to?: number) =>
    `${verb} the window${from && to ? ` from ${from} to ${to} columns` : ""}`
  const plain = ({ result: _result, underTest: _underTest, setup: _setup, note: _note, ...step }: CardStepRow) => step
  const onlyNarrowingFailed = mark === "fail" && evidence?.some((line) => line.includes("reflowed on grow"))
  const judged = { underTest: true, result: mark } as const
  const steps: Omit<CardStepRow, "num">[] = [
    { ...plain(grow), words: "Print a line longer than the window" },
    { words: change("Widen", narrow, wide), code: "", ...(!onlyNarrowingFailed && judged) },
    { ...plain(shrink), words: "Print a line that fits in one row" },
    { words: change("Narrow", wide, narrow), code: "", ...(onlyNarrowingFailed && judged) },
  ]
  return { ...model, steps: steps.map((step, index) => ({ ...step, num: index + 1 })) }
}

/** The run on macOS names the address it judges "…-target": the mark belongs on the click after that link (#34529). */
export function linkClickCarriesTheMark(model: CardModel, featureId: string | undefined): CardModel {
  if (featureId !== "extensions.osc8") return model
  const mark = model.steps.find((step) => step.result)?.result
  const winClick = model.steps.findIndex((step) => step.words === "Click the link with Ctrl held")
  if (winClick >= 0 && mark) {
    return {
      ...model,
      steps: model.steps.map((step, index) => {
        const { result, underTest, ...plain } = step
        return index === winClick ? { ...plain, underTest: true, result: mark } : result || underTest ? plain : step
      }),
    }
  }
  const link = model.steps.findIndex((step) => /^ESC \]8;;\S+-target(?=\s)/.test(step.fullCode ?? step.code))
  const click = model.steps.findIndex(
    (step, index) => index > link && /^(?:Double-click|Click) it with Cmd/.test(step.words),
  )
  if (link < 0 || click < 0 || !mark) return model
  return {
    ...model,
    steps: model.steps.map((step, index) => {
      const { result, underTest, ...plain } = step
      return index === click ? { ...plain, underTest: true, result: mark } : result ? plain : step
    }),
  }
}

const MUX_QUERY_FORWARDED: ReadonlySet<string> = new Set([
  "extensions.osc701-locale",
  "extensions.osc702-version",
  "extensions.osc776-cell-size",
  "extensions.osc7770-font-size",
  "extensions.osc9-progress",
  "extensions.osc22-pointer",
  "extensions.osc113-reset-pointer-fg",
  "extensions.osc114-reset-pointer-bg",
  "extensions.osc176-app-id",
  "extensions.osc440-audio",
  "extensions.osc666-termprop",
  "extensions.osc710-font-normal",
  "extensions.osc3008-context",
])

/**
 * F10 (@cpo/term, repairs-1225-3): the sixel-da1 card on a library said "The library doesn't answer" over a run that
 * stored its DA1 reply (`ESC [ ?6 c` on alacritty, `ESC [ ?62;22 c` on headless-ghostty and the rest). The library did
 * answer; the answer simply lists no Sixel (4). The strip carries the stored reply and the sentence says what the ID
 * lacks. A library that reported the sequence unhandled (vt100-rust) stores no reply and keeps its own sentence.
 */
const DA1_REPLY_IN_OBSERVED = /\x1b\[\?[0-9;]*c/

const DA3_GENERAL_ID_IN_EVIDENCE = /answered with its general ID \((ESC \[ \?[0-9;]* c)\) instead of a unit ID\./

/**
 * macOS Terminal answers CSI = c (DA3) with its primary device attributes (DA1, e.g. ESC [ ?1;2 c) ahead of a clean
 * DSR 5n fence (#34529). Show that actual answer instead of saying the terminal didn't answer.
 */
export function da3AnsweredWithDa1NamesItsReply(
  model: CardModel,
  featureId: string | undefined,
  traceEvidence: readonly string[] | undefined,
): CardModel {
  if (featureId !== "device.tertiary-da" || model.verdict?.tone !== "no") return model
  const code = traceEvidence?.map((line) => DA3_GENERAL_ID_IN_EVIDENCE.exec(line)?.[1]).find(Boolean)
  if (!code) return model
  const [exampleCode, exampleFrom] = PASSING_REPLIES["device.tertiary-da"]!
  const said = "The terminal answered with its general ID (DA1) instead of a unit ID"
  const {
    silent: _silent,
    withheld: _withheld,
    codeMuted: _muted,
    ...restReceived
  } = model.received ?? {
    words: "",
  }
  return {
    ...model,
    steps: markLastStep(model.steps, /^ESC \[ = c$/),
    expected: {
      words: "The terminal answers with the terminal’s unit ID",
      code: exampleCode,
      codeKind: "example",
      codeExampleFrom: exampleFrom,
    },
    received: { ...restReceived, code, words: said },
    verdict: { tone: "no", text: `${said}.` },
    closing: `${said}.`,
  }
}

export function sixelIdNamesItsReply(
  model: CardModel,
  featureId: string | undefined,
  observed: string | undefined,
  subjectKind: string | undefined,
): CardModel {
  if (featureId !== "extensions.sixel-da1" || subjectKind !== "lib") return model
  if (model.verdict?.tone !== "no" || typeof observed !== "string") return model
  const reply = DA1_REPLY_IN_OBSERVED.exec(observed)?.[0]
  const code = reply === undefined ? undefined : formatControlBytes(reply)
  if (code === undefined) return model
  const said = "The library’s ID doesn’t list Sixel (4)"
  return {
    ...model,
    expected: { ...model.expected, words: "The library’s ID lists Sixel (4)" },
    received: { ...model.received, code, words: said },
    verdict: { tone: "no", text: `${said}.` },
    closing: `${said}.`,
  }
}

/**
 * F10 (@cpo/term, repairs-1225-3): xterm-js `0cf2ede2` answered the mode-1005 question `?1005;4$y` — Ps 4, permanently
 * reset — and the card said the library didn't know a mode it had just answered for. The strip carries the reply and
 * the sentence says the mode is always off. Any other stored answer keeps the card's own sentence.
 */
const MODE_ALWAYS_OFF_ANSWER = /permanently reset \(Ps 4\)/i

export function alwaysOffModeNamesItsAnswer(
  model: CardModel,
  featureId: string | undefined,
  observed: string | undefined,
): CardModel {
  if (featureId !== "modes.utf8-mouse-1005" || model.verdict?.tone !== "no") return model
  if (typeof observed !== "string" || !MODE_ALWAYS_OFF_ANSWER.test(observed)) return model
  const said = "UTF-8 mouse mode (mode 1005) is always off"
  return {
    ...model,
    // H4 (repairs-1225-4): the library does know the mode; what it can't do is turn it on.
    steps: markLastStep(model.steps, /^ESC \[ \?1005 \$ p$/),
    expected: { words: "The mode can be turned on", codeNote: "1 = on" },
    received: { ...model.received, code: "ESC [ ?1005;4 $ y", words: said },
    verdict: { tone: "no", text: `${said}.` },
    closing: `${said}.`,
  }
}

/**
 * F15 (@cpo/term, repairs-1225-3): libvterm `42de3ebd` stores modify-other-keys level 2 with Ctrl+A sending `01` both
 * with the setting off and with it on — the setting changes nothing — and the card said only that the key doesn't send
 * its own code. The sentence names both halves. A run whose on and off readings differ keeps its sentence.
 */
export function modifyOtherKeysNamesItsPlainKey(
  model: CardModel,
  featureId: string | undefined,
  observed: string | undefined,
): CardModel {
  if (featureId !== "input.modify-other-keys" || model.verdict?.tone !== "no") return model
  if (typeof observed !== "string") return model
  let seen: { off?: { ctrlA?: { bytes?: unknown } }; on?: { ctrlA?: { bytes?: unknown } } }
  try {
    seen = JSON.parse(observed) as typeof seen
  } catch {
    return model
  }
  const off = seen?.off?.ctrlA?.bytes
  const on = seen?.on?.ctrlA?.bytes
  if (!Array.isArray(off) || !Array.isArray(on) || JSON.stringify(off) !== JSON.stringify(on)) return model
  const said = "Ctrl+A doesn’t send its own code; the setting changes nothing"
  return {
    ...model,
    received: { ...model.received, words: said },
    verdict: { tone: "no", text: `${said}.` },
    closing: `${said}.`,
  }
}

/** What a passed card's answer says, where the test's own sentence names an effect that no answer shows. */
const ANSWER_SAYS: Readonly<Record<string, { readonly answer: RegExp; readonly says: string }>> = {
  "extensions.osc5-special-color": { answer: /^ESC \]5;0;rgb:/, says: "answers with the special color for bold text" },
  "input.csi-u": { answer: /^ESC \[ \?[1-9]\d* u$/, says: "answers that the Kitty keyboard protocol is on" },
}

function theAnswerSpeaksForItself(model: CardModel, featureId: string, subjectKind: string | undefined): CardModel {
  const rule = ANSWER_SAYS[featureId]
  if (!rule || model.verdict?.tone !== "ok" || !model.expected || !rule.answer.test(model.received?.code ?? ""))
    return model
  const who = subjectKind === "lib" ? "The library" : subjectKind === "mux" ? "The multiplexer" : "The terminal"
  const words = `${who} ${rule.says}`
  return { ...model, expected: { ...model.expected, words }, received: { ...model.received!, words } }
}

/**
 * #45888 (@cto 48e073eb, @dev/4 e01e5e8e, ebfecb0d): the CSI u result stores which command brought the answer — Kitty’s
 * `CSI > 1 u`, or xterm’s `CSI > 4 ; 1 f` and `CSI > 4 ; 2 m` — and "Supported" alone leaves a reader unable to tell
 * which to send. The sentence beside the answer names whose command it was; a run without a stored command keeps its
 * own words. A red card whose answer is xterm’s older `CSI 27 ; 5 ; 105 ~` form says so, not that it is Tab.
 */
export function csiUNamesItsCommand(
  model: CardModel,
  featureId: string | undefined,
  observed: string | undefined,
): CardModel {
  if (featureId !== "input.csi-u") return model
  let seen: { command?: unknown; report?: unknown } | undefined
  if (typeof observed === "string") {
    try {
      seen = JSON.parse(observed) as typeof seen
    } catch {
      seen = undefined
    }
  }
  if (model.verdict?.tone === "no" && seen?.report === "\x1b[27;5;105~") {
    const said = "Ctrl+I arrives in xterm’s older form, not as CSI u"
    return {
      ...model,
      ...(model.received === undefined ? {} : { received: { ...model.received, words: said } }),
      verdict: { ...model.verdict, text: `${said}.` },
      closing: `${said}.`,
    }
  }
  if (model.verdict?.tone !== "ok") return model
  // A library's own encoder needs no command, so pressing the key is the whole test (#34529).
  if (
    seen?.command === null &&
    seen?.report === "\x1b[105;5u" &&
    model.steps.every((step) => step.codeMuted === "not recorded")
  ) {
    const { value: _stored, codeMuted: _muted, ...received } = model.received ?? { words: "Ctrl+I sends its own code" }
    return {
      ...model,
      steps: [{ num: 1, code: "", words: "Press Ctrl+I", result: "pass" }],
      received: { ...received, code: "ESC [ 105;5 u" },
    }
  }
  const by =
    seen?.command === "Kitty's"
      ? "Kitty’s command"
      : seen?.command === "xterm's"
        ? "xterm’s commands"
        : seen?.command === undefined &&
            model.steps.some((step) => /^ESC \[ >1 u\b/.test(step.fullCode ?? step.code ?? "")) &&
            !model.steps.some((step) => /^ESC \[ >4;[12] [fm]\b/.test(step.fullCode ?? step.code ?? ""))
          ? "Kitty’s command"
          : undefined
  if (by === undefined) return model
  const words = `Ctrl+I sends its own code after ${by}`
  return {
    ...model,
    ...(model.expected === undefined ? {} : { expected: { ...model.expected, words } }),
    ...(model.received === undefined ? {} : { received: { ...model.received, words } }),
  }
}

/**
 * F15 (@cpo/term, repairs-1225-3): vt100-rust `91fb28f6` answered text.tab with one cell read and no landing column,
 * and the card printed that cell's style ("Cell “” has plain style") as the Actual. The run shows the tab never
 * reached the stop the test set, and the sentence says that. A stored landing column keeps the card's own words.
 */
export function tabNamesItsMissedStop(
  model: CardModel,
  featureId: string | undefined,
  observed: string | undefined,
  subjectKind: string | undefined,
): CardModel {
  if (featureId !== "text.tab" || subjectKind !== "lib" || model.verdict?.tone !== "no") return model
  if (typeof observed !== "string") return model
  let seen: { cell?: unknown; col?: unknown; after?: unknown; reached?: unknown }
  try {
    seen = JSON.parse(observed) as typeof seen
  } catch {
    return model
  }
  if (seen?.cell === undefined || seen.col !== undefined || seen.after !== undefined || seen.reached !== undefined) {
    return model
  }
  const said = "The tab doesn’t reach the stop we set"
  return {
    ...model,
    received: { ...model.received, words: said },
    verdict: { tone: "no", text: `${said}.` },
    closing: `${said}.`,
  }
}

/**
 * F17 (@cpo/term, repairs-1225-3): the osc104 and osc110 reset cards on conhost were graded on a picture comparison —
 * the run's stored region digests after the reset are the same two it took with the colour set — and the card said
 * only that the original colour wasn't back. The sentence names what the run compared. Two different digests keep the
 * card's own words.
 */
export function resetColorNamesItsSamePicture(
  model: CardModel,
  featureId: string | undefined,
  observed: string | undefined,
): CardModel {
  if (featureId !== "extensions.osc104-reset-palette" && featureId !== "extensions.osc110-reset-fg") return model
  if (model.verdict?.tone !== "no" || typeof observed !== "string") return model
  // An app card's cell carries the reason rather than the assertion: the run's own words are just as specific.
  const reasonSaid =
    /the picture after it is exactly the one with the colou?r set/i.test(observed) ||
    /Those cells did not change\./i.test(observed)
  let seen: { control?: { response?: unknown } }
  try {
    seen = JSON.parse(observed) as typeof seen
  } catch {
    if (!reasonSaid) return model
    seen = {}
  }
  const response = typeof seen?.control?.response === "string" ? seen.control.response : undefined
  if (response === undefined && !reasonSaid) return model
  let read: { stability?: { regionDigest?: unknown } } = {}
  if (response !== undefined) {
    try {
      read = JSON.parse(response) as typeof read
    } catch {
      return model
    }
  }
  const digests = read?.stability?.regionDigest
  if (response !== undefined && (!Array.isArray(digests) || digests.length !== 2 || digests[0] !== digests[1])) {
    return model
  }
  const said = "The picture is the same as with the color set"
  return {
    ...model,
    received: { ...model.received, words: said },
    verdict: { tone: "no", text: `${said}.` },
    // The card family repeats its Actual under "Technical details"; the stored "individual cell contents were not
    // recorded" line is the wrong one here, because the run did record the picture it compared.
    closing: `${said}.`,
  }
}

/**
 * #45920 (@cpo/term, D12, 25 Dec): `extensions.osc99-kitty-notify`'s red cards on six terminals said "doesn't answer
 * with its notification support", negating the test's own question — while the run sent a notification and measured
 * that none reached the desktop ("No notification with that text reached the desktop within 1000 ms"). The card says
 * what the run measured, in the words the other notification rows already carry. A run whose stored reason holds no
 * such line keeps the sentence it has.
 */
const NOTIFICATION_NEVER_REACHED =
  /No notification with that text reached the desktop|own list of notifications didn't show (?:it|any of them)/

export function notificationNamesItsDelivery(
  model: CardModel,
  assertionType: string | undefined,
  evidence: readonly string[] | undefined,
): CardModel {
  if (assertionType !== "notification" || model.verdict?.tone !== "no" || !model.received) return model
  if (!(evidence ?? []).some((line) => NOTIFICATION_NEVER_REACHED.test(line))) return model
  const second = (evidence ?? []).some((line) => /reached the desktop within 1000 ms/.test(line))
  const did = `No notification arrives${second ? " within one second" : ""}`
  return {
    ...model,
    // The Kitty test asks what is supported first; the notification that never arrived is the one it sends after that.
    steps: markLastStep(model.steps, /^ESC \]99;;/),
    expected: { words: "A notification arrives" },
    received: { ...model.received, words: did },
    verdict: { tone: "no", text: `${did}.` },
    closing: `${did}.`,
  }
}

/**
 * #45920 (@cpo/term 7712dfbb): `editing.decsace` can fail at either of two steps of its own sequence, and its stored
 * red columns say which. vterm 0.9.0 and 0.10.1 both read "DECSACE 0 was ignored: the stream frame shows the rectangle
 * extent", so both extent patterns hold the rectangle and the card's "The style also changes outside the chosen area"
 * — the rectangle mode's words — is not what happened. A run whose patterns differ, or hold neither shape, keeps the
 * sentence it has.
 */
export function decsaceNamesItsFailure(
  model: CardModel,
  featureId: string | undefined,
  observed: string | undefined,
): CardModel {
  if (featureId !== "editing.decsace" || model.verdict?.tone !== "no") return model
  if (!model.expected || !model.received || typeof observed !== "string") return model
  let parsed: { rect?: unknown; stream?: unknown; unhandled?: unknown }
  try {
    parsed = JSON.parse(observed) as typeof parsed
  } catch {
    return model
  }
  // @cpo/term c0e242df item 4: a library that only said "unhandled" never ran the command at all.
  if (parsed.unhandled) {
    const unknown = "The library doesn’t handle this command"
    return {
      ...model,
      expected: {
        ...(model.expected as NonNullable<CardModel["expected"]>),
        words: "The library handles this command",
      },
      received: { ...(model.received as NonNullable<CardModel["received"]>), words: unknown },
      verdict: { tone: "no", text: `${unknown}.` },
      closing: `${unknown}.`,
    }
  }
  if (parsed.rect !== parsed.stream) return model
  const words =
    parsed.rect === DECSACE_RECTANGLE_PATTERN
      ? "The style stayed inside the rectangle, although stream mode asked for the whole line"
      : parsed.rect === DECSACE_STREAM_PATTERN
        ? "The style reached the whole line, although rectangle mode asked for the chosen area"
        : undefined
  if (!words) return model
  return {
    ...model,
    expected: {
      ...(model.expected as NonNullable<CardModel["expected"]>),
      words:
        parsed.rect === DECSACE_RECTANGLE_PATTERN
          ? "The style changes along the whole line"
          : "The style changes only in the chosen area",
    },
    received: { ...(model.received as NonNullable<CardModel["received"]>), words },
    verdict: { tone: "no", text: `${words}.` },
    closing: `${words}.`,
  }
}

/**
 * The wheel test turns the wheel once with mouse reports on, to show that it arrives, and then with mode 1007 off, on
 * and off again. When only the plain key after the turn came back with the mode on, the wheel sent nothing: the card
 * says that, not the report from the comparison (tmux 3.8a, #34529). Arrow keys each time: the fault is that they come
 * with the mode off too, not which arrow code came (Warp, WezTerm).
 */
export function wheelSaysWhatItSent(
  model: CardModel,
  featureId: string | undefined,
  events: readonly TraceEvent[] | undefined,
): CardModel {
  if (featureId !== "modes.alt-scroll-1007" || model.verdict?.tone !== "no" || !model.received || !events) return model
  const [arrives, ...turns] = events.filter((event) => event.kind === "query" && event.sequence === "")
  if (!arrives?.match?.[0]?.startsWith("\x1b[<64;")) return model
  if (turns.length !== 3) return model
  if (turns.every((turn) => /^\x1b[[O]A/.test(turn.match?.[0] ?? ""))) {
    const words = "The wheel sends arrow keys, with mode 1007 on or off"
    return {
      ...model,
      received: { ...model.received, words },
      verdict: { tone: "no", text: `${words}.` },
      closing: `${words}.`,
    }
  }
  if (turns.some((turn) => turn.match?.[0] !== "a")) return model
  const words = "The wheel sends nothing, with mode 1007 on or off"
  return {
    ...model,
    received: { words, codeMuted: "nothing", nothingArrived: true },
    readouts: model.readouts.map((row) => {
      if (row.label !== "Terminal sent") return row
      const { fullCode: _fullCode, ...plain } = row
      return { ...plain, text: "Nothing arrived", code: "", codeMuted: "nothing" }
    }),
    verdict: { tone: "no", text: `${words}.` },
    closing: `${words}.`,
  }
}

/**
 * #45920 (@cpo/term c0e242df, item 4): `modes.alt-scroll-1007`'s one sentence, "Mode 1007 doesn't change what the
 * wheel sends", claims a wheel comparison. Eleven of its thirteen stored red columns never turned a wheel: seven
 * store the mode as unhandled and four store DECRPM's "not recognized" (Ps 0). There the measured outcome is that the
 * terminal doesn't know mode 1007, so the card says that instead of naming a comparison that never ran. A run that
 * did turn the wheel keeps its words, and when both turns carry the same bytes the sentence says that too.
 */
export function altScrollNamesItsFailure(
  model: CardModel,
  featureId: string | undefined,
  observed: string | undefined,
): CardModel {
  if (featureId !== "modes.alt-scroll-1007" || model.verdict?.tone !== "no") return model
  const expected = model.expected
  const received = model.received
  if (!expected || !received || typeof observed !== "string") return model
  let shape: "unknown" | "same" | undefined
  if (ALT_SCROLL_DECRPM_NOT_RECOGNIZED.test(observed)) {
    // The stored reply is the bytes themselves, escape and all, not JSON.
    shape = "unknown"
  } else {
    try {
      const parsed = JSON.parse(observed) as
        | string
        | { unhandled?: { target?: { kind?: unknown; code?: unknown } } | null; set?: unknown; reset?: unknown }
      if (typeof parsed === "string") {
        if (ALT_SCROLL_DECRPM_NOT_RECOGNIZED.test(parsed)) shape = "unknown"
      } else if (parsed?.unhandled?.target?.code === "?1007h") {
        shape = "unknown"
      } else if (typeof parsed?.set === "string" && parsed.set !== "" && parsed.set === parsed.reset) {
        shape = "same"
      }
    } catch {
      return model
    }
  }
  if (!shape) return model
  const words =
    shape === "unknown" ? "The library doesn’t know mode 1007" : "The wheel sends the same with the mode on and off"
  return {
    ...model,
    expected: {
      ...expected,
      words: shape === "unknown" ? "The library knows mode 1007" : "The wheel sends what the mode says",
    },
    received: { ...received, words },
    verdict: { tone: "no", text: `${words}.` },
    closing: `${words}.`,
  }
}

/**
 * #45920 (@cpo/term c0e242df item 4): `extensions.osc1-icon`'s sentence, "The icon name doesn't change on its own",
 * describes a read of the icon name. Two of its five stored page reds (vt100 0.17.0 `e4e1897c`, vt220 0.17.0
 * `7a00e059`) never read one: they store the OSC 1 sequence as `unhandled`. There the measured outcome is that the
 * library doesn't know the command, so the card says that. The three reds that did read the icon and found it
 * unchanged (alacritty `62324a80`, ghostty `3388db35`, kitty `94e94517`) keep today's sentence, which is true.
 */
export function osc1IconNamesItsFailure(
  model: CardModel,
  featureId: string | undefined,
  observed: string | undefined,
): CardModel {
  if (featureId !== "extensions.osc1-icon" || model.verdict?.tone !== "no") return model
  const expected = model.expected
  const received = model.received
  if (!expected || !received || typeof observed !== "string") return model
  let parsed: { unhandled?: unknown; iconBefore?: unknown; iconAfter?: unknown }
  try {
    parsed = JSON.parse(observed) as typeof parsed
  } catch {
    // An app card's cell carries the run's reason rather than the assertion: "Seen title …, icon null", or the
    // trace's own read-back sentence: "icon name, not set".
    if (!/icon null|icon name, not set/i.test(observed)) return model
    parsed = { iconBefore: null, iconAfter: null }
  }
  // F18 (@cpo/term, repairs-1225-3): app-alacritty `62324a80` reads `iconBefore` and `iconAfter` both null — the Mac
  // app sets no icon name at all, so the card must not say the name "doesn't change", which implies one was set.
  if (!parsed?.unhandled) {
    const empty = (value: unknown) => value === null || value === undefined || value === ""
    if (!empty(parsed?.iconBefore) || !empty(parsed?.iconAfter)) return model
    const none = "No icon name is set"
    return {
      ...model,
      received: { ...received, words: none },
      verdict: { tone: "no", text: `${none}.` },
      closing: `${none}.`,
    }
  }
  const unknown = "The library doesn’t handle this command"
  return {
    ...model,
    expected: { ...expected, words: "The library handles this command" },
    received: { ...received, words: unknown },
    verdict: { tone: "no", text: `${unknown}.` },
    closing: `${unknown}.`,
  }
}

/**
 * #45920 (@cpo/term e2011ee3 item 2): `extensions.osc0-icon-title`'s sentence, "The window title isn't the test
 * text", is false in two of its four stored page reds. alacritty `cf0ed306` and wezterm `d841b1c5` store
 * `titleAfter` equal to the test text `payloadB` — the title did become the test text — with no icon read at all, so
 * the failure is the icon, not the title. The two that store `observedTitle: ""` (vt100, vt220) keep the sentence,
 * which is true for them.
 */
export function osc0IconTitleNamesItsFailure(
  model: CardModel,
  featureId: string | undefined,
  observed: string | undefined,
): CardModel {
  if (featureId !== "extensions.osc0-icon-title" || model.verdict?.tone !== "no") return model
  const expected = model.expected
  const received = model.received
  if (!expected || !received || typeof observed !== "string") return model
  let parsed: { titleAfter?: unknown; payloadB?: unknown; iconAfter?: unknown }
  try {
    parsed = JSON.parse(observed) as typeof parsed
  } catch {
    return model
  }
  const text = parsed?.payloadB
  if (typeof text !== "string" || text === "" || parsed.titleAfter !== text) return model
  // @cpo/term 14:43Z: the test reads the icon name before and after, so an empty after is a read, not a missing one.
  const empty = (value: unknown) => value === null || value === undefined || value === ""
  if (!empty(parsed.iconAfter)) return model
  const words = empty(parsed.iconBefore)
    ? "The window title changes, but the icon name stays empty"
    : "The window title changes, but the icon name is cleared"
  return {
    ...model,
    expected: { ...expected, words: "The window title becomes the test text, and the icon name changes too" },
    received: { ...received, words },
    verdict: { tone: "no", text: `${words}.` },
    closing: `${words}.`,
  }
}

/**
 * WezTerm answers that the cursor stands in the last cell and then shows no X printed there. "The X isn't in the last
 * row and column" alone read as "the move is broken", beside a reply that says it worked (page review of Dec 26,
 * #45888). Only a run whose own reply gives the far move the same place as the last cell itself says it this way.
 */
export function cornerSaysWhatWorked(
  model: CardModel,
  featureId: string | undefined,
  events: readonly TraceEvent[] = [],
): CardModel {
  const { received } = model
  if (featureId !== "cursor.cup-boundaries" || model.verdict?.tone !== "no" || !received) return model
  const placeAfter = (move: RegExp) => {
    const at = events.findIndex((event) => event.kind === "write" && move.test(event.sequence ?? ""))
    return at < 0 ? undefined : events.slice(at + 1).find((event) => event.kind === "query")?.match?.[0]
  }
  const far = placeAfter(/^\x1b\[999;999H$/)
  if (!far || far !== placeAfter(/^\x1b\[(?!1;1H|999;)\d+;\d+H$/)) return model
  const words = "The cursor gets there, but an X printed there isn’t in that cell"
  return {
    ...model,
    received: { ...received, words },
    verdict: { tone: "no", text: `${words}.` },
    closing: `${words}.`,
  }
}

/**
 * Zellij refuses a graphics command in words ("animation is not supported"). The replies its card shows are the OK
 * ones of the steps before, so without this line the card looked as if it said the opposite of its result (#45888).
 */
export function graphicsRefusalIsQuoted(
  model: CardModel,
  featureId: string | undefined,
  evidence: readonly string[] = [],
): CardModel {
  const { received } = model
  if (!featureId?.startsWith("extensions.kitty-graphics.") || model.verdict?.tone !== "no" || !received) return model
  const answer = evidence.map((line) => /^The terminal answered “([^”]+)”/u.exec(line)?.[1]).find(Boolean)
  // Short on purpose: this line holds three rows of half a card, and the end of the answer is what counts.
  return answer ? { ...model, received: { ...received, value: `It answers “${answer}”` } } : model
}

/** DECRPM's answer for mode 1007 with Ps 0 — "not recognized" (`packages/probe-defs`, stored as the reply bytes). */
const ALT_SCROLL_DECRPM_NOT_RECOGNIZED = /^\x1b\[\?1007;0\$y/

/**
 * The two extent patterns `editing.decsace`'s own 2x8 fixture produces (`packages/probe-defs/src/editing.ts`). Copied
 * rather than imported because the theme does not reach into probe-defs; a fixture change leaves both unmatched, which
 * keeps today's sentence instead of naming the wrong one.
 */
const DECSACE_RECTANGLE_PATTERN = ".##.....|.##....."
const DECSACE_STREAM_PATTERN = ".#######|###....."

/** The cursor's place after the sample and any plain letters behind it, counted from the last move before the judged step. */
function placeAfter(steps: readonly CardStepRow[], width: number): string | undefined {
  const judged = steps.findLastIndex((step) => step.result !== undefined)
  const before = steps.slice(0, judged < 0 ? undefined : judged)
  const from = before.findLastIndex((step) => /^Move to \d+;\d+$/.test(step.words))
  const at = /(\d+);(\d+)/.exec(before[from]?.words ?? "")
  const printed = before.slice(from + 1).filter((step) => step.words.startsWith("Print "))
  if (!at || printed.length === 0) return undefined
  const letters = printed
    .map((step) => (step.fullCode ?? step.code).replace(/[\x20-\x7e]\p{M}+|[^\x20-\x7e]/gu, ""))
    .join("").length
  return `ESC [ ${at[1]};${Number(at[2]) + width + letters} R`
}

/** Rule 1's condition (@cto dea54644, @cpo/term 6b951718): VS Code and Cursor answer OSC 99 in the other form, with the
 * list of what they support before the second semicolon, so an app that reads only Kitty's form misses that answer. Only
 * a Supported card whose stored reply is that form earns the sentence; Kitty's answer and a silent app keep the plain line. */
const OSC99_OTHER_FORM = /^\x1b\]99;i=[0-9a-f-]{1,64}:p=\?:/
/** #48209 (@cpo/term 109b574b): the sentence the card draws itself, under the result word, not in Technical details. */
export const OSC99_OTHER_FORM_SENTENCE =
  "It lists what it supports before the second semicolon. Kitty’s form has that list after it, so an app that reads only Kitty’s form misses the answer."

function saidOsc99OtherForm(card: CardModel, input: BuildCardInput): CardModel {
  if (input.featureId !== "extensions.osc99-kitty-notify" || card.verdict?.tone !== "ok") return card
  const replied = recordedQueries(input.exchange).some(
    (query) => query.match?.[0] !== undefined && OSC99_OTHER_FORM.test(query.match[0]),
  )
  return replied ? { ...card, closing: `${card.closing.replace(/\.+$/, "")}. ${OSC99_OTHER_FORM_SENTENCE}` } : card
}

/**
 * E5 (@cpo/term, repairs-1225-3, 25 Dec): a reverse-wrap card whose run stored no width printed Kitty's reply,
 * "ESC [ 1;61 R", as the Expected and called it an example. The probe writes "A".repeat(cols) + "B" to park the cursor
 * on row 2, so the run's own write names its width, and the Expected is that run's last column, with no example note.
 */
export function reverseWrapNamesItsWidth(
  model: CardModel,
  featureId: string | undefined,
  exchange: ExchangeInput | undefined,
): CardModel {
  if (featureId !== "cursor.reverse-wrap" || !model.expected) return model
  const example = model.expected.code === "ESC [ 1;61 R" || model.expected.codeNote?.startsWith("For example") === true
  if (!example) return model
  const wrote = (exchange?.events ?? [])
    .map((event) => (event.kind === "write" && typeof event.sequence === "string" ? event.sequence : ""))
    .filter((sequence) => /^[\x20-\x7e]+$/.test(sequence))
    .map((sequence) => sequence.length - 1)
  const cols = Math.max(0, ...wrote)
  if (cols < 2) return model
  const { code: _code, fullCode: _fullCode, codeNote: _codeNote, ...plain } = model.expected
  return { ...model, expected: { ...plain, code: "ESC [ 1;" + cols + " R" } }
}

/**
 * E6 (@cpo/term, repairs-1225-3, 25 Dec): a mode question answered "permanently reset" (Ps 4) or "unknown mode"
 * (Ps 0) says the terminal cannot turn that mode on, and the card still printed the passing reply beside an Expected
 * that claimed the mode "is on" — for the pixel mouse, a sentence about pixels this run never measured. Any answer
 * from 1 to 4 proves the mode can be turned on, so the Expected says that and carries no code line.
 */
const MODE_QUESTION_NEEDED: readonly string[] = [
  "extensions.osc5522-clipboard",
  "input.pixel-mouse",
  "input.urxvt-mouse",
  "input.x10-mouse",
  "modes.color-scheme-reporting",
  "modes.deccolm",
  "modes.decsclm",
  "modes.utf8-mouse-1005",
]

export function modeQuestionSaysWhatItNeeded(model: CardModel, featureId: string | undefined): CardModel {
  if (featureId === undefined || !MODE_QUESTION_NEEDED.includes(featureId)) return model
  if (model.verdict?.tone !== "no" || model.received?.modeValue === undefined || !model.expected) return model
  const { code: _code, fullCode: _fullCode, codeNote: _codeNote, ...plain } = model.expected
  // What has to come back differs by test: an app says "on" (1 or 3) after the command, a library has to say off, on and
  // off again. Only the clipboard question is about knowing the mode (1 to 3). So the column names the number for "on"
  // and no list of numbers that pass (page review of Dec 28, #45888).
  const known = featureId === "extensions.osc5522-clipboard" && String(model.received.modeValue) !== "4"
  const expected = known
    ? { ...plain, codeNote: "1, 2 or 3 = known mode" }
    : { ...plain, words: "The mode can be turned on", codeNote: "1 = on" }
  // F10 (@cpo/term, repairs-1225-3): Ps 4 is "permanently reset" — xterm-js `0cf2ede2` answered `?1005;4$y`, the mode
  // cannot be turned on at all, and the card said the library "doesn't know" a mode it had just answered for. The strip
  // carries the reply and the sentence says the mode is always off.
  if (String(model.received.modeValue) === "4") {
    const named = MODE_QUESTION_ALWAYS_OFF[featureId]
    if (named !== undefined) {
      const said = `${named.name} is always off`
      const { codeNote: _note, ...answer } = model.received
      return {
        ...model,
        expected,
        received: { ...answer, code: `ESC [ ?${named.mode};4 $ y`, words: said },
        verdict: { tone: "no", text: `${said}.` },
        closing: `${said}.`,
      }
    }
  }
  return { ...model, expected }
}

const MODE_QUESTION_ALWAYS_OFF: Readonly<Record<string, { name: string; mode: number }>> = {
  "input.pixel-mouse": { name: "Pixel mouse mode (mode 1016)", mode: 1016 },
  "modes.utf8-mouse-1005": { name: "UTF-8 mouse mode (mode 1005)", mode: 1005 },
}

/**
 * E4 (@cpo/term, repairs-1225-3, 25 Dec): the kitty-graphics transmit run asks whether the terminal takes images
 * (i=31, a=q), and the card printed the reply to an image it never sent (i=1;OK) as the Expected. The step and its
 * mark stand where the run asked; the Expected names the reply to that question, i=31;OK.
 */
export function imageQueryExpectedHasNoReplyCode(model: CardModel, featureId: string | undefined): CardModel {
  if (featureId !== "extensions.kitty-graphics.transmit" || !model.expected) return model
  const asked = model.steps.some((step) => {
    const sent = step.fullCode ?? step.code
    return sent.includes("i=31") && sent.includes("a=q")
  })
  const reply = model.expected.fullCode ?? model.expected.code ?? ""
  if (!asked || !reply.includes("i=1;OK")) return model
  // The reply that answers this run's own question keeps the question's id: Kitty answers a=q for i=31 with i=31;OK.
  const { code: _code, fullCode: _fullCode, ...plain } = model.expected
  return { ...model, expected: { ...plain, code: reply.replace("i=1;OK", "i=31;OK") } }
}

/**
 * E7 (@cpo/term, repairs-1225-3, 25 Dec): the mouse cards printed Kitty's or Ghostty's example coordinates, and a run
 * whose click was never reported drew our own test key back as the Actual. The Expected is the click this run made in
 * its own control read, in the format that test asks for, and a click the run saw no report for says exactly that.
 */
const CLICK_FORMAT: Readonly<Record<string, "sgr" | "urxvt" | "x10">> = {
  "input.kitty-click-events": "sgr",
  "input.urxvt-mouse": "urxvt",
  "input.x10-mouse": "x10",
}

function clickExpectedCode(form: "sgr" | "urxvt" | "x10", x: number, y: number): string {
  if (form === "sgr") return "ESC [<0;" + x + ";" + y + "M"
  if (form === "urxvt") return "ESC [ 32;" + x + ";" + y + " M"
  return formatControlBytes("\x1b[M" + String.fromCharCode(32, 32 + x, 32 + y)) || "ESC [ M"
}

export function mouseClickNamesItsOwnClick(
  model: CardModel,
  featureId: string | undefined,
  observed: string | undefined,
): CardModel {
  const form = featureId === undefined ? undefined : CLICK_FORMAT[featureId]
  if (!form || typeof observed !== "string" || !model.expected) return model
  let record: { control?: unknown; report?: unknown; pointer?: { x?: unknown; y?: unknown } }
  try {
    record = JSON.parse(observed) as typeof record
  } catch {
    return model
  }
  const control = typeof record.control === "string" ? /<(\d+);(\d+);(\d+)M/.exec(record.control) : null
  const x = Number(control?.[2] ?? record.pointer?.x)
  const y = Number(control?.[3] ?? record.pointer?.y)
  const example = model.expected.codeNote?.startsWith("For example") === true
  const said = "report" in record && record.report === null
  if (!example && !said) return model
  if (example && (!Number.isSafeInteger(x) || !Number.isSafeInteger(y) || x < 1 || y < 1)) return model
  const { code: _code, fullCode: _fullCode, codeNote: _codeNote, ...plain } = model.expected
  return {
    ...model,
    expected: example ? { ...plain, code: clickExpectedCode(form, x, y) } : model.expected,
    ...(said
      ? {
          received: {
            words: "The click isn’t reported",
            codeMuted: "nothing" as const,
            nothingArrived: true as const,
            notReported: true as const,
          },
        }
      : {}),
  }
}

/** The E items of repairs-1225-3 that read the stored run rather than the card: applied last, in one place. */
function storedRunSaysWhatItMeasured(model: CardModel, input: BuildCardInput): CardModel {
  return osc5522ClipboardSaysWhatItHeld(
    modeQuestionSaysWhatItNeeded(
      mouseClickNamesItsOwnClick(
        imageQueryExpectedHasNoReplyCode(
          reverseWrapNamesItsWidth(model, input.featureId, input.exchange),
          input.featureId,
        ),
        input.featureId,
        input.exchange?.assertions?.[0]?.observed,
      ),
      input.featureId,
    ),
    input,
  )
}

function osc5522EnosysReply(exchange: ExchangeInput | undefined): "read" | "write" | undefined {
  const queries = exchange?.events?.length
    ? exchange.events.filter((event) => event.kind === "query")
    : (exchange?.queries ?? [])
  for (const query of queries) {
    const reply = query.match?.[0] ?? ""
    if (/\x1b\]5522;type=read:status=ENOSYS\x1b\\/.test(reply)) return "read"
    if (/\x1b\]5522;type=write:status=ENOSYS\x1b\\/.test(reply)) return "write"
  }
  return undefined
}

/**
 * #48560 slice (c): the OSC 5522 clipboard effect writes a nonce through OSC 5522 and reads it back through
 * OSC 5522 and OSC 52. The shared mode wording describes the recognition check and the generic clipboard row
 * repeats the read steps, so this card says what the clipboard held. Recognition cards are left untouched.
 */
function osc5522ClipboardSaysWhatItHeld(model: CardModel, input: BuildCardInput): CardModel {
  if (input.featureId !== "extensions.osc5522-clipboard") return model
  if (input.subjectKind === "lib") return osc5522LibrarySaysWhatItHeld(model, input)
  if (input.assertionType !== "clipboard") return model
  if (!model.measured || !model.verdict) return model
  const ok = model.verdict.tone === "ok"
  const enosys = ok ? undefined : osc5522EnosysReply(input.exchange)
  const nonce = ok ? (input.clipboardRead ?? decodeOsc5522NonceFromWrites(input.exchange?.writes ?? [])) : undefined
  const { code: _code, fullCode: _fullCode, codeNote: _codeNote, ...expectedPlain } = model.expected ?? {}
  const expected: CardExpectedRow = { ...expectedPlain, words: "The clipboard holds the test text" }
  const received: CardReceivedRow = ok
    ? nonce
      ? {
          words: "The clipboard holds the test text",
          value: `Clipboard: ${formatShortNonce(nonce)}`,
          ownSentence: true,
        }
      : { words: "The clipboard holds the test text", ownSentence: true }
    : enosys !== undefined
      ? { words: "The terminal can’t be asked for it through OSC 5522" }
      : { words: "The clipboard doesn’t hold the test text" }
  const text = ok
    ? "The terminal answered with the text."
    : enosys !== undefined
      ? `The terminal answered the OSC 5522 ${enosys} with ENOSYS.`
      : "The clipboard doesn’t hold the test text."
  const kept = model.steps.filter(
    (step, index) =>
      !(index === model.steps.length - 1 && step.setup === true && !step.code && step.words === "Read the clipboard"),
  )
  const readStep =
    enosys === "read" ? kept.findIndex((step) => step.words === "Ask to read the clipboard (OSC 5522)") : -1
  const failStep = kept.findIndex((step) => step.result === "fail")
  const steps =
    readStep >= 0 && failStep >= 0 && failStep !== readStep
      ? kept.map((step, index) => {
          if (index === readStep) return { ...step, result: "fail" as const }
          if (index !== failStep) return step
          const { result: _result, ...rest } = step
          return rest
        })
      : kept
  return {
    ...model,
    steps,
    expected,
    received,
    verdict: { tone: model.verdict.tone, text },
    closing: text,
    topLine: ok
      ? "The clipboard holds the test text"
      : enosys !== undefined
        ? "The terminal can’t be asked for it through OSC 5522"
        : "The clipboard doesn’t hold the test text",
  }
}

/** A library's own clipboard, read after two writes with different texts (#34529); not the answer about mode 5522. */
function osc5522LibrarySaysWhatItHeld(model: CardModel, input: BuildCardInput): CardModel {
  const text = decodeOsc5522NonceFromWrites([...(input.exchange?.writes ?? [])].reverse())
  const held = input.exchange?.assertions?.some((entry) => entry.kind === "positive" && entry.observed === text)
  if (model.verdict?.tone !== "ok" || !model.received || text === undefined || !held) return model
  const words = "The library’s clipboard holds the test text"
  const last = model.steps.findLastIndex((step) => step.code !== undefined)
  return {
    ...model,
    steps: model.steps.map(({ result: _result, ...step }, index) => ({
      ...step,
      ...(index === last && { result: "pass" as const }),
    })),
    expected: { words },
    received: { words, value: `Clipboard: ${formatShortNonce(text)}`, ownSentence: true },
    verdict: { tone: "ok", text: `${words}.` },
    closing: `${words}.`,
    topLine: words,
  }
}

/**
 * H7 (repairs-1225-4): the X10 run first proves that a click arrives, turns that off, sends the tested ESC [ ?9 h and
 * clicks again. The card listed the first half only, so the command under test was nowhere on it.
 */
export function x10MouseShowsItsCommand(
  model: CardModel,
  featureId: string,
  events: readonly { readonly kind?: string; readonly sequence?: string; readonly match?: readonly string[] }[] = [],
): CardModel {
  if (featureId !== "input.x10-mouse" || model.verdict?.tone !== "no") return model
  if (model.steps.some((step) => /\?9 h/.test(step.code))) return model
  const off = events.findIndex((event) => event.kind === "write" && event.sequence === "\x1b[?1000l\x1b[?1006l")
  const on = events.findIndex((event) => event.kind === "write" && event.sequence === "\x1b[?9h")
  const proved = events.slice(0, off).some((event) => /^\x1b\[<\d+;\d+;\d+M$/.test(event.match?.[0] ?? ""))
  const click = model.steps.findLastIndex((step) => step.result === "fail")
  if (off < 0 || on < off || !proved || click < 0) return model
  const added: Omit<CardStepRow, "num">[] = [
    { code: "", words: "Mouse click, injected by the OS", note: "It was reported, so clicks arrive", result: "pass" },
    { code: "ESC [ ?1000 l ESC [ ?1006 l", words: "Turn both off again" },
    { code: "ESC [ ?9 h", words: "Turn on X10 mouse mode", underTest: true },
  ]
  const steps = [...model.steps.slice(0, click), ...added, ...model.steps.slice(click)]
  return { ...model, steps: steps.map((step, index) => ({ ...step, num: index + 1 })) }
}

const ONLY_LONG_REPORTS = "Long reports move the cursor, short ones don’t"

/**
 * GNU Screen 5.0.3 prints program reports of 2,000 characters and more, and swallows those of 10 to 158. "Something
 * appears on the screen" sounded as if every status report did (page review of Dec 26, #45888). Read from the cursor
 * after each report: at 1;1 nothing was printed.
 */
export function onlyLongReportsPrint(
  model: CardModel,
  featureId: string,
  events: readonly {
    readonly kind?: string
    readonly sequence?: string
    readonly match?: readonly string[] | null
  }[] = [],
): CardModel {
  if (!/^extensions\.osc7(?:501|577)-silent$/.test(featureId) || model.verdict?.tone !== "no" || !model.received) {
    return model
  }
  const reports = events.flatMap((event, index) => {
    const at = event.sequence?.startsWith("\x1b]7") ? events[index + 1]?.match?.[0] : undefined
    if (!at || !/^\x1b\[\d+;\d+R$/.test(at)) return []
    return [{ length: event.sequence!.length, printed: at !== "\x1b[1;1R" }]
  })
  const printed = reports.filter((one) => one.printed).map((one) => one.length)
  const silent = reports.filter((one) => !one.printed).map((one) => one.length)
  if (!printed.length || !silent.length || Math.min(...printed) <= Math.max(...silent)) return model
  const received = { ...model.received, words: ONLY_LONG_REPORTS }
  return {
    ...model,
    received,
    verdict: { tone: "no", text: `${ONLY_LONG_REPORTS}.` },
    closing: `${ONLY_LONG_REPORTS}.`,
  }
}

/** What a passed Kitty-keyboard test saw when the card shows the key that arrived, not the terminal's flags answer. */
const KITTY_KEY_ARRIVED: Readonly<Record<string, string>> = {
  "extensions.kitty-keyboard": "Ctrl+I arrives as its own code, not as a tab",
  "extensions.kitty-keyboard.disambiguate": "Ctrl+I arrives as its own code, not as a tab",
  "extensions.kitty-keyboard.report-events": "The key press and its release both arrive",
  "extensions.kitty-keyboard.report-alternate": "The key arrives together with its shifted form",
  "extensions.kitty-keyboard.report-all-keys": "The letter “a” arrives as its own code",
  "extensions.kitty-keyboard.report-text": "The letter “a” arrives together with its text",
}

export function kittyKeyArrived(
  model: CardModel,
  featureId: string,
  subjectKind?: string,
  assertionType?: string,
  parserState?: unknown,
): CardModel {
  const code = model.received?.code ?? ""
  const ps =
    parserState !== null && typeof parserState === "object" && !Array.isArray(parserState)
      ? (parserState as { key?: unknown; report?: unknown })
      : undefined
  const libEncoded = subjectKind === "lib" && assertionType === "input_bytes"
  const isEscape =
    /^ESC \[ 27(?:;1)? u/.test(code) ||
    (libEncoded && (ps?.key === "escape" || (typeof ps?.report === "string" && /^\x1b\[27(?:;1)?u/.test(ps.report))))
  // Since Dec 30 flag 1 is shown with Escape; older runs pressed Ctrl+I (#34529).
  const said =
    isEscape && /keyboard(?:\.disambiguate)?$/.test(featureId)
      ? "Escape arrives as its own code, not as a single byte"
      : KITTY_KEY_ARRIVED[featureId]
  if (!said || model.verdict?.tone !== "ok" || !model.expected || !model.received) return model
  if (!libEncoded && !/^ESC \[ \d[\d:;]* u/.test(code)) return model
  return {
    ...model,
    expected: { ...model.expected, words: said },
    received: { ...model.received, words: said },
    verdict: { ...model.verdict, text: `${said}.` },
    closing: `${said}.`,
    ...(model.topLine !== undefined ? { topLine: said } : {}),
  }
}

/** The mode-state test passes on mode 7 or, when that stays silent, on mode 2026: a passed card names the one it got. */
export function modeStateNamesItsMode(model: CardModel, featureId: string): CardModel {
  if (featureId !== "device.decrpm" || model.verdict?.tone !== "ok" || !model.expected || !model.received) return model
  if (!/^ESC \[ \?2026;[1-4] \$ y$/.test(model.received.code ?? "")) return model
  const said = model.received.words.replace(/that mode 7 is on/, "with the state of mode 2026")
  return {
    ...model,
    expected: { ...model.expected, words: said },
    received: { ...model.received, words: said },
    verdict: { ...model.verdict, text: `${said}.` },
    closing: `${said}.`,
  }
}

/** Moves the failed mark to the last step whose code matches; without such a step the marks stay. */
const PRINTS = " and print text"
const withoutPrint = (words: string) => (words.endsWith(PRINTS) ? words.slice(0, -PRINTS.length) : words)

function markLastStep(steps: readonly CardStepRow[], command: RegExp): readonly CardStepRow[] {
  return moveMark(steps, command, "fail")
}

/** Puts the card's one mark on the last step that matches, or on the first one after `after`. */
function moveMark(
  steps: readonly CardStepRow[],
  command: RegExp,
  mark: "pass" | "fail",
  after?: RegExp,
): readonly CardStepRow[] {
  const fits = (step: CardStepRow) => step.note === undefined && command.test(step.code)
  const from = after ? steps.findIndex((step) => after.test(step.code)) : 0
  const to = after ? steps.findIndex((step, index) => index >= from && fits(step)) : steps.findLastIndex(fits)
  if (from < 0 || to < 0) return steps
  return steps.map((step, index) => {
    const { result, setup, ...row } = step
    if (index === to) return { ...row, underTest: true, result: mark }
    return result === mark ? { ...row, ...(setup ? { setup } : {}) } : step
  })
}

/**
 * Where a test's effect shows, when that isn't the command under test itself: "The middle q becomes a line" can only be
 * seen once the q is printed (#45920). Expected and Actual stand under that step; the ✕ stays on the command.
 * `path` lists the steps to pass, one after another, and its last match is the place. It starts after the judged step,
 * or at the top with `fromTop`, for a test that sends its command once more after the check. The first path that matches
 * whole counts; when none does, Expected and Actual stay under the judged step.
 */
interface EffectPath {
  readonly fromTop?: true
  readonly path: readonly RegExp[]
}

const PRINTED: readonly EffectPath[] = [{ path: [/^Print text/] }]
const SECOND_LETTER: readonly EffectPath[] = [{ fromTop: true, path: [/^Print text Y$/] }]

export const EFFECT_SHOWS_AT: Readonly<Record<string, readonly EffectPath[]>> = {
  "charsets.dec-line-drawing": PRINTED,
  "charsets.dec-special": PRINTED,
  "charsets.g0-g1-switching": [{ path: [/^Switch to G1 charset/, /^Print text/] }],
  "cursor.cup-scroll-region": [{ path: [/^Move to 1;1$/, /^Print text/] }, { path: [/^Move to 1;1$/] }],
  "cursor.reverse-wrap": [{ path: [/backspaces?$/i] }],
  "device.xtwinops-22": [{ path: [/^Restore window title/] }],
  "editing.decsace": [{ path: [/^Set inverse/] }],
  "extensions.kitty-graphics.animation": [{ fromTop: true, path: [/^Start the animation/] }],
  "extensions.kitty-graphics.unicode-placeholders": [
    { fromTop: true, path: [/^Send (?:and show|a test image for placeholder)/, /^Send the rest of the image/] },
  ],
  "extensions.kitty-graphics": [{ fromTop: true, path: [/^Ask whether the terminal takes images/] }],
  "extensions.osc104-reset-palette": [
    { fromTop: true, path: [/^Set palette color/, /^Reset the palette color/, /^Print text XX$/] },
    { path: [/^Print text F$/] },
  ],
  "extensions.osc110-reset-fg": [
    { fromTop: true, path: [/^Set text color/, /^Reset the text color/, /^Print text XX$/] },
  ],
  "extensions.osc30001-color-stack-push": [{ path: [/^Pop color stack/, /^Ask for the text color/] }],
  "extensions.osc30101-color-stack-pop": [{ path: [/^Ask for the text color/] }],
  "extensions.osc5-special-color": PRINTED,
  "extensions.osc52-write": [{ path: [/^Read the clipboard/] }],
  "extensions.osc5522-clipboard": [{ path: [/^Ask to read the clipboard/] }],
  "extensions.osc8": PRINTED,
  "extensions.truecolor": [...SECOND_LETTER, ...PRINTED],
  "input.pixel-mouse": [{ path: [/^Ask: do you know mode 1016/] }],
  "input.urxvt-mouse": [{ path: [/^Ask: do you know mode 1015/] }],
  "input.x10-mouse": [{ path: [/^Mouse click/] }],
  "modes.auto-wrap": [{ path: [/^Print text X/] }],
  "modes.altscreen-1047": [{ fromTop: true, path: [/^Turn off alternate screen/, /^Turn on legacy alternate screen/] }],
  "modes.deccolm": [
    { path: [/^Ask for the size/] },
    { fromTop: true, path: [/^Turn on 132-column mode/, /^Print text/] },
    ...PRINTED,
  ],
  "modes.insert-replace": PRINTED,
  "modes.origin": PRINTED,
  "modes.xtpopcolors": PRINTED,
  "modes.xtpopsgr": PRINTED,
  "modes.xtpushcolors": PRINTED,
  "modes.xtpushsgr": PRINTED,
  "modes.xtrestore": PRINTED,
  "modes.xtsave": PRINTED,
  "scrollback.decstbm": [{ path: [/^New line/] }],
  "scrollback.decstbm-reset": [{ path: [/^Scroll (?:up|down one row \(reverse index)/] }],
  "scrollback.set-region": [{ path: [/^New line/] }],
  "scrollback.viewport-hold-output": [{ path: [/^Print the line/] }],
  "sgr.bg.256": SECOND_LETTER,
  "sgr.bg.truecolor": SECOND_LETTER,
  "sgr.faint": [{ path: [/^Ask for the current text style/] }],
  "sgr.fg.256": SECOND_LETTER,
  "sgr.fg.truecolor": SECOND_LETTER,
  "sgr.hidden": PRINTED,
  "sgr.selective-reset.bold": PRINTED,
  "sgr.selective-reset.inverse": PRINTED,
  "sgr.selective-reset.underline": PRINTED,
  "sgr.underline.color": [{ fromTop: true, path: [/^Print text X$/] }],
  "sgr.underline-color-indexed": SECOND_LETTER,
  "sgr.underline-color-rgb": [{ fromTop: true, path: [/^Print text X$/] }],
  "sgr.underline.curly": PRINTED,
  "sgr.underline.dashed": PRINTED,
  "sgr.underline.dotted": PRINTED,
  "sgr.underline.double": PRINTED,
  "text.hts": [{ path: [/^Tab$/] }],
  "text.tab": [{ path: [/^Tab$/] }],
  "text.tbc": [{ fromTop: true, path: [/^Clear all tab stops/, /^Clear all tab stops/, /^Tab$/] }],
}

/** The step the card judges: the ✕, else the command under test with its ✓, else the last command under test. */
export function judgedStepIndex(steps: readonly CardStepRow[]): number {
  const failed = steps.findIndex((step) => step.result === "fail")
  if (failed >= 0) return failed
  const passed = steps.findIndex((step) => step.underTest && step.result)
  if (passed >= 0) return passed
  const sent = steps.findLastIndex((step) => step.underTest)
  // An answer can't prove a command sent after it: then the answered question carries the card.
  const answered = steps.findIndex((step) => step.result === "pass" && /^Ask\b/.test(step.words))
  if (answered >= 0 && (sent < 0 || sent > answered)) return answered
  return sent >= 0 ? sent : steps.length - 1
}

/**
 * The step Expected and Actual stand under: where the effect shows, else the judged step. `said` is what they say: a
 * sentence about a letter ("Cell “X” has bold") can't stand above the step that prints it, right after the command.
 */
export function effectStepIndex(
  featureId: string,
  steps: readonly CardStepRow[],
  judged: number,
  byReply = false,
  said = "",
  reply = "",
): number {
  const shows = stepOfTheEffect(featureId, steps, judged, byReply)
  const next = steps[shows + 1]
  if (!steps[shows]) return shows
  if (steps[shows].words.startsWith("Ask")) {
    // The card names both answers, so it stands under the second question.
    const again = shows + 2
    return said.includes("after resetting it") && steps[again]?.words === steps[shows].words ? again : shows
  }
  const read = questionThatSaysIt(steps, shows, said, reply)
  if (read !== undefined) return read
  if (!next) return shows
  const printed = next.words === "Print text" ? next.code : /^Print “([^”]+)”/.exec(next.words)?.[1]
  if (!printed) return shows
  const named = said.includes(`“${printed}”`) || (/^[A-Z]$/.test(printed) && said.split(/[^A-Za-z]+/).includes(printed))
  return named ? shows + 1 : shows
}

/**
 * The first step that stays in sight: the judged one, or further up when the card names two cells ("Cell X: #00ff80;
 * cell Y: #1161c9"). With the color of X folded away, that cell reads as if it had the wrong color.
 */
export function firstStepInSight(steps: readonly CardStepRow[], judged: number, said: string): number {
  if (steps[judged]?.words === "Click the link with Ctrl held") {
    const startLink = steps.findLastIndex((step, i) => i < judged && step.words === "Start hyperlink")
    if (startLink > 0 && judged - startLink <= 4) return startLink
  }
  // What a restore brings back stands in the steps before the save: without them nobody can repeat the test.
  if (/^(?:Pop|Restore) /.test(steps[judged]?.words ?? "")) {
    const saved = steps.findLastIndex((step, i) => i < judged && /^(?:Push|Save) /.test(step.words))
    if (saved > 0 && judged - saved < 8) return saved - 1
  }
  const first = /\bcell X: .*; cell Y: /i.test(said)
    ? steps.findLastIndex((step, i) => i < judged && step.words === "Print text" && step.code === "X")
    : -1
  return first > 0 ? first - 1 : judged
}

/**
 * What a question brought back can't stand above that question: "It knows mode 1004: on after setting it", the color after the
 * reset, a cursor report. The question is the step beside the effect; undefined when the card says nothing it read there.
 */
function questionThatSaysIt(
  steps: readonly CardStepRow[],
  at: number,
  said: string,
  reply: string,
): number | undefined {
  const asks = (i: number, words: string) => steps[i]?.words.startsWith(words) === true
  const mode = /\bmode (\d+)\b/i.exec(said)?.[1]
  if (mode !== undefined) {
    const question = `Ask: do you know mode ${mode}?`
    // Asked again after it was switched off, and the card names both answers.
    if (asks(at + 1, question)) return said.includes("after resetting it") && asks(at + 3, question) ? at + 3 : at + 1
    if (steps[at]!.words.startsWith("Turn off") && asks(at - 1, question)) return at - 1
  }
  // The answer after the reset; a library that answers nothing before a color is set answers nothing again.
  if (
    /after the reset rgb:|restored “rgb:|The original color is back|It reports the (?:original|saved) color again/.test(
      said,
    ) &&
    asks(at + 1, "Ask for the")
  ) {
    return at + 1
  }
  if (/after the reset rgb:/.test(said) && asks(at + 1, "Ask for a palette color")) return at + 1
  // "Stored 37%, then 73%, then no progress": below the command that ended it.
  if (said.includes("then no progress")) {
    const ended = steps.findIndex((step, i) => i > at && step.code?.startsWith("ESC ]9;4;0 ") === true)
    if (ended >= 0) return ended
  }
  if (/^ESC \[ \d+;\d+ R$/.test(reply) && asks(at + 1, "Ask where the cursor is")) return at + 1
  return undefined
}

function stepOfTheEffect(featureId: string, steps: readonly CardStepRow[], judged: number, byReply: boolean): number {
  // A question that carries the verdict shows its answer itself.
  if (steps[judged]?.result && steps[judged].words.startsWith("Ask")) return judged
  // A passed card whose only proof is a reply shows it under the question that got it, never above.
  const asked = byReply ? steps.findLastIndex((step) => step.result === "pass" && step.words.startsWith("Ask")) : -1
  if (asked > judged) return asked
  // The wrap tests end with a round while auto-wrap is off, as a comparison: the proof is the read of the round before.
  if (byReply && (featureId === "text.wrap" || featureId === "modes.auto-wrap")) {
    const on = steps.findIndex(
      (step, i) => step.words === "Turn on auto-wrap" && steps[i + 1]?.words.startsWith("Print"),
    )
    if (on >= 0 && steps[on + 2]?.words.startsWith("Ask where the cursor is")) return on + 2
  }
  // A long scroll test prints under the tested speed until it sets the speed back.
  if (featureId === "modes.decsscls" && judged >= 0) {
    const back = steps.findIndex((step, i) => i > judged && step.words.startsWith("Set scroll speed"))
    return back > judged ? back - 1 : judged
  }
  for (const { fromTop, path } of EFFECT_SHOWS_AT[featureId] ?? []) {
    let at = fromTop ? -1 : judged
    for (const step of path) {
      const next = steps.findIndex((row, i) => i > at && step.test(printedStep(row)))
      at = next
      if (next < 0) break
    }
    // Never above a step that carries the ✓ or ✕: the comparison explains that mark.
    if (at >= 0 && !(at < judged && steps[judged]?.result)) return at
  }
  // No step is marked as the one under test, so `judged` is only the last one, often a clean-up such as "Delete the
  // image": the step with the ✓ shows the effect.
  if (judged === steps.length - 1 && !steps[judged]?.underTest && !steps[judged]?.result) {
    const proved = steps.findLastIndex((step) => step.result === "pass" && !step.words.startsWith("Check that"))
    if (proved >= 0) return proved
  }
  return judged
}

/** The page writes "Print text" and puts the letter beside it, as the step's code. */
function printedStep(step: CardStepRow): string {
  return step.words === "Print text" && step.code ? `${step.words} ${step.code}` : step.words
}

/** All the page holds of a run for one card: its words, a library's stored state, and which checks failed. */
function storedWords(input: BuildCardInput, joined: string): string {
  const failed = (input.exchange?.assertions ?? []).filter((one) => one.kind === "negative")
  return [joined, JSON.stringify(input.parserState ?? null), ...failed.map((one) => `failed: ${one.expected}`)].join(
    "\n",
  )
}

/**
 * The reverse-wrap test ends with the same backspaces while the mode is off, as a comparison. A passed card is proved
 * by the read before that, where the cursor went up to the end of the first row.
 */
function reverseWrapShowsTheWrap(model: CardModel, featureId: string): CardModel {
  if (featureId !== "cursor.reverse-wrap" || model.verdict?.tone !== "ok" || !model.received) return model
  const last = model.steps.findLastIndex((step) => step.result === "pass" && step.words.startsWith("Ask"))
  const off = model.steps.findIndex((step) => step.words === "Turn off reverse wrap")
  const wrapped = model.steps.findLastIndex((step, i) => i < off && / → “At 1;\d+”$/.test(step.words))
  if (last < off || wrapped < 0 || model.received.cursor === undefined) return model
  const at = Number(/ → “At 1;(\d+)”$/.exec(model.steps[wrapped]!.words)![1])
  const compared = `${model.steps[last]!.words} → “At ${model.received.cursor.row};${model.received.cursor.column}”`
  const code = `ESC [ 1;${at} R`
  return {
    ...model,
    ...(model.expected && { expected: { ...model.expected, ...(model.expected.code && { code }) } }),
    received: { ...model.received, code, codeNote: `Cursor in row 1, column ${at}`, cursor: { row: 1, column: at } },
    steps: model.steps.map((step, i) => {
      if (i === wrapped) return { ...step, words: step.words.split(" → ")[0]!, result: "pass" as const }
      if (i !== last) return step
      const { result: _result, ...plain } = step
      return { ...plain, words: compared }
    }),
  }
}

/**
 * Since #34529 the reverse-wrap test repeats its two reads over a real line break, because iTerm2 goes back over a line
 * it wrapped itself in both modes. Its answers and the card's position questions come in the same order, so the card
 * marks the question that decided. Its sentence is in run-sentences.ts. A library's run reads the cursor directly and
 * asks no questions (its record has no `measured` list), so there the mark stands on the backspaces that decided.
 */
export function reverseWrapMarksWhatDecided(
  model: CardModel,
  featureId: string,
  observed: string | undefined,
): CardModel {
  const tone = model.verdict?.tone
  if (featureId !== "cursor.reverse-wrap" || (tone !== "ok" && tone !== "no") || !model.received) return model
  if (!observed?.startsWith("{") || !observed.includes('"hardRows"')) return model
  const { measured, decidedBy, held } = JSON.parse(observed) as {
    measured?: ReadonlyArray<{ step: string; report: { row: number; col: number } | null }>
    decidedBy?: string
    held?: { row: number }
  }
  if (!measured) {
    // In this order: the wrapped line with the mode on, then off, the line break with it on, then off.
    const backs = model.steps.flatMap((step, i) => (/^BS/.test(step.code) ? [i] : []))
    if (backs.length !== 4) return model
    const decided = backs[tone === "ok" ? (decidedBy === "line break" ? 2 : 0) : held?.row === 0 ? 1 : 0]
    return {
      ...model,
      steps: model.steps.map(({ result: _result, ...step }, i) =>
        i === decided ? { ...step, result: tone === "ok" ? ("pass" as const) : ("fail" as const) } : step,
      ),
    }
  }
  const asks = model.steps.flatMap((step, i) => (step.words.startsWith("Ask where the cursor is") ? [i] : []))
  if (asks.length !== measured.length) return model
  const overBreak = tone === "ok" && decidedBy === "line break"
  const heldAt = measured.find((read) => read.step === "held")?.report
  const name = overBreak ? "hard-reverted" : tone === "no" && heldAt?.row === 1 ? "held" : "reverted"
  const decided = measured.findIndex((read) => read.step === name)
  const at = measured[decided]?.report
  if (!at) return model
  const code = `ESC [ ${at.row};${at.col} R`
  return {
    ...model,
    ...(tone === "ok" && model.expected && { expected: { ...model.expected, code } }),
    received: {
      ...model.received,
      code,
      codeNote: `Cursor in row ${at.row}, column ${at.col}`,
      cursor: { row: at.row, column: at.col },
    },
    steps: model.steps.map((step, i) => {
      const nth = asks.indexOf(i)
      if (nth < 0) return step
      const { result: _result, ...plain } = step
      const asked = step.words.split(" → ")[0]!
      if (nth === decided)
        return { ...plain, words: asked, result: tone === "ok" ? ("pass" as const) : ("fail" as const) }
      const read = measured[nth]!.report
      return { ...plain, words: read ? `${asked} → “At ${read.row};${read.col}”` : asked }
    }),
  }
}

/** `rgb:12/34/56` and `rgb:1212/3434/5656` name the same color. */
const longColor = (color: string): string =>
  color.replace(/[0-9a-f]+(?=\/|$)/gi, (part) => (part.length === 2 ? part + part : part)).toLowerCase()

/** What makes a passed color reply the right one: the same color was there before the change, or was set to be saved. */
function colorCameBack(events: readonly TraceEvent[], reply: string): string | undefined {
  const color = /rgb:[0-9a-f/]+/i.exec(reply)?.[0]
  if (color === undefined) return undefined
  let now: string | undefined
  let saved: string | undefined
  const read: string[] = []
  for (const event of events) {
    for (const [, set, push] of (event.sequence ?? "").matchAll(/\]10;(rgb:[0-9a-f/]+)|\](30001)/gi)) {
      if (set) now = longColor(set)
      if (push) saved = now
    }
    const answer = event.kind === "query" ? /rgb:[0-9a-f/]+/i.exec(event.match?.[0] ?? "")?.[0] : undefined
    if (answer === undefined) continue
    read.push(longColor(answer))
    if (saved !== undefined && longColor(answer) === longColor(color) && saved === longColor(color))
      return "The color that was set before the push"
  }
  const first = read.indexOf(longColor(color))
  const changed = read.findIndex((one, i) => i > first && one !== longColor(color))
  return first >= 0 && changed > first && read.lastIndexOf(longColor(color)) > changed
    ? "The same color as before the change"
    : undefined
}

/** What makes a passed cursor place the right one, from what the test sent and read before it. */
function placeIsRight(
  events: readonly TraceEvent[],
  featureId: string,
  at: { readonly row: number; readonly column: number },
): string | undefined {
  const sent = events.map((event) => event.sequence ?? "").join("")
  const read = events.flatMap((event) => {
    const place = /^\x1b\[(\d+);(\d+)R$/.exec(event.match?.[0] ?? "")
    return place ? [{ row: Number(place[1]), column: Number(place[2]) }] : []
  })
  if (featureId === "text.hts" || featureId === "text.tab")
    return sent.includes(`\x1b[1;${at.column}H\x1bH`) ? "where the stop was set" : undefined
  if (featureId === "text.tbc") {
    const stops = [...new Set(read.map((one) => one.column))].filter((column) => column > 1 && column < at.column)
    return stops.length === 3 ? `past the old stops ${stops[0]}, ${stops[1]} and ${stops[2]}` : undefined
  }
  if (featureId === "unicode.tab-stops")
    return sent.includes(`\x1b[1;${at.column - 1}H\x1bH`) ? "right after the B on the stop" : undefined
  if (featureId === "cursor.save-restore" || featureId === "modes.altscreen-1048") {
    const same = (one: { row: number; column: number }): boolean => one.row === at.row && one.column === at.column
    const moved = read.findIndex((one) => !same(one))
    return read.slice(0, Math.max(0, moved)).some(same) ? "where it was saved" : undefined
  }
  if (/^cursor\.move\.(?:back|down|forward|up)$/.test(featureId)) {
    const before = read.at(-2)
    const last = read.at(-1)
    if (!before || last?.row !== at.row || last.column !== at.column) return undefined
    return before.row === at.row ? `before in column ${before.column}` : `before in row ${before.row}`
  }
  if (featureId === "extensions.osc66-text-sizing") {
    const before = read.at(-2)
    return before?.row === at.row && before.column === at.column - 2 ? `before in column ${before.column}` : undefined
  }
  if (featureId === "cursor.reverse-wrap")
    return events.some((event) => event.sequence === `${"A".repeat(at.column)}B`)
      ? "the last one of the row"
      : undefined
  return undefined
}

/** The click read while mode 1005 is on: the test's last click comes with the mode off, as a comparison. */
function utf8ClickShowsItsBytes(model: CardModel, featureId: string, events: readonly TraceEvent[]): CardModel {
  if (featureId !== "modes.utf8-mouse-1005" || !model.received?.code?.startsWith("ESC [ M")) return model
  const on = events.findIndex((event) => event.sequence?.includes("\x1b[?1005h"))
  const click = events.find((event, i) => i > on && on >= 0 && event.match?.[0]?.startsWith("\x1b[M"))?.match?.[0]
  const report = click === undefined ? undefined : /^\x1b\[M([^\x1b]{3})/u.exec(click)?.[1]
  if (report === undefined) return model
  const code = formatControlBytes(`\x1b[M${report}`)
  const column = report.charCodeAt(1) - 32
  const codeNote = report.includes("\ufffd")
    ? "The column isn’t valid UTF-8"
    : report.charCodeAt(1) >= 0x80
      ? `Column ${column} came as two bytes`
      : undefined
  const passed = model.verdict?.tone === "ok"
  return {
    ...model,
    ...(passed && model.expected?.code && { expected: { ...model.expected, code } }),
    received: { ...model.received, code, ...(codeNote && { codeNote }) },
  }
}

/** A passed reply can look like any other reply: say what makes it the right one. */
function passedReplySaysWhy(model: CardModel, featureId: string, events: readonly TraceEvent[] = []): CardModel {
  const { received } = model
  if (model.verdict?.tone !== "ok" || !received?.code) return model
  if (/^extensions\.osc(?:104|11\d)-reset|-color-stack-/.test(featureId)) {
    const codeNote = colorCameBack(events, received.code)
    return codeNote ? { ...model, received: { ...received, codeNote } } : model
  }
  if (featureId === "extensions.kitty-keyboard.report-events") {
    const both = events
      .map((event) => /\x1b\[\d+(?:;\d+)?u\x1b\[\d+;\d+:3u/.exec(event.match?.[0] ?? "")?.[0])
      .find((one) => one !== undefined)
    if (both === undefined) return model
    const code = formatControlBytes(both)
    return {
      ...model,
      ...(model.expected?.code && { expected: { ...model.expected, code } }),
      received: { ...received, code, codeNote: "The press, then the release" },
    }
  }
  if (featureId === "modes.deccolm") {
    const widths = events.flatMap((event) => /^\x1b\[8;\d+;(\d+)t$/.exec(event.match?.[0] ?? "")?.[1] ?? [])
    const at = widths.findIndex((width, i) => width === "132" && widths[i - 1] === "80" && widths[i + 1] === "80")
    return at < 0 || !received.code.endsWith(";132 t")
      ? model
      : { ...model, received: { ...received, codeNote: "80 columns before, 132 now, 80 after the switch back" } }
  }
  if (!received.cursor || !received.codeNote) return model
  const why = placeIsRight(events, featureId, received.cursor)
  return why ? { ...model, received: { ...received, codeNote: `${received.codeNote}, ${why}` } } : model
}

/** A test may ask the same thing twice: the step whose question got the printed answer. */
function askedForThisAnswer(steps: readonly CardStepRow[], code: string, events: readonly TraceEvent[]): number {
  const flat = (text: string) => text.replace(/\s+/g, "").replace(/ESC\\$|BEL$/, "")
  const printed = flat(code).replace(/…$/, "")
  const queries = events.filter((event) => event.kind === "query")
  const seen = new Map<string, number>()
  const answers = steps.map((step) => {
    if (!step.code || !/^Ask\b/.test(step.words)) return undefined
    const question = flat(step.code)
    const nth = seen.get(question) ?? 0
    seen.set(question, nth + 1)
    const asked = queries.filter((event) => flat(formatControlBytes(event.sequence ?? "")).startsWith(question))
    return asked[nth]?.match?.[0]
  })
  const got = (i: number) => answers[i] !== undefined && flat(formatControlBytes(answers[i]!)).includes(printed)
  const marked = steps.findIndex((step) => step.underTest && step.result === "pass")
  if (marked < 0 || got(marked)) return -1
  return steps.findIndex((step, i) => step.underTest && got(i))
}

const markOnly = (steps: readonly CardStepRow[], at: number): CardStepRow[] =>
  steps.map((step, i) => {
    if (i === at) return { ...step, underTest: true, result: "pass" as const }
    const { result: _result, ...plain } = step
    return plain
  })

/**
 * A library's test of a pair runs a round for each half: the first restore answers for the restore, the last one for the
 * save (page review of Dec 28: the palette's Pop was marked in the Push round, with another color).
 */
const LIBRARY_RESTORES: Readonly<Record<string, string>> = {
  "extensions.osc30101-color-stack-pop": "Pop color stack",
  "device.xtwinops-23": "Restore window title",
  "modes.xtpopcolors": "Pop palette",
  "modes.xtpopsgr": "Pop text attributes",
  "modes.xtrestore": "Restore mode 7",
}

/** These tests run two rounds. The ✓ belongs to the round whose reading the card shows. */
function marksTheRoundItShows(
  model: CardModel,
  featureId: string,
  kind: string | undefined,
  events: readonly TraceEvent[] = [],
): CardModel {
  if (model.verdict?.tone !== "ok" || !model.received) return model
  const { steps, received } = model
  const column = received.cursor?.column ?? Number(/column (\d+)/.exec(received.value ?? "")?.[1])
  const shown =
    featureId === "text.hts"
      ? steps.findIndex(
          (step, i) => /^Set a tab stop here\b/.test(step.words) && steps[i - 1]?.words === `Move to 1;${column}`,
        )
      : kind === "lib" && featureId in LIBRARY_RESTORES
        ? steps.findIndex((step) => step.words.startsWith(LIBRARY_RESTORES[featureId]!))
        : kind === "lib" && featureId === "modes.altscreen-1047"
          ? steps.findIndex((step) => step.words === "Turn off alternate screen")
          : kind === "lib" && (featureId === "extensions.osc7-cwd" || featureId === "extensions.osc633-p")
            ? steps.findLastIndex((step) => step.underTest && !/^ESC \]7; (?:BEL|ESC \\)$/.test(step.code ?? ""))
            : kind !== "lib" && received.code && !received.codeMuted
              ? askedForThisAnswer(steps, received.code, events)
              : -1
  const marked = steps.findIndex((step) => step.underTest && step.result === "pass")
  if (kind === "lib" && featureId === "unicode.tab-stops") {
    const tab = steps.findIndex((step) => step.words === "Tab")
    return tab < 0 ? model : { ...model, steps: markOnly(steps, tab) }
  }
  if (shown < 0 || marked < 0 || shown === marked) return model
  return {
    ...model,
    steps: steps.map((step, i) => {
      if (i === shown) return { ...step, underTest: true, result: "pass" as const }
      if (i !== marked) return step
      const { result: _result, ...plain } = step
      return plain
    }),
  }
}

/** A green card's mark on the try that decided (decidingTry); XTGETXRES red cards mark their real setting questions. */
function theDecidingTryIsMarked(model: CardModel, featureId: string): CardModel {
  if (featureId === "device.xtgetxres" && model.verdict?.tone === "no") {
    const failed = decidingTry(model.steps, featureId, "fail")
    if (failed.length > 0) {
      return {
        ...model,
        steps: model.steps.map((step, i) => {
          const { result: _result, ...plain } = step
          return failed.includes(i) ? { ...plain, result: "fail" as const } : plain
        }),
      }
    }
  }
  const marked = model.steps.findIndex((step) => step.underTest && step.result === "pass")
  const [at] = marked < 0 ? [] : decidingTry(model.steps, featureId, "pass")
  if (at === undefined || at === marked || model.steps[marked]!.code !== model.steps[at]!.code) return model
  return { ...model, steps: markOnly(model.steps, at) }
}

const STYLE_FIELDS: ReadonlySet<string> = new Set(
  "bg blink bold dim fg inverse italic overline strikethrough underline".split(" "),
)

/**
 * The strip of a library card, from the cells the run stored. A library that stores styled cells records each one as
 * an object with its own `char` (E8, @cpo/term repairs-1225-3), and a test that measures one row may store it as a
 * plain list of letters, which would otherwise be drawn as blank lines.
 */
export function storedScreenText(featureId: string, after: unknown): string | undefined {
  // This one stores the end of row 1 and the start of row 2: side by side they would read as one row.
  if (!Array.isArray(after) || after.length === 0 || featureId === "unicode.wrap-boundary") return undefined
  const letter = (cell: unknown): string => {
    const char = typeof cell === "string" ? cell : (cell as { char?: unknown } | null)?.char
    return typeof char === "string" && char !== "" ? char : " "
  }
  // Plain letters can't show a style: beside "cell “a” has inverse" they would look like a contradiction.
  const styled = (cell: unknown): boolean =>
    typeof cell === "object" &&
    cell !== null &&
    Object.entries(cell).some(([key, value]) => STYLE_FIELDS.has(key) && Boolean(value) && value !== "none")
  if (after.flat().some(styled)) return undefined
  if (!after.some(Array.isArray)) return after.map(letter).join("").trimEnd()
  // Seven rows is the most a test measures (the scroll region ones); DECCRA stores more than the six it compares.
  return after
    .slice(0, featureId === "editing.deccra" ? 6 : 7)
    .map((row) => (Array.isArray(row) ? row.map(letter).join("") : ""))
    .join("\n")
}

/**
 * What a passed picture can't say by itself: which letter moved, or what the cells were before. Each line holds only
 * for a run that sent exactly these letters. `wanted` says the same for the Expected picture of a failed card.
 */
const PASSED_PICTURE_SAYS: Readonly<
  Record<string, { readonly sent: RegExp; readonly says: string; readonly wanted?: string }>
> = {
  "charsets.dec-line-drawing": {
    sent: /\x1b\(0jklmqx\x1b\(B/,
    says: "The “j” at the end was there before, in normal letters",
  },
  "charsets.dec-special": { sent: /\x1b\[2Kqqq\x1b\[2;1H\x1b\[1;2H\x1b\(0q/, says: "The row was “qqq” before" },
  "charsets.g0-g1-switching": {
    sent: /\x1b\[2KAlllZ\x1b\[2;1H\x1b\[1;2H\x1b\(B\x1b\)0l\x0el\x0fl/,
    says: "The row was “AlllZ” before",
  },
  "cursor.cup-scroll-region": {
    sent: /\x1b\[5;15r\x1b\[\?6h\x1b\[1;1H</,
    says: "“<” was sent to 1;1 and stands in row 5, where the region starts",
  },
  "editing.decdc": {
    sent: /ABCDEFGHIJ\x1b\[2;1HIJKLMNOPQR\x1b\[3;1HQRSTUVWXab\x1b\[4;1H\x1b\[2;3H\x1b\[2'~/,
    says: "The rows were “ABCDEFGHIJ”, “IJKLMNOPQR” and “QRSTUVWXab” before",
  },
  "editing.decic": {
    sent: /ABCDEFGH\x1b\[2;1HIJKLMNOP\x1b\[3;1HQRSTUVWX\x1b\[4;1H\x1b\[2;3H\x1b\[2'\}/,
    says: "The rows were “ABCDEFGH”, “IJKLMNOP” and “QRSTUVWX” before",
  },
  "editing.decrara": {
    sent: /\x1b\[7maaaaa.*\x1b\[7mbbbbb.*\x1b\[7mccccc.*\x1b\[1;1;3;5;7\$t/s,
    says: "“aaaaa”, “bbbbb” and “ccccc” were in reverse video before",
  },
  "editing.delete-chars": { sent: /ABCDEZQH\x1b\[2;1H\x1b\[1;3H\x1b\[1P/, says: "The row was “ABCDEZQH” before" },
  "editing.delete-lines": {
    sent: /AAAAA\x1b\[2;1HBBBBB\x1b\[3;1HCCCCC\x1b\[4;1HDDDDD\x1b\[5;1H\x1b\[2;1H\x1b\[1M/,
    says: "“BBBBB” was in row 2 before",
  },
  "editing.insert-chars": { sent: /ABCDEZQH\x1b\[2;1H\x1b\[1;3H\x1b\[1@/, says: "The row was “ABCDEZQH” before" },
  "editing.insert-lines": {
    sent: /AAAAA\x1b\[2;1HBBBBB\x1b\[3;1HCCCCC\x1b\[4;1HDDDDD\x1b\[5;1H\x1b\[2;1H\x1b\[1L/,
    says: "“BBBBB” was in row 2 before",
  },
  "editing.repeat-char": {
    sent: /AX   Z\x1b\[2;1H\x1b\[1;2HX\x1b\[3b/,
    says: "The row was “AX   Z” before",
  },
  "editing.sl": {
    sent: /ABCDEFGHI\x1b\[2;1HJKLMNOPQR\x1b\[3;1H\x1b\[1;1H\x1b\[2 @/,
    says: "The rows were “ABCDEFGHI” and “JKLMNOPQR” before",
  },
  "editing.sr": {
    sent: /ABCDEFGHI\x1b\[2;1HJKLMNOPQR\x1b\[3;1H\x1b\[1;1H\x1b\[2 A/,
    says: "The rows were “ABCDEFGHI” and “JKLMNOPQR” before",
  },
  "erase.character": { sent: /ABCDE\x1b\[2;1H\x1b\[1;2H\x1b\[2X/, says: "The row was “ABCDE” before" },
  "erase.ed-scroll-region": {
    sent: /KEEP!\x1b\[3;1HERASE\x1b\[4;1H\x1b\[3;10r\x1b\[3;1H\x1b\[J/,
    says: "“ERASE” in the region is gone, “KEEP!” above it stays",
  },
  "erase.line.all": {
    sent: /ABCDE\x1b\[2;1HKEEP!.*\x1b\[1;3H\x1b\[2K/s,
    says: "“ABCDE” in row 1 is gone, “KEEP!” below it stays",
  },
  "erase.line.left": {
    sent: /ABCDE\x1b\[2;1HKEEP!\x1b\[3;1H\x1b\[1;3H\x1b\[1K/,
    says: "Row 1 was “ABCDE” before, “KEEP!” below it stays",
  },
  "erase.line.right": {
    sent: /ABCDE\x1b\[2;1HKEEP!\x1b\[3;1H\x1b\[1;3H\x1b\[K/,
    says: "Row 1 was “ABCDE” before, “KEEP!” below it stays",
  },
  "erase.screen.above": {
    sent: /AAAAA\x1b\[2;1HBBBBB\x1b\[3;1HCCCCC.*\x1b\[2;3H\x1b\[1J/s,
    says: "“AAAAA” is gone, and “BBBBB” up to the cursor",
  },
  "erase.screen.below": {
    sent: /AAAAA\x1b\[2;1HBBBBB\x1b\[3;1HCCCCC\x1b\[4;1H\x1b\[2;3H\x1b\[J/,
    says: "“CCCCC” is gone, and “BBBBB” from the cursor on",
  },
  "modes.alt-screen.exit": {
    sent: /PRIMARY\x1b\[\?1049h.*ALTONLY\x1b\[\?1049l/,
    says: "“PRIMARY” was printed there before the switch",
  },
  "modes.altscreen-47": {
    sent: /MAIN47\x1b\[\?47h/,
    says: "“MAIN47” was printed there before the switch",
  },
  "modes.deccolm": {
    sent: /\x1b\[\?3h\x1b\[2J\x1b\[HX{132}A/,
    says: "With 132 columns, 132 “X” fill row 1. The picture is row 2: “A” starts it",
    wanted: "With 132 columns, 132 “X” fill row 1 and “A” starts row 2, the row shown here",
  },
  "modes.insert-replace": { sent: /ABCD\x1b\[1;1H\x1b\[4hX/, says: "The row was “ABCD” before" },
  "modes.left-right-margin": {
    sent: /\x1b\[3;6s\x1b\[1;3HABCDE/,
    says: "“ABCD” fills columns 3–6, “E” goes to the next row",
  },
  "modes.origin": {
    sent: /\x1b\[3;6r.*\x1b\[\?6h\x1b\[1;1HX/s,
    says: "“X” was sent to 1;1 and stands in row 3, where the area starts",
  },
  "modes.reverse-video": {
    sent: /\x1b\[2J\x1b\[H {8}\x1b\[\?5h/,
    says: "The cells are empty: they now have the text color",
  },
  "modes.xtpopsgr": {
    sent: /\x1b\[1m\x1b\[#\{\x1b\[0m\x1b\[3mX\x1b\[#\}\x1b\[3;4HY/,
    says: "Bold was saved, then italic was on: “Y” is bold again",
  },
  "modes.xtpushsgr": {
    sent: /\x1b\[1m\x1b\[3m\x1b\[#\{\x1b\[0mX\x1b\[#\}\x1b\[3;4HY/,
    says: "Bold and italic were saved, then switched off: “Y” has both again",
  },
  "reset.sgr": {
    sent: /\x1b\[1;3;4;7;31m\x1b\[3;5HYY.*\x1b\[0m\x1b\[3;5HYY/s,
    says: "Before it, we turned on bold, italic, underline, reverse and red for \u201CYY\u201D",
  },
  "sgr.reset": {
    sent: /\x1b\[1;3;7m\x1b\[3;5HYY.*\x1b\[0m\x1b\[3;5HYY/s,
    says: "Before it, we turned on bold, italic and reverse for \u201CYY\u201D",
  },
  "reset.decaln": { sent: /\x1b#8/, says: "We checked columns 1–8 of rows 2 and 3: only E" },
  "scrollback.decstbm": {
    sent: /\x1b\[2;1HS\x1b\[3;1HA\x1b\[4;1HB.*\x1b\[3;6r\x1b\[6;1H\n/s,
    says: "“A” scrolled out of the region, “S” above it stayed",
  },
  "scrollback.decstbm-reset": {
    sent: /\x1b\[4;6r\x1b\[4;1H\x1bM\x1b\[r\x1b\[1;1H\x1bM/,
    says: "Row 1 is blank now, “A” moved from there to row 2",
  },
  "scrollback.reverse-index": {
    sent: /\x1b\[1;1HA\x1b\[2;1HB\x1b\[3;1HC\x1b\[6;1H\x1b\[H\x1bM/,
    says: "“A”, “B” and “C” were in rows 1–3 before",
  },
  "scrollback.scroll-down": {
    sent: /\x1b\[1;1HLINE1.*\x1b\[3;1HLINE3.*\x1b\[H\x1b\[T/s,
    says: "Row 1 is blank now, “LINE1” moved from there to row 2",
  },
  "scrollback.scroll-up": {
    sent: /A\x1b\[2;1HB\x1b\[3;1HC\x1b\[4;1HD\x1b\[5;1HE\x1b\[2;4r\x1b\[6;1H\x1b\[2;1H\x1b\[S/,
    says: "Only rows 2–4 scroll: “B” went out, “A” and “E” stay",
  },
  "scrollback.set-region": {
    sent: /\x1b\[4;1HS\x1b\[5;1HA\x1b\[6;1HB.*\x1b\[5;10r\x1b\[10;1H\n/s,
    says: "“A” scrolled out of the region, “S” above it stayed",
  },
  "sgr.selective-reset.bold": {
    sent: /\x1b\[22m\x1b\[3;5HYY/,
    says: "“YY” was printed after it: italic, but not bold",
  },
  "sgr.selective-reset.inverse": {
    sent: /\x1b\[1;7mXX\x1b\[27mYY/,
    says: "“YY” was printed after it: bold, but not reversed",
  },
  "sgr.selective-reset.italic": {
    sent: /\x1b\[1;3mXX\x1b\[23mYY/,
    says: "The “XX” before it was bold and italic",
  },
  "sgr.selective-reset.underline": {
    sent: /\x1b\[1;4mXX\x1b\[24mYY/,
    says: "“YY” was printed after it: bold, but not underlined",
  },
  "text.overwrite": { sent: /HAB\x1b\[2;1H\x1b\[1;2HX/, says: "It was “AB”, then “X” was printed on the “B”" },
  "text.reverse-index-scroll": {
    sent: /\x1b\[3;10r\x1b\[1;1HKEEPS!\x1b\[3;1HMARKER.*\x1bM/s,
    says: "“MARKER” moved down one row, “KEEPS!” is above the region",
  },
}

function passedPictureSaysWhatChanged(
  model: CardModel,
  featureId: string,
  kind: string | undefined,
  looked: boolean,
  events: readonly TraceEvent[] = [],
): CardModel {
  const { received } = model
  const line = PASSED_PICTURE_SAYS[featureId]
  if (!line || kind === "lib" || !looked || !received) return model
  if (received.code || !line.sent.test(events.map((event) => event.sequence ?? "").join(""))) return model
  // A failed card has two pictures: what the expected one shows stands with it.
  if (model.verdict?.tone === "no" && line.wanted && model.expected)
    return { ...model, expected: { ...model.expected, words: line.wanted } }
  if (model.verdict?.tone !== "ok" || received.value) return model
  if (featureId === "modes.altscreen-47" && received.words !== "The original screen is back") return model
  return { ...model, received: { ...received, value: line.says } }
}

/**
 * Passed runs that only repeated their expectation. The Up key: what it sent before mode 1 was on. A command read back from
 * the program's own record: the same run also sent an unknown command, and that one changed nothing.
 */
function passedRunSaysWhatItCompared(
  model: CardModel,
  featureId: string,
  kind: string | undefined,
  evidence: readonly string[],
  events: readonly TraceEvent[] = [],
): CardModel {
  const { received } = model
  if (kind === "lib" || model.verdict?.tone !== "ok" || !received || received.value) return model
  if (featureId === "modes.application-cursor") {
    const on = events.findIndex((event) => event.kind === "write" && event.sequence === "\x1b[?1h")
    const plain = events.slice(0, Math.max(on, 0)).some((event) => event.match?.[0]?.startsWith("\x1b[A"))
    return plain ? { ...model, received: { ...received, value: "Before mode 1 was on, it sent ESC [ A" } } : model
  }
  const other = model.steps.map((step) => /^Send an (unknown (?:command|mark)),/.exec(step.words)?.[1]).find(Boolean)
  if (!other || !evidence.includes("It changed to what the command sets.")) return model
  const value = `It was stored; an ${other}, sent for comparison, wasn’t`
  // An editor shows a command's end and exit code, not where the prompt began: its own marks A and B stay open.
  if (featureId === "extensions.semantic-prompts" && model.steps.some((step) => step.code === "ESC ]133;D;1 BEL")) {
    const words = "The command’s end and exit code are recorded"
    return {
      ...model,
      ...(model.expected ? { expected: { ...model.expected, words } } : {}),
      received: { ...received, words, value },
    }
  }
  return { ...model, received: { ...received, value } }
}

/** "On after setting it" only when the run did set it: some runs just ask, and then the library's answer is the whole proof. */
function anUnsetModeOnlyAnswered(
  model: CardModel,
  kind: string | undefined,
  state: unknown,
  exchange: ExchangeInput | undefined,
): CardModel {
  const mode = /^It knows mode (\d+): (?:on|off) after setting it$/.exec(model.received?.value ?? "")?.[1]
  if (kind !== "lib" || mode === undefined || !model.received) return model
  // Older runs stored no commands: then the card's own steps say whether the mode was set.
  const sent = [...(exchange?.writes ?? []).map(formatControlBytes), ...model.steps.map((step) => step.code)].join("\n")
  if (new RegExp(`ESC \\[ \\?(?:\\d+;)*${mode}(?:;\\d+)* ?h`).test(sent)) return model
  const stored = typeof state === "string" ? state : JSON.stringify(state ?? "").replaceAll("\\u001b", "\x1b")
  const answer = new RegExp(`\x1b\\[\\?${mode};([1-4])\\$y`).exec(stored)
  if (!answer) return model
  const now = answer[1] === "1" || answer[1] === "3" ? `mode ${mode} is on` : `it knows mode ${mode}, off right now`
  return { ...model, received: { ...model.received, value: `It answered ${formatControlBytes(answer[0])}: ${now}` } }
}

/** Line by line, the change rightly runs on past the chosen columns: "only in the chosen area" made that read as wrong. */
function bothExtentsAreExpected(model: CardModel, featureId: string, kind: string | undefined): CardModel {
  if (featureId !== "editing.decsace" || kind !== "lib" || model.verdict?.tone !== "ok") return model
  if (!model.expected || !model.received?.value?.startsWith("Changed cells")) return model
  const words =
    "As a rectangle, only columns 2–3 change; line by line, everything from row 1, column 2 to row 2, column 3"
  return { ...model, expected: { ...model.expected, words }, received: { ...model.received, words } }
}

/** A red reflow card's small picture: what it shows is that the line broken at the smaller width stays broken. */
function theBrokenLineStays(
  model: CardModel,
  featureId: string,
  looked: boolean,
  evidence: readonly string[],
  events: readonly TraceEvent[] = [],
): CardModel {
  const widths = featureId === "extensions.reflow" ? twoWidths(events) : undefined
  if (!widths || !looked || model.verdict?.tone !== "no" || !model.received || model.received.value) return model
  if (!evidence.some((line) => line.includes("preserved on grow"))) return model
  return {
    ...model,
    received: { ...model.received, value: `The line broken at ${widths[0]} columns stays broken` },
  }
}

/** Windows Console's double underline has no gap at the tested type size; the test compares its thickness (#45557). */
function touchingLinesAreNamed(model: CardModel, featureId: string, subject: string): CardModel {
  if (featureId !== "sgr.underline.double" || model.verdict?.tone !== "ok" || !model.received) return model
  if (model.received.value || !/^(?:conhost\b|Windows Console)/i.test(subject)) return model
  return {
    ...model,
    received: { ...model.received, value: "At this type size the two lines touch and look like one thick line" },
  }
}

/** The run counted the terminal's lines: the ✓ belongs to the lines it printed, not to the cursor question after them. */
function theLinesCarryTheMark(model: CardModel): CardModel {
  const asked = model.steps.findIndex((step) => step.result && step.words.startsWith("Ask where the cursor is"))
  const printed = model.steps.findIndex((step) => step.underTest && /^Print \d+ lines/.test(step.words))
  if (asked < 0 || printed < 0 || !model.received?.value?.startsWith("Counted the terminal")) return model
  const { result, ...question } = model.steps[asked]!
  return {
    ...model,
    steps: model.steps.map((step, i) => (i === printed ? { ...step, result } : i === asked ? question : step)),
  }
}

/** Kitty's color test ends by setting the old color again; the ✓ belongs to the question before it, which got the answer. */
function theAnsweredQuestionIsMarked(model: CardModel, featureId: string): CardModel {
  const last = model.steps.length - 1
  const asked = last - 1
  if (featureId === "extensions.osc22-pointer" && model.verdict?.tone === "no") {
    // The ✕ says which command failed, and that is never the made-up shape, which has to change nothing.
    const madeUp = model.steps.findIndex((step) => step.result && step.words === MADE_UP_SHAPE_WORDS)
    const real = model.steps.findIndex((step) => step.words.startsWith("Set pointer shape"))
    if (madeUp < 0 || real < 0) return model
    const { result, underTest, ...plain } = model.steps[madeUp]!
    const marked = { ...model.steps[real]!, result, ...(underTest ? { underTest } : {}) }
    return { ...model, steps: model.steps.map((step, i) => (i === madeUp ? plain : i === real ? marked : step)) }
  }
  if (model.verdict?.tone !== "ok") return model
  if (featureId === "extensions.osc22-pointer") {
    // The same for the pointer: a command sets the shape the card names, and the next question, if any, reads it back.
    // A run judged by its picture reads no shape back: there the first real shape it sets is the one on the picture.
    const shape =
      /^“(.+)”$/.exec(model.received?.value ?? "")?.[1] ?? /\]22;([\w-]+)/.exec(model.received?.code ?? "")?.[1]
    const set = model.steps.findIndex((step) =>
      shape === undefined ? step.words.startsWith("Set pointer shape") : step.code?.startsWith(`ESC ]22;${shape} `),
    )
    if (set < 0) return model
    const at = model.steps[set + 1]?.words.startsWith("Ask for the pointer shape") ? set + 1 : set
    const steps = model.steps.map((step, i) => {
      const { result: _result, underTest: _underTest, ...plain } = step
      return i === at ? { ...plain, result: "pass" as const } : plain
    })
    return { ...model, steps }
  }
  if (/^scrollback\.(accumulate|total-lines)$/.test(featureId)) return theLinesCarryTheMark(model)
  if (featureId !== "extensions.osc21-kitty-color") return model
  if (model.steps[last]?.result !== "pass" || !/^(?:Set|Clear) the text color/.test(model.steps[last].words))
    return model
  if (!model.steps[asked]?.words.startsWith("Ask for the text color")) return model
  const { result: _result, ...cleanUp } = model.steps[last]
  // The question only shows what the set command did, so it isn't itself under test: that keeps the box under it.
  const { underTest: _underTest, ...question } = model.steps[asked]
  const steps = model.steps.map((step, i) =>
    i === last ? cleanUp : i === asked ? { ...question, result: "pass" as const } : step,
  )
  return { ...model, steps }
}

/** The window title only shows that a multiplexer was listening; the ✕ belongs to the question it didn't pass on. */
function theQuestionCarriesTheCross(model: CardModel, featureId: string): CardModel {
  const title = model.steps.findIndex((step) => step.result === "fail" && step.words === "Set window title")
  const asked = model.steps.findIndex((step) => step.words.startsWith("Ask whether"))
  if (featureId !== "extensions.kitty-graphics" || title < 0 || asked < 0) return model
  const steps = model.steps.map((step, i) => {
    const { result: _result, ...rest } = step
    if (i === asked) return { ...rest, result: "fail" as const }
    return i === title ? rest : step
  })
  return { ...model, steps }
}

/**
 * A library hands the copied text to the app through a callback. The run's last command asks for the text back, but its
 * proof is the callback, not an answer: the ✓ belongs to the command that copied.
 */
function theLibraryHandsTheCopyOver(model: CardModel, featureId: string, subjectKind: string | undefined): CardModel {
  if (featureId !== "extensions.osc52-write" || subjectKind !== "lib") return model
  if (model.verdict?.tone !== "ok" || !model.expected || !model.received || model.received.code) return model
  const words = LIBRARY_HANDS_COPY
  const said = { ...model, expected: { ...model.expected, words }, received: { ...model.received, words } }
  const asked = model.steps.findIndex((step) => step.result === "pass" && step.words === "Read the clipboard")
  const copied = model.steps.findLastIndex((step, i) => i < asked && step.words.startsWith("Put test text"))
  if (copied < 0) return said
  const steps = model.steps.map((step, i) => {
    const { result: _result, underTest: _underTest, ...plain } = step
    if (i === copied) return { ...plain, underTest: true, result: "pass" as const }
    return i === asked ? { ...plain, words: "Ask for the clipboard’s text" } : step
  })
  return { ...said, steps }
}

/**
 * Tests whose proof shows only at a later command of their own: the mark moves there, and the box with it. The first
 * letters of "Overwrite" prove nothing before the "X" stands on them. With a picture, the 132-column test turns the
 * mode off first and on second: the picture shows the second.
 */
const LATER_COMMAND_PROVES: Readonly<Record<string, { from: string; to: string; needsPicture?: true }>> = {
  "charsets.utf8": { from: "Print é", to: "Print 世" },
  "modes.deccolm": { from: "Turn off 132-column mode", to: "Turn on 132-column mode", needsPicture: true },
  "text.overwrite": { from: "Print “AB”", to: "Print “X”" },
}

function theProvingCommandCarriesTheMark(model: CardModel, featureId: string, hasPicture: boolean): CardModel {
  const rule = LATER_COMMAND_PROVES[featureId]
  if (!rule) return model
  // A library's run ends on the switch back to 80, and that carried the mark of "from 80 to 132" (#45888, Dec 28).
  if (rule.needsPicture && !hasPicture) {
    const last = model.steps.findIndex((step) => step.result === "pass" && step.words === rule.from)
    const on = model.steps.findLastIndex((step, i) => i < last && step.words === rule.to)
    if (last < 0 || on < 0) return model
    const { result, underTest: _tested, ...plain } = model.steps[last]!
    return {
      ...model,
      steps: model.steps.map((step, i) =>
        i === on ? { ...step, underTest: true, result } : i === last ? plain : step,
      ),
    }
  }
  const from = model.steps.findIndex((step) => step.result && step.words === rule.from)
  const to = model.steps.findIndex((step, i) => i > from && step.words === rule.to)
  if (from < 0 || to < 0) return model
  const { result, ...plain } = model.steps[from]!
  const before = rule.needsPicture ? { ...plain, underTest: undefined } : plain
  return {
    ...model,
    steps: model.steps.map((step, i) => (i === to ? { ...step, underTest: true, result } : i === from ? before : step)),
  }
}

/**
 * A test often sends its own command while it prepares the screen or cleans up, and tests it in between: "Clear screen"
 * before the letters are printed proves nothing (#45888). Each test here names how its tested command is found.
 */
type TestedStep = (steps: readonly CardStepRow[], same: (step: CardStepRow) => boolean, from: number) => number

const isPrint = (step: CardStepRow): boolean => /\bprint\b/i.test(step.words)
/** Only for a mark that stands above the first text; a library's test that prints first already has the right one. */
const lastAfterText: TestedStep = (steps, same, from) => {
  const text = steps.findIndex(isPrint)
  return text > from ? steps.findLastIndex((step, i) => i > text && same(step)) : -1
}
const firstAfterText: TestedStep = (steps, same, from) => {
  const text = steps.findIndex(isPrint)
  return text > from ? steps.findIndex((step, i) => i > text && same(step)) : -1
}
const firstAfterComparison: TestedStep = (steps, same, from) => {
  const compared = steps.findIndex((step) => /^Send an unknown (?:mark|command), to compare$/.test(step.words))
  const mark = (step?: CardStepRow) => step?.code?.slice(0, "ESC ]133;A".length)
  return compared > from
    ? steps.findIndex((step, i) => i > compared && same(step) && mark(step) === mark(steps[from]))
    : -1
}
/** Every round ends its command with code 0; the one the test looks for ends with 17. */
const endedWith17: TestedStep = (steps, same, from) => {
  const mark = steps[from]!.code.slice(0, "ESC ]133;D".length)
  const ended = steps.findIndex((step) => same(step) && step.code === `${mark};17 BEL`)
  return ended >= 0 ? ended : firstAfterComparison(steps, same, from)
}
const firstAfterStyle: TestedStep = (steps, same) => {
  const style = steps.findLastIndex((step) => step.words.startsWith("Set style"))
  return style < 0 ? -1 : steps.findIndex((step, i) => i > style && same(step))
}

/**
 * Two rounds with a stop at another column: the answer on the card is the second one's. Stops set several times at once
 * put the usual ones back.
 */
const lastSingleStop: TestedStep = (steps, same) =>
  steps.findLastIndex((step) => same(step) && !step.code.includes("×"))

const TESTED_STEP: Readonly<Record<string, TestedStep>> = {
  "cursor.shape": firstAfterText,
  "erase.screen.all": lastAfterText,
  "erase.screen.scrollback": lastAfterText,
  "extensions.osc-633-vscode": lastAfterText,
  "extensions.osc133-a": firstAfterComparison,
  "extensions.osc133-b": firstAfterComparison,
  "extensions.osc133-c": firstAfterComparison,
  "extensions.osc133-d": endedWith17,
  "extensions.osc633-d": endedWith17,
  "extensions.osc8": (steps) => steps.findLastIndex((step) => step.words === "Start hyperlink"),
  // An app's test ends by clearing the bar; the last one with a number is the tested one.
  "extensions.osc9-progress": (steps) =>
    steps.some(isPrint) ? steps.findLastIndex((step) => /^ESC \]9;4;1;/.test(step.code ?? "")) : -1,
  // An editor shows only that a command ended and with which exit code: the second one, sent with 1, decides (#45888).
  "extensions.semantic-prompts": (steps, same, from) => {
    const ended = steps.findIndex((step) => step.code === "ESC ]133;D;1 BEL")
    return ended >= 0 ? ended : firstAfterComparison(steps, same, from)
  },
  "modes.altscreen-1047": lastAfterText,
  "modes.altscreen-47": lastAfterText,
  // Some libraries' tests turn it on once more after the text that shows it.
  "modes.auto-wrap": (steps, same) =>
    steps.findLastIndex((step, i) => same(step) && steps[i + 1]?.words.startsWith("Print")),
  "reset.sgr": firstAfterStyle,
  "scrollback.alt-screen": lastAfterText,
  // The one before the scroll that shows it; a library's test resets the region once more at the end.
  "scrollback.decstbm-reset": (steps) =>
    steps.findIndex(
      (step, i) =>
        step.words === "Reset scroll region" &&
        (steps[i + 1]?.words.startsWith("Scroll up") || steps[i + 2]?.words.startsWith("Move up (reverse index)")),
    ),
  "sgr.reset": firstAfterStyle,
  // A library's test ends by switching the mode off again.
  "modes.utf8-mouse-1005": (steps) => steps.findLastIndex((step) => step.words === "Turn on UTF-8 mouse mode"),
  "text.tab": lastSingleStop,
  "text.hts": lastSingleStop,
  // Cleared once to prepare, once as the test, right before the tab that shows it, and once to clean up.
  "text.tbc": (steps, same) =>
    steps.findIndex((step, i) => same(step) && steps[i + 1]?.words === "Move to 1;1" && steps[i + 2]?.words === "Tab"),
}

function theTestedCommandCarriesTheMark(model: CardModel, featureId: string): CardModel {
  const { steps } = model
  const from = steps.findIndex((step) => step.result && step.underTest)
  if (from < 0 || steps[from]!.words.startsWith("Ask")) return model
  // An editor's test names what it judges: a command line or a folder called "terminfo-target-…" (#45888).
  const named = steps.findLastIndex((step) => /^ESC \]633;(?:E;|P;Cwd=\/)terminfo-target-/.test(step.code ?? ""))
  if (named < 0 && !(featureId in TESTED_STEP)) return model
  const to = named >= 0 ? named : TESTED_STEP[featureId]!(steps, (step) => step.words === steps[from]!.words, from)
  if (to < 0 || to === from) return model
  const { result, underTest: _underTest, ...plain } = steps[from]!
  return {
    ...model,
    steps: steps.map((step, i) => (i === to ? { ...step, underTest: true, result } : i === from ? plain : step)),
  }
}

/**
 * A failed edit leaves the letters where they were, and one picture can't show that: "12345" at the place to copy to
 * looks like a copy. The library stored its rows before and after the command, so the card says they are the same.
 */
function unchangedRowsAreSaid(
  model: CardModel,
  featureId: string,
  kind: string | undefined,
  state: unknown,
): CardModel {
  const { received } = model
  if (kind !== "lib" || model.verdict?.tone !== "no" || !received || received.value) return model
  if (!/^(?:editing|erase)\.|^scrollback\.scroll-/.test(featureId) || / stays?$/.test(received.words ?? ""))
    return model
  const { before, after } = (state ?? {}) as { before?: unknown; after?: unknown }
  if (!Array.isArray(before) || !Array.isArray(before[0])) return model
  if (JSON.stringify(before) !== JSON.stringify(after)) return model
  return { ...model, received: { ...received, value: "It looked the same before the command" } }
}

/**
 * A pass without a printed answer. WezTerm shows the image and stays silent, so the card says what the run saw; a
 * library that stored its palette answers beside its commands prints the one with the color.
 */
function passWithoutAnAnswer(model: CardModel, featureId: string, kind: string | undefined, state: unknown): CardModel {
  const { received } = model
  if (model.verdict?.tone !== "ok" || !received || received.code) return model
  if (featureId === "extensions.kitty-graphics.display") {
    const { before, after } = (state ?? {}) as { before?: unknown; after?: unknown }
    const { value: _value, ...rest } = received
    const words = "The image is on the screen"
    const counted = typeof before === "number" && typeof after === "number"
    return {
      ...model,
      expected: { ...model.expected, words, code: undefined },
      received: { ...rest, words, ...(counted && { value: `Images on the screen: ${before} before, ${after} after` }) },
    }
  }
  if (featureId === "extensions.osc4-palette" && kind === "lib") {
    const { controls } = (state ?? {}) as { controls?: { response?: unknown }[] }
    const answer = controls?.find((one) => /^\x1b\]4;\d+;rgb:/.test(String(one.response)))?.response
    if (typeof answer !== "string") return model
    return {
      ...model,
      received: { ...received, code: formatControlBytes(answer), codeNote: "The color set just before" },
    }
  }
  return model
}

/** The title after the pop decides; the title after the cleanup is no part of the test. */
function poppedTitleAlone(model: CardModel, featureId: string): CardModel {
  const value = model.received?.value
  if (!/^device\.xtwinops-2[23]$/.test(featureId) || model.verdict?.tone !== "ok" || !value) return model
  const title = /^After the push and pop, "([^"]*)"; at the end, "[^"]*"$/.exec(value)?.[1]
  return title === undefined
    ? model
    : { ...model, received: { ...model.received, value: `After the pop, “${title}” again` } }
}

/** The multiplexer's progress is read after each of six writes: the card names the two numbers and the end. */
function storedProgressInOneLine(model: CardModel, featureId: string): CardModel {
  const value = model.received?.value
  if (featureId !== "extensions.osc9-progress" || model.verdict?.tone !== "ok" || !value) return model
  const [, first, second] = /: state 1 at (\d+)%.*?: state 1 at (\d+)%.*the clear: state 0\b/.exec(value) ?? []
  if (first === undefined) return model
  return { ...model, received: { ...model.received, value: `Stored ${first}%, then ${second}%, then no progress` } }
}

/**
 * Mode 1049 (and mode 47 in a library) is entered and left before the run looks: a pass rests on the first screen coming back without the second
 * one's text, so that is what the card says. A pass by a mode reply alone keeps its own sentence.
 */
function enterPassesByTheWayBack(model: CardModel, featureId: string, hasPicture: boolean): CardModel {
  const stored = model.received?.value?.startsWith("Back on") === true
  const looked = stored || (hasPicture && featureId === "modes.alt-screen.enter")
  if (!["modes.alt-screen.enter", "modes.altscreen-47"].includes(featureId)) return model
  if (model.verdict?.tone !== "ok" || !looked) return model
  const words = "The first screen is back, without the second screen’s text"
  return {
    ...model,
    expected: { ...model.expected, words },
    received: { ...model.received, words },
  }
}

/** One of the two mode questions got no answer: the mark and the answer belong to the one that did. */
function decrpmMarksTheAnsweredQuestion(model: CardModel, featureId: string): CardModel {
  const mode = /^ESC \[ \?(\d+);[1-4] \$ y$/.exec(model.received?.code ?? "")?.[1]
  if (featureId !== "device.decrpm" || model.verdict?.tone !== "ok" || mode === undefined) return model
  const asked = model.steps.findIndex((step) => step.words === `Ask: do you know mode ${mode}?`)
  const other = model.steps.findIndex(
    (step, i) => i !== asked && step.underTest && step.words.startsWith("Ask: do you"),
  )
  if (asked < 0 || other < 0 || other > asked) return model
  return {
    ...model,
    steps: model.steps.map((step, i) => {
      if (i === asked) return { ...step, underTest: true, result: "pass" as const }
      if (i !== other) return step
      const { result: _result, underTest: _underTest, ...plain } = step
      return { ...plain, words: `${step.words} → no answer` }
    }),
  }
}

/** The save and restore tests print a line one letter too long: whether it wraps shows if auto-wrap is on. */
function longLineSaysItsMode(model: CardModel, featureId: string, evidence: readonly string[] = []): CardModel {
  if (featureId !== "modes.xtsave" && featureId !== "modes.xtrestore") return model
  if (!model.received || model.received.value || !evidence.some((one) => /row 2, column 1\b/.test(one))) return model
  // Older runs save auto-wrap while it is on, newer ones while it is off (#45888, Dec 28).
  const save = model.steps.findLastIndex((step) => /^Save mode 7\b/.test(step.words))
  const saved = model.steps
    .slice(0, Math.max(save, 0))
    .findLast((step) => /^Turn (?:on|off) auto-wrap$/.test(step.words))
  if (!saved) return model
  const savedOn = saved.words === "Turn on auto-wrap"
  const onRow2 = savedOn ? "“!” in row 2" : "no “!” in row 2"
  const value =
    model.verdict?.tone === "ok"
      ? `Auto-wrap is ${savedOn ? "on" : "off"} again: ${onRow2}`
      : model.verdict?.tone === "no"
        ? savedOn
          ? "Auto-wrap stays off: no “!” in row 2"
          : "Auto-wrap stays on: “!” went to row 2"
        : undefined
  if (!value) return model
  // Row 2 can be empty when the test passes: beside a failed run the Expected says so in words.
  const expected =
    model.verdict?.tone === "no" && model.expected
      ? { ...model.expected, words: `${model.expected.words}: ${onRow2}` }
      : model.expected
  return { ...model, expected, received: { ...model.received, value } }
}

type Stored = any
const letters = (s: Stored): string =>
  `Before “${s.before[0].char}${s.before[1].char}”, after “${s.first.char}${s.second.char}”`
const rows = (s: Stored): string => `Row 1 ends with “${s.last.char}”, row 2 starts with “${s.next.char}”`
const report = (s: Stored): string => formatControlBytes(s.report)
const onOff = (): string => "On after setting it, off after resetting it"
const modeOn = (s: Stored): string | undefined => {
  const mode = /^\x1b\[\?(\d+);1\$y/.exec(s.reply)?.[1]
  // Expected says "The library knows … (mode 1006)": the answer takes up that word and gives its proof.
  return mode && `It knows mode ${mode}: on after setting it`
}
const history = (before: Stored, after: Stored): string =>
  `Lines in the history: ${before.totalLines - before.screenLines} before, ${after.totalLines - after.screenLines} after`
const colorReset = (s: Stored): string => `Before ${s.original}, changed to ${s.changed}, after the reset ${s.restored}`
const stackColor = (s: Stored): string => `Changed to ${s.changed}, then back to ${s.restored}`
const wide = (n: number): string => `${n} column${n === 1 ? "" : "s"}`
const columns = (s: Stored): string => `Width: ${wide(s.width)}`
const WITH_THE_SETTING = "with the setting"
/** Which setting made an emoji two columns wide: the one this run turned on. WezTerm has its own. */
function namedSetting(steps: readonly CardStepRow[]): string {
  const sent = steps.map((step) => step.fullCode ?? step.code)
  if (sent.some((code) => code.includes("1337;UnicodeVersion=14"))) return "with UnicodeVersion=14"
  return sent.some((code) => code === "ESC [ ?2027 h") ? "with mode 2027 on" : WITH_THE_SETTING
}
/** Some libraries make an emoji two columns wide only after a setting; the run stores both reads. */
const emojiColumns = (s: Stored): string =>
  s.withMode
    ? `Width: ${wide(s.default.width)} at first, ${wide(s.withMode.width)} ${WITH_THE_SETTING}`
    : columns(s.default ?? s)
const unsaid = (): null => null
const place = (s: Stored): string => `row ${s.y + 1}, column ${s.x + 1}`
const rgb = (c: Stored): string | undefined => c && `rgb(${c.r}, ${c.g}, ${c.b})`
const fromHex = (hex: string): string =>
  (hex.match(/../g) ?? []).map((pair) => String.fromCharCode(Number.parseInt(pair, 16))).join("")
/** "termName = vterm" from ESC P 1 + R 7465726d4e616d65=767465726d ESC \, whose name and value come in hex. */
const decoded = (s: Stored): string | undefined => {
  const hex = /\x1bP1\+[rR]([0-9a-f]+)=([0-9a-f]+)/i.exec(Array.isArray(s) ? s.at(-1) : s)
  return hex ? `The answer in words: ${fromHex(hex[1]!)} = ${fromHex(hex[2]!)}` : undefined
}
const line = (s: Stored): string | undefined =>
  typeof s.underline === "string" ? `“${s.char}” has a ${s.underline} underline` : undefined
const both = (s: Stored, field: "fg" | "bg", what: string): string | undefined =>
  typeof s.first?.[field]?.r === "number" && typeof s.second?.[field]?.r === "number"
    ? `“${s.first.char}” has ${what} ${rgb(s.first[field])}, “${s.second.char}” has ${rgb(s.second[field])}`
    : undefined
const styles = (c: Stored): string =>
  ["bold", "dim", "italic", "underline", "strikethrough", "inverse"]
    .filter((one) => c[one])
    .map((one) => (one === "dim" ? "faint" : one))
    .join(", ")
const plainAgain = (s: Stored): string | undefined =>
  styles(s.before) && !styles(s.after)
    ? `“${s.before.char}” before the reset: ${styles(s.before)}; “${s.after.char}” after it: plain`
    : undefined
const defaultAgain = (s: Stored, field: "fg" | "bg"): string | undefined =>
  typeof s.before?.[field]?.r === "number" && !s.after[field]
    ? `“${s.before.char}” before the reset: ${rgb(s.before[field])}; “${s.after.char}” after it: the default`
    : undefined
const screenIsBack = (s: Stored): string | undefined =>
  s.leaked === false && s.restoredA === s.seedA && s.restoredB === s.seedB
    ? `Back on the first screen: “${s.seedA}” and “${s.seedB}” are there, “${s.mark}” isn’t`
    : undefined
const beforeAfter = (s: Stored): string | undefined =>
  s.before?.char && styles(s.before) && s.after?.char && styles(s.after)
    ? `“${s.before.char}” before it: ${styles(s.before)}; “${s.after.char}” after it: ${styles(s.after)}`
    : undefined
const textGone = (s: Stored): string | undefined =>
  s.after.text.trim() === ""
    ? `Before “${firstRow(s.before.text)}”, after an empty screen with the cursor in ${place(s.after)}`
    : undefined
const titles = (s: Stored): string => `Saved “${s.original}”, changed to “${s.changed}”, then back to “${s.restored}”`
const firstRow = (text: string): string => text.split("\n")[0]!.trimEnd()
const lineColor = (s: Stored): string => `The line under “${s.target.char}” is ${rgb(s.target.underlineColor)}`

/**
 * What a passed library card says of the run's stored state, where the shared reading would print the name of a stored
 * field ("Place: “fg”") or the plain style of a cell whose letter is the result. `null`: the state has no short
 * reading, the sentence stands alone and the state stays in Technical details.
 */
const LIBRARY_SAYS: Readonly<Record<string, (stored: Stored) => string | null | undefined>> = {
  "cursor.cup-scroll-region": (s) => `The cursor is in row ${s.y + 1}, column ${s.x + 1}`,
  "cursor.position-report": report,
  "cursor.reverse-wrap": (s) =>
    s.cursor.x === s.cols - 1 && s.cursor.y === 0 ? `Cursor in ${place(s.cursor)}, the last one of the row` : undefined,
  "cursor.save-restore": (s) =>
    `Saved in ${place(s.setup)}, moved to ${place(s.displaced)}, then back in ${place(s.final)}`,
  "cursor.shape": (s) => `Cursor shape: ${s.style === "beam" ? "bar" : s.style}`,
  "device.xtgettcap": (s) => (Array.isArray(s) ? decoded(s) : undefined),
  "device.xtgetxres": decoded,
  "device.xtwinops-22": (s) => titles(s.pushFixture),
  "device.xtwinops-23": (s) => titles(s.popFixture),
  "erase.screen.scrollback": (s) => history(s.before, s.after),
  "extensions.clipboard-paste": unsaid,
  "extensions.notifications": (s) => {
    const texts: string[] =
      s.second ?? s.first ?? [s.cross, s.graded].flatMap((one) => one.added).map((one) => one.title || one.body)
    return `Received: ${texts.map((text) => `“${text}”`).join(", ")}`
  },
  "extensions.osc1-icon": (s) =>
    s.after.title === s.control && s.after.icon === s.requested
      ? `Icon name: “${s.after.icon}”; the title stays “${s.after.title}”`
      : undefined,
  "extensions.osc104-reset-palette": (s) => (s.original ? colorReset(s) : null),
  "extensions.osc110-reset-fg": (s) => (s.original ? colorReset(s) : null),
  "extensions.osc111-reset-bg": (s) => (s.original ? colorReset(s) : null),
  "extensions.osc112-reset-cursor": (s) => (s.original ? colorReset(s) : null),
  "extensions.osc133-a": unsaid,
  "extensions.osc133-b": unsaid,
  "extensions.osc133-c": unsaid,
  "extensions.osc133-p": unsaid,
  "extensions.osc2-title": (s) => `Title: “${s.title}”`,
  "extensions.osc30001-color-stack-push": (s) => stackColor(s.pushFixture),
  "extensions.osc30101-color-stack-pop": (s) => stackColor(s.popFixture),
  "extensions.osc4-palette": (s) => (typeof s === "string" ? undefined : null),
  "extensions.osc52-write": unsaid,
  "extensions.osc633-p": (s) => `Folder: “${s.targets.at(-1).value}”`,
  "extensions.osc7-cwd": (s) => `Folder: “${s.second ?? s.first}”`,
  "extensions.osc720-scroll-up": (s) => {
    const moved = s.before.viewportTop - s.after.viewportTop
    return `The view moved up ${moved} line${moved === 1 ? "" : "s"}`
  },
  "extensions.osc777-notify": unsaid,
  "extensions.osc8": (s) => {
    const link = s.links.find((one: Stored) => one.uri)?.uri
    return `“${s.chars.filter((_: string, i: number) => s.links[i]?.uri === link).join("")}” links to ${link}`
  },
  "extensions.osc9-progress": (s) => `Progress: ${s.control.value}%, then ${s.secondControl.value}%`,
  "extensions.reflow": unsaid,
  "extensions.semantic-prompts": unsaid,
  "input.button-event-mouse": report,
  "input.modify-other-keys": unsaid,
  "input.pixel-mouse": report,
  "input.urxvt-mouse": report,
  "input.x10-mouse": report,
  "modes.alt-screen.enter": screenIsBack,
  "modes.alt-screen.exit": screenIsBack,
  "modes.altscreen-1047": (s) =>
    (s.alternateAfterExit ?? s.reentered)?.trim?.() === ""
      ? `After leaving it, “${s.mark}” is gone from the second screen`
      : undefined,
  "modes.altscreen-47": screenIsBack,
  "modes.application-cursor": modeOn,
  "modes.application-keypad": (s) =>
    s.key === "NumpadAdd" && typeof (s.withoutNumLockRule ?? s.application) === "string"
      ? formatControlBytes(s.withoutNumLockRule ?? s.application)
      : s.setMode === true && s.resetMode === false
        ? onOff()
        : undefined,
  "modes.reverse-video": (s) =>
    typeof s.prior?.setReply === "string" &&
    /\x1b\[\?5;0\$y/.test(s.prior.setReply) &&
    s.set === true &&
    s.reset === false
      ? "Answered “not recognized” (ESC [ ?5;0 $ y) to the mode question, though its own state turned on and off"
      : undefined,
  "modes.auto-wrap": rows,
  "modes.bracketed-paste": modeOn,
  "modes.deccolm": (s) => `${s.initial.width} columns, then ${s.enabled.width}, then ${s.restored.width}`,
  "modes.focus-tracking": modeOn,
  "editing.decic": (s) =>
    s.after?.[0]?.join?.("|") === "A|B|||C|D|E|F" ? "Two blank columns after “AB”; columns 1–8 are shown" : undefined,
  "editing.sr": (s) =>
    s.after?.[0]?.join?.("|") === "||A|B|C|D|E|F|G"
      ? "Two blank columns, then “ABCDEFG”; nine columns are shown"
      : undefined,
  "editing.decsace": (s) =>
    `Changed cells (#): rectangle “${s.rect.replace("|", " / ")}”, line by line “${s.stream.replace("|", " / ")}”`,
  "unicode.wrap-boundary": (s) =>
    s.after[1] ? `No room for “${s.after[1]}” in column ${s.setup[0].x + 1}, so it starts row 2` : undefined,
  "extensions.osc66-text-sizing": (s) => `The cursor went from column ${s.width.col + 1} to column ${s.scale.col + 1}`,
  "modes.insert-replace": (s) => `Before “${s.seed.join("")}”, after “${s.after.join("").trim()}”`,
  "modes.left-right-margin": (s) =>
    s.target?.wrapped === "E" && s.control?.unbounded === "E"
      ? `Margins at columns ${s.margins.replace("-", "–")}: “E” goes to the next row; without them it stays in its row`
      : `Margins: columns ${s.margins.replace("-", "–")}`,
  "modes.mouse-all": modeOn,
  "modes.mouse-sgr": modeOn,
  "modes.mouse-tracking": modeOn,
  "modes.utf8-mouse-1005": modeOn,
  "modes.xtpopcolors": unsaid,
  "modes.xtpushcolors": unsaid,
  "modes.xtrestore": unsaid,
  "modes.xtsave": unsaid,
  "reset.decaln": (s) => `The cell shows “${s.cell.char}”`,
  "reset.sgr": plainAgain,
  "reset.ris": textGone,
  "reset.soft": (s) => (s.before === true && s.after === false ? "On before the reset, off after it" : undefined),
  "scrollback.accumulate": (s) => history(s.baseline, s.scroll),
  "scrollback.alt-screen": unsaid,
  "scrollback.decstbm": (s) =>
    s.before[0][0] === s.after[0][0] && s.before[1][0] === s.after[1][0]
      ? `Rows 1 and 2 still start with “${s.after[0][0]}” and “${s.after[1][0]}”, row 3 goes from “${s.before[2][0]}” to “${s.after[2][0]}”`
      : undefined,
  "scrollback.total-lines": (s) => history(s.baseline, s.scroll),
  "scrollback.viewport-hold-output": unsaid,
  "sgr.bg.bright": (s) => both(s, "bg", "background"),
  "sgr.bg.default": (s) => defaultAgain(s, "bg"),
  "sgr.bg.standard": (s) => both(s, "bg", "background"),
  "sgr.fg.default": (s) => defaultAgain(s, "fg"),
  "sgr.fg.standard": (s) => both(s, "fg", "text color"),
  "sgr.reset": plainAgain,
  "sgr.underline-color-reset": (s) =>
    // xterm.js gives the default a color of its own: the one measured before any color was set.
    s.before.underlineColor &&
    (!s.after.underlineColor ||
      rgb(s.after.underlineColor) === (s.baseline?.underlineColor && rgb(s.baseline.underlineColor)))
      ? `The line under “${s.before.char}” is ${rgb(s.before.underlineColor)}, under “${s.after.char}” the default`
      : undefined,
  "sgr.bg.256": (s) => `“${s.indexedSecond.char}” has background ${rgb(s.indexedSecond.bg)}`,
  "sgr.fg.256": (s) => `“${s.indexedSecond.char}” has text color ${rgb(s.indexedSecond.fg)}`,
  "sgr.fg.bright": (s) =>
    `Bright red “${s.first.char}” is ${rgb(s.first.fg)}, bright blue “${s.second.char}” is ${rgb(s.second.fg)}`,
  "sgr.underline.color": lineColor,
  "sgr.underline-color-indexed": (s) =>
    `The line under “${s.target2.char}” is ${rgb(s.target2.underlineColor)}, under “${s.target6.char}” ${rgb(s.target6.underlineColor)}`,
  "sgr.underline-color-rgb": lineColor,
  "sgr.underline.curly": line,
  "sgr.underline.dashed": line,
  "sgr.underline.dotted": line,
  "sgr.underline.double": line,
  "sgr.selective-reset.bold": beforeAfter,
  "sgr.selective-reset.inverse": beforeAfter,
  "sgr.selective-reset.italic": beforeAfter,
  "sgr.selective-reset.underline": beforeAfter,
  "text.backspace": letters,
  "text.basic": (s) => (typeof s.after === "string" ? `The screen shows “${s.after.trim()}”` : undefined),
  "text.combining": (s) => (typeof s.row === "string" ? `The row shows “${s.row.replace(/…$/, "").trim()}”` : null),
  "text.cr": letters,
  "text.hts": (s) => (s.cursor.x === 5 ? `Cursor in ${place(s.cursor)}, where the stop was set` : undefined),
  "text.newline": (s) => `Row 1 starts with “${s.first.char}”, row 2 with “${s.second.char}”`,
  // The column of the stop differs between our tests, and the sentence above already names the stop.
  "text.tab": () => null,
  "text.tbc": (s) =>
    `The tab goes to column ${s.after.col}, past the old stops ${s.oldFirst.col}, ${s.oldSecond.col} and ${s.oldThird.col}`,
  "text.wide.emoji-flags": emojiColumns,
  "text.wide.emoji-vs16": emojiColumns,
  "text.wide.emoji-zwj": emojiColumns,
  "text.wrap": rows,
  "unicode.east-asian-ambiguous": columns,
  "unicode.grapheme-cursor": (s) =>
    s.withMode
      ? `Width: ${wide(s.default.cursor.col)} at first, ${wide(s.withMode.cursor.col)} ${WITH_THE_SETTING}`
      : null,
  "unicode.tab-stops": (s) => {
    const at = s.after.map((one: Stored) => one.char ?? one).lastIndexOf("B")
    return at === 8 ? "After the tab, “B” is in column 9" : undefined
  },
}

function librarySaysItInWords(
  model: CardModel,
  featureId: string,
  kind: string | undefined,
  state: unknown,
): CardModel {
  const { received } = model
  const alwaysRead = featureId === "modes.reverse-video" || featureId === "modes.application-keypad"
  if (kind !== "lib" || model.verdict?.tone !== "ok" || !received || (received.value === undefined && !alwaysRead)) {
    return model
  }
  if (state === null || state === undefined) return model
  let said: string | null | undefined
  try {
    said = LIBRARY_SAYS[featureId]?.(state)
  } catch (error) {
    // An older run stored another shape: the shared reading stays.
    if (!(error instanceof TypeError)) throw error
  }
  // A bare field name says nothing: "Other key: “applicationCursor”", "Prior set reply empty / …".
  if (said === undefined && received.value !== undefined && /^(?:Other key: |Prior set reply )/.test(received.value)) {
    said = null
  }
  if (said === undefined || /undefined|NaN|“”/.test(said ?? "")) return model
  const { value: _value, ...rest } = received
  if (said === null) return { ...model, received: rest }
  return { ...model, received: { ...rest, value: said.replace(WITH_THE_SETTING, namedSetting(model.steps)) } }
}

export function runSentence(
  model: CardModel,
  featureId: string,
  kind: string | undefined,
  stored: string,
  checks = "",
): CardModel {
  const tone = model.verdict?.tone
  if ((tone !== "no" && tone !== "ok") || !model.received) return model
  const side = kind === "lib" || kind === "mux" ? kind : "term"
  const row = RUN_SENTENCES.find(
    (one) =>
      one.test === featureId &&
      (!one.kind || one.kind === side) &&
      ((one.on ?? (one.yes === undefined ? "no" : "ok")) === tone || one.on === "both") &&
      (!one.check || one.check.test(checks)) &&
      (!one.when || one.when.test(stored)) &&
      (!one.sent ||
        model.steps.filter((step) => one.sent!.test(step.fullCode ?? step.code)).length >= (one.sentMin ?? 1)) &&
      (!one.notSent || !model.steps.some((step) => one.notSent!.test(step.fullCode ?? step.code))) &&
      (!one.reply || one.reply.test(model.received?.fullCode ?? model.received?.code ?? "")),
  )
  if (!row) return model
  const who = side === "lib" ? "The library" : side === "mux" ? "The multiplexer" : "The terminal"
  const fillWho = (text: string) =>
    text.replace(/\{who\}/g, (_match, offset: number) => (offset === 0 ? who : who.toLowerCase()))
  const { code, fullCode, codeNote, differs, ...plain } = model.expected ?? { words: "" }
  const kept = { ...(code ? { code } : {}), ...(fullCode ? { fullCode } : {}), ...(codeNote ? { codeNote } : {}) }
  const {
    value,
    codeMuted,
    modeValue,
    code: recCode,
    fullCode: recFullCode,
    codeNote: recCodeNote,
    silent: recSilent,
    ...seen
  } = model.received
  const own = tone === "ok" ? row.yes : typeof row.no === "function" ? row.no(seen.words) : row.no
  const said = fillWho(own ?? seen.words)
  const keepReply = row.receivedCode !== null
  return {
    ...model,
    ...(row.step ? { steps: moveMark(model.steps, row.step, tone === "ok" ? "pass" : "fail", row.stepAfter) } : {}),
    ...(row.expected || row.expectedCode !== undefined
      ? {
          expected: {
            ...plain,
            ...(row.expectedCode === undefined ? { ...kept, ...(differs ? { differs } : {}) } : {}),
            ...(row.expectedCode ? { code: row.expectedCode } : {}),
            ...(row.expectedNote ? { codeNote: row.expectedNote } : {}),
            words: fillWho(row.expected ?? plain.words),
          },
        }
      : {}),
    received: {
      ...seen,
      ...(keepReply && recCode !== undefined ? { code: recCode } : {}),
      ...(keepReply && recFullCode !== undefined ? { fullCode: recFullCode } : {}),
      ...(keepReply && recCodeNote !== undefined ? { codeNote: recCodeNote } : {}),
      ...(keepReply && recSilent !== undefined ? { silent: recSilent } : {}),
      ...(modeValue !== undefined && row.modeValue !== false ? { modeValue } : {}),
      ...(value !== undefined && row.value !== false ? { value } : {}),
      // A row that names the bytes that came replaces "nothing" (Zellij's keypad, #34529).
      ...(row.receivedCode ? { code: row.receivedCode } : keepReply && codeMuted ? { codeMuted } : {}),
      words: said,
    },
    verdict: { tone, text: `${said}.` },
    closing: `${said}.`,
  }
}

/** The conditions a run was judged by, one per line. A run with several says which of them held: "+" or "-" in front. */
function storedChecks(input: BuildCardInput): string {
  const checks = input.exchange?.assertions ?? []
  const signs = new Set(checks.map((one) => one.kind)).size > 1
  return checks.map((one) => (signs ? (one.kind === "negative" ? "-" : "+") : "") + (one.expected ?? "")).join("\n")
}

function dualScreenMouseSteps(model: CardModel, input: BuildCardInput): CardModel {
  if (input.featureId !== "input.button-event-mouse" && input.featureId !== "modes.mouse-all") return model
  if (!/on both the normal screen and the second screen/.test(storedChecks(input))) return model
  const events = input.exchange?.events ?? []
  const mode = input.featureId === "input.button-event-mouse" ? "1002" : "1003"
  const wrote = (re: RegExp) => events.some((e) => e.kind === "write" && re.test(e.sequence ?? ""))
  if (!wrote(/\?1049h/) || !wrote(/\?1049l/) || !wrote(new RegExp(`\\?${mode}h`))) return model
  const modeLabel = mode === "1002" ? "Turn on drag reporting" : "Turn on reporting for every mouse move"
  const at = (screen: string) =>
    mode === "1002" ? `Drag the mouse on the ${screen}` : `Move the mouse on the ${screen}, no button pressed`
  const normalResult = input.status === "supported" ? ("pass" as const) : ("fail" as const)
  // Received shows what the normal screen brought: the bytes its evidence sentence cites, or nothing.
  const came = / such as (ESC \[<.+)\.$/.exec(input.traceEvidence?.[1] ?? "")?.[1]
  const pressReleaseOnly =
    mode === "1002" && /brought the press and the release only/.test(input.traceEvidence?.[1] ?? "")
  return {
    ...model,
    ...(model.received && {
      received: {
        ...model.received,
        ...(came
          ? { code: came, ...(pressReleaseOnly && { codeNote: "Press and release only, no drag" }) }
          : { codeMuted: "nothing" as const, notReported: true as const }),
      },
    }),
    steps: [
      { num: 1, code: "ESC [ ?1049 h", setup: true, words: "Switch to the second screen" },
      { num: 2, code: `ESC [ ?${mode} h`, setup: true, words: modeLabel },
      { num: 3, code: "", words: at("second screen"), result: "pass" },
      { num: 4, code: "ESC [ ?1049 l", setup: true, words: "Switch back to the normal screen" },
      { num: 5, code: `ESC [ ?${mode} h`, setup: true, words: modeLabel },
      { num: 6, code: "", words: at("normal screen"), result: normalResult },
    ],
  }
}

/** The general words of a command are wrong on the cards of some tests (STEP_WORDS). */
export function stepsSayWhatTheyDo(model: CardModel, featureId: string, kind: string | undefined): CardModel {
  const steps = model.steps.map((step, index) => {
    const row = STEP_WORDS.find((one) => {
      if (!one.test.test(featureId) || (one.kind && one.kind !== kind) || !one.code.test(step.code)) return false
      if (!step.code && !/^Click \/ move mouse/.test(step.words)) return false
      if (!one.after) return true
      const before = model.steps.slice(0, index).findLast((earlier) => one.after![0].test(earlier.code))
      return before !== undefined && one.after[1].test(before.code)
    })
    if (!row) return step
    const answered = / → “.*$/.exec(step.words)?.[0] ?? ""
    return { ...step, words: row.words + answered }
  })
  return { ...model, steps }
}

const PLAIN_HEX_COLOR: Readonly<Record<string, string>> = {
  "#000000": "black",
  "#ffffff": "white",
  "#ff0000": "red",
  "#00ff00": "green",
  "#0000ff": "blue",
  "#ffff00": "yellow",
  "#ff00ff": "magenta",
  "#00ffff": "cyan",
}

const SGR_COLOR_NAMES = ["black", "red", "green", "yellow", "blue", "magenta", "cyan", "white"] as const

function plainColorName(hex6: string): string {
  const lower = `#${hex6.toLowerCase()}`
  return PLAIN_HEX_COLOR[lower] ?? lower
}

function rgbSpecToColor(spec: string): string | undefined {
  const parts = /^rgb:([0-9a-f]{2,4})\/([0-9a-f]{2,4})\/([0-9a-f]{2,4})$/i.exec(spec)
  if (!parts) return undefined
  const hex = parts
    .slice(1, 4)
    .map((c) => c.slice(0, 2))
    .join("")
  return plainColorName(hex)
}

function sgrColorLabel(code: string): string | undefined {
  const basic = /^ESC \[ (\d+) m$/.exec(code)
  if (basic) {
    const n = Number(basic[1])
    if (n >= 30 && n <= 37) return `Set text color to ${SGR_COLOR_NAMES[n - 30]}`
    if (n >= 40 && n <= 47) return `Set the background to ${SGR_COLOR_NAMES[n - 40]}`
    if (n >= 90 && n <= 97) return `Set text color to bright ${SGR_COLOR_NAMES[n - 90]}`
    if (n >= 100 && n <= 107) return `Set the background to bright ${SGR_COLOR_NAMES[n - 100]}`
  }
  const idx = /^ESC \[ (38|48)[;:]5[;:](\d+) m$/.exec(code)
  if (idx) {
    return `${idx[1] === "38" ? "Set text color" : "Set the background"} to palette color ${idx[2]}`
  }
  const rgb = /^ESC \[ (38|48)[;:]2[;:](?:\d*:)?(\d+)[;:](\d+)[;:](\d+) m$/.exec(code)
  if (rgb) {
    const hex = [rgb[2], rgb[3], rgb[4]]
      .map((n) =>
        Math.max(0, Math.min(255, Number(n)))
          .toString(16)
          .padStart(2, "0"),
      )
      .join("")
    return `${rgb[1] === "38" ? "Set text color" : "Set the background"} to ${plainColorName(hex)}`
  }
  return undefined
}

function disambiguateStep(step: CardStepRow): string | undefined {
  if (step.words === "Send the command") return undefined
  const code = (step.fullCode ?? step.code ?? "").trim().replace(/\s*×\d+$/, "")
  if (!code) return undefined
  const sgr = sgrColorLabel(code)
  if (sgr) return sgr
  const osc4 = /^ESC \]4;(\d+);(rgb:[0-9a-f/]+) (?:BEL|ESC \\)$/i.exec(code)
  if (osc4) {
    const color = rgbSpecToColor(osc4[2]!)
    if (color) return `Set palette color ${osc4[1]} to ${color}`
  }
  const oscColor = /^ESC \](10|11|12|17|19);(rgb:[0-9a-f/]+) (?:BEL|ESC \\)$/i.exec(code)
  if (oscColor) {
    const color = rgbSpecToColor(oscColor[2]!)
    if (color) {
      const target: Record<string, string> = {
        "10": "Set text color",
        "11": "Set the background",
        "12": "Set cursor color",
        "17": "Set the highlight background color",
        "19": "Set the highlight text color",
      }
      return `${target[oscColor[1]!]} to ${color}`
    }
  }
  const title = /^ESC \]([012]);([^ ]+(?: [^ ]+)*) (?:BEL|ESC \\)$/.exec(code)
  if (title && title[2]!.length <= 36) {
    const prefix =
      title[1] === "0" ? "Set window title and icon name" : title[1] === "1" ? "Set icon title" : "Set window title"
    return `${prefix} to “${title[2]}”`
  }
  const shellMark = /^ESC \](133|633);([A-Z])(?:;([^ ]+))? (?:BEL|ESC \\)$/.exec(code)
  if (shellMark) {
    const [, oscNum, mark, rest] = shellMark
    if (mark === "D") return `${step.words} (${rest ? `exit ${rest}` : "no exit code"}, OSC ${oscNum})`
    return `${step.words} (OSC ${oscNum})`
  }
  const oscArg = /^ESC \](9999|99991|7110|633|9);([^ ]+(?: [^ ]+)*) (?:BEL|ESC \\)$/.exec(code)
  if (oscArg) {
    const val = oscArg[2]!.replace(/^P;Cwd=/, "")
    if (val.length > 0 && val.length <= 36) return `${step.words} (“${val}”)`
  }
  const osc7 = /^ESC \]7;file:\/\/[^/\s]*(\/[^ ]+) (?:BEL|ESC \\)$/.exec(code)
  if (osc7) {
    const tail = osc7[1]!.split("/").filter(Boolean).pop()
    if (tail && tail.length <= 32) return `${step.words} (“${tail}”)`
  }
  const decrqss = /^ESC P \$ q ([^ ]+) ESC \\$/.exec(code)
  if (decrqss) {
    return `${step.words} (“${decrqss[1]}”)`
  }
  return undefined
}

/**
 * When a card has two different commands with the same step words, name the distinguishing value cleanly in plain words
 * (never a raw rgb: code; hex #rrggbb only where a color has no plain name) (#34529 Piece 73).
 */
function disambiguateRepeatedSteps(model: CardModel): CardModel {
  const norm = (c: string) =>
    c
      .trim()
      .replace(/\s*×\d+$/, "")
      .replace(/^ESC \[ H$/, "ESC [ 1;1 H")
  const groups = new Map<string, Set<string>>()
  for (const step of model.steps) {
    const code = norm(step.fullCode ?? step.code ?? "")
    if (!code || step.words === "Print text") continue
    const bucket = groups.get(step.words) ?? new Set<string>()
    bucket.add(code)
    groups.set(step.words, bucket)
  }
  const colliding = new Set<string>()
  for (const [words, codes] of groups) {
    if (codes.size >= 2) colliding.add(words)
  }
  if (colliding.size === 0) return model
  const stripEnding = (c: string) => c.replace(/ (?:BEL|ESC \\)$/, "")
  const endingOnly = new Set<string>()
  for (const words of colliding) {
    const codes = [...groups.get(words)!]
    const distinctPayloads = new Set(codes.map(stripEnding))
    if (distinctPayloads.size === 1 && codes.every((c) => / (?:BEL|ESC \\)$/.test(c))) {
      const sampleLabels = new Set(
        model.steps
          .filter((step) => step.words === words)
          .map((step) => disambiguateStep(step))
          .filter((label): label is string => Boolean(label)),
      )
      if (sampleLabels.size === 1) endingOnly.add(words)
    }
  }
  let changed = false
  const steps = model.steps.map((step) => {
    if (!colliding.has(step.words)) return step
    if (endingOnly.has(step.words)) {
      const code = norm(step.fullCode ?? step.code ?? "")
      const ending = code.endsWith(" BEL") ? "ended with BEL" : code.endsWith(" ESC \\") ? "ended with ESC \\" : ""
      if (!ending) return step
      changed = true
      return { ...step, words: `${step.words}, ${ending}` }
    }
    const nextWords = disambiguateStep(step)
    if (!nextWords || nextWords === step.words) return step
    changed = true
    return { ...step, words: nextWords }
  })
  return changed ? { ...model, steps } : model
}

const LIBRARY_MOUSE_MODE: Readonly<Record<string, readonly [name: string, mode: number]>> = {
  "input.button-event-mouse": ["mouse drag reporting", 1002],
  "input.pixel-mouse": ["pixel mouse mode", 1016],
  "input.urxvt-mouse": ["urxvt mouse mode", 1015],
  "input.x10-mouse": ["X10 mouse reporting", 9],
}

/**
 * A library whose app sends the clicks was only asked whether it knows the mode, beside a made-up mode (#48916). No
 * click was made, so the card says that and marks the question asked while the mode was on. Alacritty's runs from
 * before keep that question under "targetAfter".
 */
export function libraryMouseModeIsSaid(
  model: CardModel,
  featureId: string,
  kind: string | undefined,
  stored: string,
): CardModel {
  const [name, mode] = LIBRARY_MOUSE_MODE[featureId] ?? []
  if (kind !== "lib" || !mode || !model.verdict || !/"(?:madeUp|targetAfter)":/.test(stored)) return model
  const ok = model.verdict.tone === "ok"
  const what = `${name} (mode ${mode})`
  const words = `The library ${ok ? "knows" : "doesn’t know"} ${what}`
  const asks = model.steps.some((step) => step.result && step.code === `ESC [ ?${mode} $ p`)
  const on = model.steps.findIndex((step) => step.code === `ESC [ ?${mode} h`)
  const at = asks ? model.steps.findIndex((step, index) => index > on && step.code === `ESC [ ?${mode} $ p`) : on
  const { value: _value, ...received } = model.received ?? {}
  return {
    ...model,
    steps:
      on < 0 || at < 0
        ? model.steps
        : model.steps.map((step, index) => {
            const { result: _result, underTest: _underTest, ...rest } = step
            return index === at ? { ...rest, underTest: true, result: ok ? "pass" : "fail" } : rest
          }),
    expected: { words: `The library knows ${what}` },
    received: { ...received, words, ownSentence: true },
    verdict: { tone: model.verdict.tone, text: `${words}.` },
    closing: `${words}.`,
    topLine: words,
  }
}

/**
 * #34529 Piece 83.4 (vterm.js DECRQSS): all three changeable settings (SGR, DECSTBM, DECSCUSR) refused with 0$r
 * and the only answered setting (DECSCL) stayed the exact same reply after a change attempt.
 * Keeps Expected unchanged, sets Actual/Verdict in {who} form, and marks each question step with its refusal/reply.
 */
function decrqssConstantLevelNamesItsFailure(model: CardModel, input: BuildCardInput): CardModel {
  if (input.featureId !== "device.decrqss" || !model.measured || model.verdict?.tone !== "no") return model
  const rawReplies =
    typeof input.parserState === "string"
      ? input.parserState
      : (input.exchange?.events ?? [])
          .filter((e) => e.kind === "query" && typeof e.match?.[0] === "string")
          .map((e) => e.match![0])
          .join("")
  const frames = [...rawReplies.matchAll(/\x1bP[01]\$r[^\x1b]*\x1b\\/g)].map((m) => m[0])
  if (frames.length !== 5) return model
  const [f0, f1, f2, f3, f4] = frames as [string, string, string, string, string]
  const refusal = "\x1bP0$r\x1b\\"
  const levelRe = /^\x1bP1\$r\d+;\d+"p\x1b\\$/
  if (f0 !== refusal || f1 !== refusal || f4 !== refusal || !levelRe.test(f2) || f3 !== f2) return model

  const who =
    input.subjectKind === "lib" ? "The library" : input.subjectKind === "mux" ? "The multiplexer" : "The terminal"
  const said = `${who} answers that it can't report these settings. The only one it reports never changes`
  const levelFormatted = formatControlBytes(f2)
  const stepNotes = [
    "Refused (ESC P 0 $ r ESC \\)",
    "Refused (ESC P 0 $ r ESC \\)",
    `Answered ${levelFormatted}`,
    `Still answered ${levelFormatted}`,
    "Refused (ESC P 0 $ r ESC \\)",
  ]
  let qIdx = 0
  const steps = model.steps.map((step) => {
    const { result: _drop, ...clean } = step
    const code = step.fullCode ?? step.code
    if (/^ESC P \$ q /.test(code) && qIdx < stepNotes.length) {
      const note = stepNotes[qIdx]!
      const isLastRefusal = qIdx === 4
      qIdx += 1
      return { ...clean, note, ...(isLastRefusal ? { result: "fail" as const } : {}) }
    }
    return clean
  })
  return {
    ...model,
    steps,
    received: { words: said, code: "ESC P 0 $ r ESC \\" },
    verdict: { tone: "no", text: `${said}.` },
    closing: `${said}.`,
  }
}

/** Mode 1005 widens the window before clicking past column 95; insert that step from this run's CSI 18 t answers (#34529). */
function utf8MouseNamesItsWidening(model: CardModel, featureId: string, events: readonly TraceEvent[] = []): CardModel {
  if (featureId !== "modes.utf8-mouse-1005" || !model.measured || model.steps.length === 0) return model
  const beforeWrite = events.findIndex((event) => event.kind === "write")
  const setupEvents = beforeWrite >= 0 ? events.slice(0, beforeWrite) : events
  const widths = setupEvents.flatMap((event) => {
    const size = event.sequence?.startsWith("\x1b[18t") ? /^\x1b\[8;\d+;(\d+)t/.exec(event.match?.[0] ?? "") : null
    return size ? [Number(size[1])] : []
  })
  if (widths.length < 2) return model
  const from = widths[0]!
  const to = widths[widths.length - 1]!
  if (to <= from) return model
  const sizeStep = model.steps.findIndex((step) => step.code === "ESC [ 18 t")
  if (sizeStep < 0) return model
  const steps = [...model.steps]
  steps.splice(sizeStep + 1, 0, { num: 0, code: "", words: `Widen the window from ${from} to ${to} columns` })
  return { ...model, steps: steps.map((step, index) => ({ ...step, num: index + 1 })) }
}

export function buildCardModel(input: BuildCardInput): CardModel {
  const partWords = input.subjectKind === "lib" ? undefined : alternateScreenWords(input.featureId, input.captures)
  const card = buildCardModelInner(input, partWords)
  // The feature-wide sentence describes only one of the alternate screen checks.
  if (partWords && card.verdict && card.received?.ownSentence) {
    const text = card.received.words + "."
    return shortListSaysSo(
      applyTopLine({ ...card, verdict: { ...card.verdict, text }, closing: text }, input.featureId, true),
      input.exchange,
    )
  }
  const model = nameOwnKey(
    applyTestSentences(
      card,
      input.featureId,
      input.subjectKind,
      input.shortSubjectName,
      input.declaredSequence,
      input.captures?.textInvisible ? "text-invisible" : storedRead(input.featureId, input.parserState),
      fromOlderTest(input),
      input.traceEvidence ?? input.exchange?.evidence,
    ),
    input.featureId,
  )
  // F10, F15, F17, F18 (@cpo/term, repairs-1225-3): these sentences are decided by the run's own stored strings — the
  // cell's assertions and the result's reason — and each takes the first that carries its shape, because a cell holds
  // the assertions of its whole probe, not only this feature's.
  const observeds = [
    input.reason ?? "",
    ...(input.exchange?.assertions ?? []).map((one) => one.observed ?? ""),
    ...(input.traceEvidence ?? []),
  ]
  const joined = observeds.join("\n")
  const pick = (needle: string) => observeds.find((one) => one.includes(needle))
  const steps: readonly ((m: CardModel) => CardModel)[] = [
    (m) => showDecidingRead(m, input.featureId, input.exchange?.assertions?.[0]?.expected),
    (m) =>
      cursorRestoreNamesItsFailure(
        m,
        input.featureId,
        input.exchange?.assertions?.[0]?.observed,
        input.exchange?.events,
        input.subjectKind,
      ),
    (m) =>
      muxTokenPassedOnNamesItsFailure(
        m,
        input.featureId,
        input.exchange?.assertions?.[0]?.observed,
        input.shortSubjectName,
      ),
    (m) => muxForwardingNamesItsFailure(m, input.featureId, input.exchange?.evidence, input.subjectKind),
    (m) => consoleReportNamesItsFailure(m, input.exchange?.evidence),
    (m) => editorLogNamesItsFailure(m, input.exchange?.evidence),
    (m) => linkClicksAreShown(m, input.featureId, input.exchange?.evidence ?? input.traceEvidence),
    (m) => selectedTextIsShown(m, input.exchange?.evidence ?? input.traceEvidence),
    (m) => themeSwitchesAreShown(m, input.exchange?.evidence ?? input.traceEvidence),
    (m) => warpFolderTabsAreShown(m, input.featureId, input.exchange?.evidence ?? input.traceEvidence),
    (m) => notificationNamesItsDelivery(m, input.assertionType, input.exchange?.evidence),
    (m) => columnSwitchNamesItsWidth(m, input.featureId),
    (m) => osc66NamesItsAnsweredRead(m, input.featureId, input.exchange?.assertions?.[0]?.expected),
    (m) => picturePlaceholderNamesItsFailure(m, input.exchange),
    (m) => variationSelectorNamesItsFailure(m, input.featureId, input.exchange?.events),
    (m) => reverseWrapNamesItsFailure(m, input.featureId, input.exchange?.assertions?.[0]?.observed),
    (m) => decsaceNamesItsFailure(m, input.featureId, input.exchange?.assertions?.[0]?.observed),
    (m) => altScrollNamesItsFailure(m, input.featureId, input.exchange?.assertions?.[0]?.observed),
    (m) => wheelSaysWhatItSent(m, input.featureId, input.exchange?.events),
    (m) =>
      osc1IconNamesItsFailure(
        m,
        input.featureId,
        pick('"iconAfter"') ?? input.traceEvidence?.join(" ") ?? input.reason,
      ),
    (m) => osc0IconTitleNamesItsFailure(m, input.featureId, pick('"titleAfter"')),
    (m) => cornerSaysWhatWorked(m, input.featureId, input.exchange?.events),
    (m) => graphicsRefusalIsQuoted(m, input.featureId, input.traceEvidence),
    (m) => decorateStrips(m, input.featureId),
    (m) => showRealReply(m, input),
    (m) => csiUNamesItsCommand(m, input.featureId, pick('"command"') ?? pick('"report"')),
    (m) => applyTopLine(m, input.featureId, input.hasPicture === true),
    (m) => saidOsc99OtherForm(m, input),
    (m) => marginPrintCarriesTheMark(m, input.featureId),
    (m) => clipboardReadNamesItsFixture(m, input.featureId, input.subjectKind, input.exchange, input.traceEvidence),
    (m) => kittyKeyReportNamesItsDelivery(m, input.featureId, pick('"flags"')),
    (m) => imageQueryNamesNoReply(m, input.featureId, joined, input.subjectKind),
    (m) => alwaysOffModeNamesItsAnswer(m, input.featureId, joined),
    (m) => sixelIdNamesItsReply(m, input.featureId, joined, input.subjectKind),
    (m) => da3AnsweredWithDa1NamesItsReply(m, input.featureId, input.traceEvidence ?? input.exchange?.evidence),
    (m) => decrqssConstantLevelNamesItsFailure(m, input),
    (m) => modifyOtherKeysNamesItsPlainKey(m, input.featureId, pick('"ctrlA"')),
    (m) => tabNamesItsMissedStop(m, input.featureId, pick('"cell"'), input.subjectKind),
    (m) =>
      resetColorNamesItsSamePicture(
        m,
        input.featureId,
        pick('"regionDigest"') ?? pick('"control"') ?? input.traceEvidence?.join(" ") ?? input.reason,
      ),
    (m) => onlyLongReportsPrint(m, input.featureId, input.exchange?.events),
    (m) => x10MouseShowsItsCommand(m, input.featureId, input.exchange?.events),
    (m) => modeStateNamesItsMode(m, input.featureId),
    (m) => kittyKeyArrived(m, input.featureId, input.subjectKind, input.assertionType, input.parserState),
    (m) => librarySaysItInWords(m, input.featureId, input.subjectKind, input.parserState),
    (m) => reverseWrapShowsTheWrap(m, input.featureId),
    (m) => reverseWrapMarksWhatDecided(m, input.featureId, input.exchange?.assertions?.[0]?.observed),
    (m) => utf8ClickShowsItsBytes(m, input.featureId, input.exchange?.events ?? []),
    (m) => utf8MouseNamesItsWidening(m, input.featureId, input.exchange?.events),
    (m) => passedReplySaysWhy(m, input.featureId, input.exchange?.events),
    (m) => enterPassesByTheWayBack(m, input.featureId, input.hasPicture === true),
    (m) => marksTheRoundItShows(m, input.featureId, input.subjectKind, input.exchange?.events),
    (m) => decrpmMarksTheAnsweredQuestion(m, input.featureId),
    (m) => storedProgressInOneLine(m, input.featureId),
    (m) => theQuestionCarriesTheCross(m, input.featureId),
    (m) => theAnsweredQuestionIsMarked(m, input.featureId),
    (m) => theProvingCommandCarriesTheMark(m, input.featureId, input.hasPicture === true),
    (m) => theLibraryHandsTheCopyOver(m, input.featureId, input.subjectKind),
    (m) => theAnswerSpeaksForItself(m, input.featureId, input.subjectKind),
    (m) => theTestedCommandCarriesTheMark(m, input.featureId),
    (m) => theDecidingTryIsMarked(m, input.featureId),
    (m) => unchangedRowsAreSaid(m, input.featureId, input.subjectKind, input.parserState),
    (m) => passWithoutAnAnswer(m, input.featureId, input.subjectKind, input.parserState),
    (m) => poppedTitleAlone(m, input.featureId),
    (m) =>
      theBrokenLineStays(
        m,
        input.featureId,
        input.hasPicture === true,
        input.exchange?.evidence ?? input.traceEvidence ?? [],
        input.exchange?.events,
      ),
    (m) => touchingLinesAreNamed(m, input.featureId, input.shortSubjectName ?? input.subjectName ?? ""),
    (m) =>
      // Neither line says anything the sentence or the rows under it don't.
      m.verdict?.tone === "ok" &&
      /^(?:It showed the expected result$|Working folder updated to test text$|Rows \d+–\d+ show .*…$)/.test(
        m.received?.value ?? "",
      )
        ? { ...m, received: { ...m.received, value: undefined } }
        : m,
    (m) =>
      passedPictureSaysWhatChanged(
        m,
        input.featureId,
        input.subjectKind,
        input.hasPicture === true || Boolean(input.captures?.textCells),
        input.exchange?.events,
      ),
    (m) => disambiguateRepeatedSteps(m),
    (m) => longLineSaysItsMode(m, input.featureId, input.exchange?.evidence ?? input.traceEvidence),
    (m) =>
      passedRunSaysWhatItCompared(
        m,
        input.featureId,
        input.subjectKind,
        input.exchange?.evidence ?? input.traceEvidence ?? [],
        input.exchange?.events,
      ),
    (m) => bothExtentsAreExpected(m, input.featureId, input.subjectKind),
    (m) => anUnsetModeOnlyAnswered(m, input.subjectKind, input.parserState, input.exchange),
    (m) => libraryMouseModeIsSaid(m, input.featureId, input.subjectKind, joined),
  ]
  const landed = storedRunSaysWhatItMeasured(
    steps.reduce((m, step) => step(m), model),
    input,
  )
  const judged =
    landed.unknownCommand === "terminal-unknown" || landed.unknownCommand === "terminal-ignored"
      ? landed
      : runSentence(
          landed,
          input.featureId,
          input.subjectKind,
          storedWords(input, joined),
          storedChecks(input),
        )
  // #34529 Piece 119: picture-decided cards (Warp kitty-graphics.transmit, conhost OSC 12) say what was seen, never "answers".
  const pictureWorded = (() => {
    if (input.assertionType !== "screenshot" || judged.verdict?.tone !== "ok" || !judged.expected || !judged.received) {
      return judged
    }
    const words =
      input.featureId === "extensions.kitty-graphics.transmit"
        ? "The image is on the screen"
        : input.featureId === "extensions.osc12-cursor-color"
          ? "The cursor changes color"
          : input.featureId === "extensions.osc4-palette"
            ? "The palette color changes on screen"
            : input.featureId === "extensions.osc10-fg-color" || input.featureId === "extensions.osc21-kitty-color"
              ? "The text color changes on screen"
              : input.featureId === "extensions.osc11-bg-color"
                ? "The background color changes on screen"
                : undefined
    if (!words) return judged
    return {
      ...judged,
      expected: { ...judged.expected, words },
      received: { ...judged.received, words },
      verdict: { ...judged.verdict, text: `${words}.` },
      closing: `${words}.`,
      ...(judged.topLine !== undefined ? { topLine: words } : {}),
    }
  })()
  // #34529 Piece 126 item 7: color resets and color stacks say "The original/saved color is back" only where a picture
  // or cell readback showed it; where only the query reply was read, say "It reports the original/saved color again".
  const colorWorded = colorResetReplySaysReports(pictureWorded, input)
  // #34529 Piece 119: XTGETTCAP asking for Ms (clipboard) never shows Kitty's TN (544e) example, and mux no-pass Expected matches Actual.
  const aligned = (() => {
    let next = colorWorded
    if (
      input.featureId === "device.xtgettcap" &&
      next.expected?.code !== undefined &&
      /\bMs\b/.test(next.expected.words) &&
      !/4d73/i.test(next.expected.code)
    ) {
      const { code: _c, fullCode: _fc, codeNote: _cn, differs: _d, ...plainExp } = next.expected
      next = { ...next, expected: plainExp }
    }
    if (
      input.subjectKind === "mux" &&
      next.received?.words === "The multiplexer doesn’t pass the command on" &&
      next.expected !== undefined &&
      !/^The multiplexer passes .+ on$/.test(next.expected.words)
    ) {
      next = { ...next, expected: { words: "The multiplexer passes the command on" } }
    }
    return next
  })()
  const named = theWidthIsReadAtTheSample(
    expectedEndsLikeTheReply(
      stepsSayWhatTheyDo(dualScreenMouseSteps(aligned, input), input.featureId, input.subjectKind),
    ),
    input.featureId,
  )
  const clicked = linkClickCarriesTheMark(withoutUnmadeClick(named, storedChecks(input)), input.featureId)
  const evidence = input.exchange?.evidence ?? input.traceEvidence
  const noted = syncOutputSelfReleaseNote(clicked, input, evidence)
  return shortListSaysSo(
    reflowTellsItsTwoTries(noted, input.featureId, evidence, input.exchange?.events),
    input.exchange,
  )
}

const COLOR_RESET_REPLY_IDS = new Set([
  "extensions.osc104-reset-palette",
  "extensions.osc110-reset-fg",
  "extensions.osc111-reset-bg",
  "extensions.osc112-reset-cursor",
  "extensions.osc113-reset-pointer-fg",
  "extensions.osc114-reset-pointer-bg",
  "extensions.osc117-reset-highlight-bg",
  "extensions.osc119-reset-highlight-fg",
])
const COLOR_STACK_REPLY_IDS = new Set([
  "extensions.osc30001-color-stack-push",
  "extensions.osc30101-color-stack-pop",
  "modes.xtpushcolors",
  "modes.xtpopcolors",
])

/**
 * #34529 Piece 126 item 7: "The original color is back" / "The saved color is back" belongs only to picture or cell
 * readback runs; when only the color query reply was checked (`assertionType === "query_reply"`), the card says
 * "It reports the original color again" / "It reports the saved color again".
 */
function colorResetReplySaysReports(model: CardModel, input: BuildCardInput): CardModel {
  if (input.assertionType !== "query_reply" || !model.verdict) return model
  const isReset = COLOR_RESET_REPLY_IDS.has(input.featureId)
  const isStack = COLOR_STACK_REPLY_IDS.has(input.featureId)
  if (!isReset && !isStack) return model
  const pictureYes = isStack ? "The saved color is back" : "The original color is back"
  const pictureNo = isStack ? "The saved color isn’t back" : "The original color isn’t back"
  const reported = isStack ? "It reports the saved color again" : "It reports the original color again"
  const notReported = isStack ? "It doesn’t report the saved color again" : "It doesn’t report the original color again"
  if (model.verdict.tone === "ok") {
    if (model.expected?.words !== pictureYes && model.received?.words !== pictureYes) return model
    return {
      ...model,
      ...(model.expected ? { expected: { ...model.expected, words: reported } } : {}),
      ...(model.received ? { received: { ...model.received, words: reported } } : {}),
      verdict: { ...model.verdict, text: `${reported}.` },
      closing: `${reported}.`,
      ...(model.topLine !== undefined ? { topLine: reported } : {}),
    }
  }
  if (model.verdict.tone === "no") {
    const nextExpected =
      model.expected?.words === pictureYes ? { ...model.expected, words: reported } : model.expected
    const replaceReceived = model.received?.words === pictureNo
    const nextReceived = replaceReceived ? { ...model.received!, words: notReported } : model.received
    if (nextExpected === model.expected && !replaceReceived) return model
    return {
      ...model,
      ...(nextExpected ? { expected: nextExpected } : {}),
      ...(nextReceived ? { received: nextReceived } : {}),
      ...(replaceReceived
        ? {
            verdict: { ...model.verdict, text: `${notReported}.` },
            closing: `${notReported}.`,
            ...(model.topLine !== undefined ? { topLine: notReported } : {}),
          }
        : {}),
    }
  }
  return model
}

/** When a passing synchronized-output run measured a self-release timeout, keep it as a small note under Actual without altering the green sentence (#34529 Piece 111b). */
function syncOutputSelfReleaseNote(
  model: CardModel,
  input: BuildCardInput,
  evidence: readonly string[] | undefined,
): CardModel {
  if (input.featureId !== "modes.synchronized-output" || model.verdict?.tone !== "ok" || !model.received) return model
  if (model.received.codeNote) return model
  const ms = (evidence ?? [])
    .map((line) => /left open, the app lets go by itself after about (\d+) ms\./.exec(line)?.[1])
    .find(Boolean)
  if (!ms) return model
  return {
    ...model,
    received: {
      ...model.received,
      codeNote: `If the mode stays on, the output appears by itself after about ${ms} ms`,
    },
  }
}

/** The width tests judge the answer right after the character; the "A" and the question after it only prove that the terminal went on. */
function theWidthIsReadAtTheSample(model: CardModel, featureId: string | undefined): CardModel {
  if (
    !featureId ||
    !/^(?:text\.wide\.|text\.combining$|unicode\.(?:grapheme-cursor|east-asian-ambiguous)$)/.test(featureId)
  )
    return model
  const { steps, expected, received } = model
  const late = steps.findIndex((step) => step.result !== undefined)
  const [asked, letter] = [steps[late - 2], steps[late - 1]]
  const column = /^Ask where the cursor is → “At 1;(\d+)”$/.exec(asked?.words ?? "")?.[1]
  if (steps[late]?.words !== "Ask where the cursor is" || letter?.words !== "Print text" || letter.code !== "A")
    return model
  const after = Number(column) + 1
  if (!column || !received?.code || !new RegExp(`\\[ 1;${after} R$`).test(received.code)) return model
  // Both sides stood one letter further right.
  const back = <T extends { code?: string; value?: string }>(side: T): T => ({
    ...side,
    code: side.code?.replace(
      /(\[ 1;)(\d+)( R)$/,
      (_, a: string, n: string, b: string) => a + String(Number(n) - 1) + b,
    ),
  })
  // Some terminals give the wide form only after the program has asked for it, so the result says so.
  const asks = steps.slice(0, late).findLast((step) => /UnicodeVersion=/.test(step.code ?? ""))
  const condition = /UnicodeVersion=14/.test(asks?.code ?? "") ? " after UnicodeVersion=14" : ""
  const seen = back(received)
  const { result, underTest, words, ...rest } = steps[late]!
  return {
    ...model,
    expected: expected && back(expected),
    received: {
      ...seen,
      codeNote: `Cursor in row 1, column ${column}${condition}`,
      ...(seen.cursor ? { cursor: { row: 1, column: Number(column) } } : {}),
    },
    steps: steps.map((step, index) =>
      index === late - 2
        ? { ...step, words, result, ...(underTest ? { underTest } : {}) }
        : index === late
          ? { ...rest, words: `${words} → “At 1;${after}”` }
          : step,
    ),
  }
}

/** A reply may end with BEL or ST; the example under Expected ends like the reply beside it, or that reads as a difference. */
function expectedEndsLikeTheReply(model: CardModel): CardModel {
  const { expected, received } = model
  if (!expected?.code?.endsWith(" BEL") || !received?.code?.endsWith(" ESC \\")) return model
  return { ...model, expected: { ...expected, code: expected.code.replace(/ BEL$/, " ESC \\") } }
}

/** A library that reports the prompt mark itself as unknown was never clicked. */
function withoutUnmadeClick(model: CardModel, checks: string): CardModel {
  if (!/library's own report carries this exact code/.test(checks)) return model
  const { words } = UNSENT_ACTION["input.kitty-click-events"]!
  const steps = model.steps.filter((step) => step.code || step.words !== words)
  return steps.length === model.steps.length ? model : { ...model, steps }
}

/** What a step list may leave out: moves, clears, resets, and the second time the same command was sent. */
const SETUP = /^ESC (?:\[ (?:[\d;]* ?[HABCDGdfJKm]|\?\d+ [hl]|[\d;]* ?r|!p)|c|[78DEM])$/

/** A reader who repeats the listed steps gets another result when we left some out, so the card says that we did. */
export function shortListSaysSo(
  model: CardModel,
  exchange: { readonly writes?: readonly string[]; readonly events?: readonly TraceEvent[] } | undefined,
): CardModel {
  if (model.steps.length === 0 || !exchange) return model
  const events = (exchange.events ?? []).flatMap((event) =>
    event.kind === "write" || event.kind === "query" ? [event.sequence ?? ""] : [],
  )
  const sent = new Map<string, number>()
  for (const raw of [...(events.length ? events : (exchange.writes ?? []))].filter(
    (one) => !isCollectorScaffoldingWrite(one),
  )) {
    for (const part of splitRawCommands(raw)) {
      if (part.isText) continue
      const code = formatControlBytes(part.raw)
      sent.set(code, (sent.get(code) ?? 0) + 1)
    }
  }
  const listed = model.steps.map((step) => step.fullCode ?? step.code)
  const leftOut = [...sent].some(([code, times]) => {
    const shown = listed.reduce((n, one) => {
      const repeat = Number(/ ×(\d+)$/.exec(one)?.[1] ?? 1)
      return n + (one.includes(code) ? (one.split(code).length - 1) * repeat : 0)
    }, 0)
    return shown < times && (SETUP.test(code) || shown > 0)
  })
  return leftOut ? { ...model, stepsNote: STEPS_SHORT_NOTE } : model
}

/**
 * Item 5: visual CSS specimen for the "Expected" panel next to a screen-captured crop
 * for the 23 SGR/color features (Cut (a): non-SGR features show the single screen crop + closing sentence).
 */
export function expectedVisualSpecimen(
  featureId: string,
  steps: readonly CardStepRow[] = [],
): ExpectedVisual | undefined {
  const sample = "AaBb 0123456789 - terminal text"
  // The drawing has the color the run asked for: the test's indexed colors are among the first eight. Any other index
  // gets the text's color, never a made-up one.
  const index = steps.map((step) => /ESC \[ 58[:;]5[:;]([1-6])\b/.exec(step.fullCode ?? step.code)?.[1]).find(Boolean)
  const indexed =
    ["", "#cd3131", "#0dbc79", "#e5e510", "#3b8eea", "#bc3fbc", "#11a8cd"][Number(index ?? 0)] || undefined
  switch (featureId) {
    case "sgr.overline":
      return {
        text: sample,
        style: { textDecoration: "overline", textDecorationThickness: "2px" },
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
      return { text: sample, style: { textDecoration: "underline wavy" } }
    case "sgr.underline.dotted":
      return { text: sample, style: { textDecoration: "underline dotted", textDecorationThickness: "2px" } }
    case "sgr.underline.dashed":
      return { text: sample, style: { textDecoration: "underline dashed", textDecorationThickness: "2px" } }
    case "sgr.underline.color":
    case "sgr.underline-color-rgb":
      return {
        text: sample,
        style: { textDecoration: "underline", textDecorationColor: "#ff0080", textDecorationThickness: "2px" },
      }
    case "sgr.underline-color-indexed":
      return {
        text: sample,
        style: { textDecoration: "underline", textDecorationColor: indexed, textDecorationThickness: "2px" },
      }
    case "sgr.fg.truecolor":
    case "sgr.fg.256":
    case "sgr.fg.standard":
    case "sgr.fg.bright":
      return { text: sample, style: { color: "#f97316" } }
    case "sgr.bg.truecolor":
    case "sgr.bg.256":
    case "sgr.bg.standard":
      return {
        text: sample,
        style: { background: "#2563eb", color: "#ffffff", padding: "1px 4px", borderRadius: "2px" },
      }
    case "sgr.bg.bright":
      return {
        text: sample,
        style: { background: "#f14c4c", color: "#ffffff", padding: "1px 4px", borderRadius: "2px" },
      }
    case "charsets.dec-special":
      return { text: "q─q", style: { letterSpacing: "0.02em" }, caption: "The two outer letters stay q" }
    case "charsets.dec-line-drawing":
      return {
        text: "┘┐┌└─│j",
        style: { letterSpacing: "0.02em" },
        caption: "Box glyphs ┘┐┌└─│, then ASCII j after reset",
      }
    default:
      return undefined
  }
}
