/**
 * The one place a public card words its evidence (#37341; @cto b8e68da0, 0e2bbcf6, @cpo/term b5346b67).
 *
 * A run's stored record goes in; one or two plain sentences come out, built from the record's own values at
 * trace build time (run-trace.ts `currentTrace`). The evidence kinds are a closed set with one template each.
 * An unknown kind, or a field a template needs that the record does not hold, throws and names the probe id
 * and the kind: there is no fallback text and no placeholder.
 *
 * What a sentence may show is positive and per feature (`REPLY_SHAPES`, `APP_STATE_READS`, `OBSERVED_SHAPES`,
 * `ENVIRONMENT_READS`). A value is shown only when the probe wrote it (its nonce or its own test text) or when it
 * matches a shape declared for its feature. Any other value is described in words, with its size, and never
 * shown. A value whose feature declares no shape at all fails the build.
 */
import { createHash } from "node:crypto"
import type { ProbeStatus, ReplyFailureEvidence, ReplyFailureMatchState } from "../../packages/probe-defs/src/types.ts"
import { ENVIRONMENT_READS, describeOsc7501DetectionReply, formatControlBytes } from "./evidence-reader.ts"

/** The closed set of evidence kinds. Each has exactly one template in `TEMPLATES`. */
export const EVIDENCE_KINDS = [
  "byte-reply",
  "no-reply",
  "environment",
  "screen",
  "text-readback",
  "app-state",
  "notification",
  "untestable",
  "library-state",
  "reply-failure",
] as const
export type EvidenceKind = (typeof EVIDENCE_KINDS)[number]

/** A value on a card: shown as written, or described by its size because no declared shape admits it. */
export type CardValue = { shown: string } | { withheld: { bytes: number; ours: false } } | { absent: true }

export interface Region {
  top: number
  left: number
  bottom: number
  right: number
}

/** A query wait the terminal did not answer. Older runs kept no time limit for a timed-out read. */
export type Wait = { kind: "fence"; graceMs: number } | { kind: "limit"; ms?: number }

export type ScreenDetail =
  | { kind: "blink"; samples: number; spanMs: number }
  | { kind: "smooth-scroll"; settledRow: number; firstElapsedMs: number; throttledMs: number }
  /** How many operator pairs changed when they stood together, and the font, when the run named it. */
  | { kind: "ligatures"; pairs?: number; changed?: number; font?: string; fontVerified?: true }
  /** Two flags in an app: one character each, one picture over two characters, or the letters side by side (#34529). */
  | { kind: "flags"; drawn: "character" | "picture" | "letters"; font?: string }
  /** Light and dark, switched four times: a report with the mode on, or how the app showed that it followed (#34529). */
  | { kind: "theme-switch"; seen: "report" | "answer" | "background"; mux?: true }
  | {
      kind: "nearest-color"
      of: "images" | "erased" | "reversed"
      pairs: readonly { found: string; reference: string }[]
    }
  /** The app marks two lines by its own menu command; the test's command had two other lines of the same screen (#34529). */
  | { kind: "own-marks"; made: boolean }
  /** Scroll rate (DECSSCLS): jump mode vs 9 lines a second, watching whether a red band has already reached its row (#34529). */
  | { kind: "scroll-rate"; slowed: boolean; lines: number; settledRow: number }
  | { kind: "scroll-up"; stayedAtBottom: boolean }
  | { kind: "animation"; elapsedMs: number; refused: string | false; samplesEqual: boolean }
  | { kind: "reflow"; fromCols: number; toCols: number; shrink: string; grow: string }
  | { kind: "viewport-hold" }
  | { kind: "pointer"; unchanged: boolean }
  /** How long after the command the first picture was taken: a flash is over in about 100 ms. */
  | { kind: "flash"; firstSampleMs: number }
  | { kind: "placeholder"; same: boolean; ordinary: boolean; refused: string | false }
  | {
      kind: "bold-colour"
      /** What the bold sample showed after the set, beside plain text and a made-up command. */
      saw: "kept-set" | "kept-default" | "spread"
      /** False when the reset afterwards did not return the bold sample to its default frame. */
      resetRestored: boolean
    }
  | { kind: "altscreen-1047-empties" }
  | { kind: "tmux-client-sgr"; capability: "overline" | "usstyle" }

export type ScreenOutcome =
  | "unchanged"
  | "expected"
  | "plain"
  | "ignored"
  | "all-erased"
  | "walked"
  | "single-underline"
  | "plain-underline"
  | "changed"
  | "held"
  | "unrecorded"

export type EvidenceFacts =
  | { kind: "byte-reply"; queries: number; replies: CardValue[]; silent: Wait[] }
  | { kind: "no-reply"; queries: number; waits: Wait[]; readOnly: boolean }
  | {
      kind: "environment"
      variable: string
      launcher: "terminal" | "multiplexer"
      fresh: boolean
      value: CardValue
    }
  | {
      kind: "screen" | "text-readback"
      region?: Region
      outcome: ScreenOutcome
      /** Structured measurement detail when the screen comparison is not a single seed/after/expected triple. */
      detail?: ScreenDetail
      /** Where a text read came from: the app's own text snapshot (macOS) or the console host's buffer (Windows). */
      reader?: "app snapshot" | "console host"
    }
  | { kind: "app-state"; read: "readings"; surface: string; readings: Array<{ label: string; value: CardValue }> }
  | { kind: "app-state"; read: "sequence"; surface: string; set: number; matched: number; after: CardValue }
  | { kind: "app-state"; read: "counts"; surface: string; counts: Array<{ label: string; lines: number }> }
  | { kind: "app-state"; read: "mux-progress"; steps: Array<{ label: string; state: number; value: number | null }> }
  | { kind: "app-state"; read: "taskbar-progress"; pixels: number; notes: readonly string[] }
  | {
      kind: "app-state"
      read: "dual-screen-mouse"
      gesture: "drag" | "move"
      altCount: number
      altSample: string
      normalCount: number
      normalOutcome: "reported" | "press-release-only" | "key-only"
      normalSample?: string
    }
  | { kind: "app-state"; read: "links"; linked: number; carried: number; beside: number; leaked: number }
  | {
      kind: "app-state"
      read: "outer-log"
      command: string
      control: string
      sent: boolean
      controlArrived: boolean
      /** The setting this run turned on so that the title comes through, when it needed one. */
      titleSetting?: string
      /** Read from the bytes the outer terminal received: it answers this command itself, so its log can't tell. */
      fromBytes?: true
      /** Screen 5.0.3 alt-scroll: no second screen as delivered, so the wheel was tried on the one screen it has. */
      singleScreen?: true
      /** Screen 5.0.3 color-scheme reporting: CSI ? 996 n was silent, no CSI ? 997 report came, and mode 2031 did not reach the outer terminal. */
      schemeSilent?: true
    }
  | {
      kind: "app-state"
      read: "outer-reverse"
      route: "held" | "redrawn" | "both" | "late" | "drawn-only" | "none"
      restored: boolean
      reversed: boolean
    }
  | {
      kind: "app-state"
      read: "mux-outer-title"
      asks: "title-and-icon" | "icon" | "title" | "restore"
      title: boolean
      icon: boolean
      restored: boolean
      titleSetting?: string
    }
  | {
      kind: "app-state"
      read: "state"
      target: "unchanged" | "expected" | "other"
      control: "worked" | "failed"
      /** WezTerm's own record of prompt, input and output (#34529); for the whole set, which of A, B, C and D it reads. */
      zones?: readonly string[]
      mux?: true
    }
  | { kind: "app-state"; read: "report"; code: string; listed: boolean; controlListed: boolean }
  | { kind: "app-state"; read: "cursor"; command: string; control: string; reports: number; unchanged: number }
  | {
      kind: "app-state"
      read: "console-trace"
      commands: number
      editor?: readonly string[]
      iterm2?: true
      warp?: true
      alacritty?: true
      csi?: true
    }
  | { kind: "app-state"; read: "own-trace"; bodies: readonly string[]; parser?: true; noText?: true }
  /** Clicks on a word that carries the link, and on the same word without it (plain left click or Ctrl held, #34529). */
  | { kind: "app-state"; read: "link-clicks"; clicks: number; opened: boolean; gesture?: "click" | "ctrl-click" }
  /** macOS: clicks with Cmd held; a page of our own test noted each address that was opened (#34529). */
  | { kind: "app-state"; read: "mac-links"; clicks: number; double: boolean; opened: boolean }
  /** macOS: the title after two title commands, a made-up one and OSC 0 (#34529). */
  | { kind: "app-state"; read: "mac-title"; editor: boolean; set: boolean }
  /** macOS: where the text of OSC 1 showed, and which places were read for it (#34529). */
  | { kind: "app-state"; read: "mac-icon-title"; editor: boolean; places: readonly string[]; shown: MacIconPlace }
  /** macOS: the folder the app keeps after each of two folders was sent (#34529). */
  | { kind: "app-state"; read: "mac-folder"; followed: boolean }
  /** macOS, Warp: whether a new tab opens in the folder set by OSC 7 (#34529). */
  | { kind: "app-state"; read: "mac-folder-tab"; followed: boolean }
  /** macOS: rapid pictures of the window across our own brief flash, a made-up command, and OSC 555 (#34529). */
  | { kind: "app-state"; read: "mac-flash"; flashed: boolean }
  /** macOS: rapid pictures of nine scrolled lines with mode 4 on and off, order reversed once (#34529). */
  | { kind: "app-state"; read: "mac-smooth-scroll"; smooth: boolean; namedMode: boolean }
  /** macOS: rapid pictures of a colored block with synchronized output on and off, plus how long it holds left open (#34529). */
  | { kind: "app-state"; read: "mac-sync-output"; held: boolean; selfReleaseMs?: number }
  | { kind: "app-state"; read: "win-sync-output"; held: boolean; worstAppearedMs?: number; selfReleaseMs?: number }
  /** macOS, cmux: the window and the app's own progress after each command, beside its own way to show one (#34529). */
  | { kind: "app-state"; read: "mac-progress" }
  /** The view scrolled up, with new lines printed below it, once plainly and once inside a synchronized update (#34529). */
  | { kind: "app-state"; read: "held-view" }
  /** macOS, Warp: scrolled up with the mouse wheel, printed new lines, and checked whether the view held (#34529 Piece 68). */
  | { kind: "app-state"; read: "warp-wheel-hold"; held: boolean; snapped?: boolean; inSync?: boolean }
  /** macOS, Warp: lines written past the bottom and read back with the mouse wheel without reaching the end (#34529 Piece 68). */
  | { kind: "app-state"; read: "warp-wheel-history"; lines: number }
  /** macOS, Warp: mouse-wheel history before and after filling the alternate screen (#34529 Piece 68). */
  | { kind: "app-state"; read: "warp-wheel-alt-screen"; keptSeparate: boolean; lines: number }
  /** macOS, Warp: mouse-wheel history before and after ESC [ 3 J (#34529 Piece 68). */
  | { kind: "app-state"; read: "warp-wheel-erase"; erased: boolean; lines: number }
  | { kind: "app-state"; read: "warp-wheel-erase-painted"; lines: number; shiftRows: number }
  /** Direct app whose own source refuses Kitty animation commands silently while pictures show nothing moves (#34529). */
  | { kind: "app-state"; read: "animation-source-refusal" }
  /** Multiplexer that accepts Kitty animation commands and shows only the first frame (#34529 Piece 43 / Piece 91). */
  | { kind: "app-state"; read: "mux-animation-first-frame" }
  /** Whole-window pictures across 37%, 73%, 37% replay, clears, and made-up/plain controls (#34529). */
  | { kind: "app-state"; read: "osc9-progress-window" }
  /** XTGETXRES where every asked setting and a made-up control name answered "not set" (#34529). */
  | { kind: "app-state"; read: "xtgetxres-not-set"; names: readonly string[]; madeUp?: string }
  /** Tertiary DA (CSI = c) answered with the terminal's general ID (DA1) ahead of a DSR 5n fence (#34529). */
  | { kind: "app-state"; read: "da3-replied-da1"; reply: string }
  /** Cursor cell compared shown, hidden with DECTCEM, and restored (#34529). */
  | { kind: "app-state"; read: "cursor-hide"; row: number; col: number }
  /** Silent OSC reports checked against both cursor position and screen cells (#34529). */
  | { kind: "app-state"; read: "silent-osc-screen"; reports: number }
  /** Main-screen reflow across verified window shrink and grow (#34529). */
  | { kind: "app-state"; read: "reflow-ok"; fromCols: number; toCols: number; sameLine?: true }
  /** Held-viewport scrollback readings (non-wheel routes: accumulate, total-lines, alt-screen, erase, osc720) (#34529). */
  | { kind: "app-state"; read: "held-accumulate"; lines: number }
  | { kind: "app-state"; read: "held-total-lines"; growth: number }
  | { kind: "app-state"; read: "held-alt-screen"; lines: number; keptSeparate: boolean }
  | { kind: "app-state"; read: "held-erase"; erased: boolean }
  | { kind: "app-state"; read: "held-osc720"; scrolled: boolean; lines?: number }
  /** Multiplexer scrollback.viewport-hold-output: first visible line before/after ordinary and synchronized output (#34529 Piece 82.1 / Piece 91). */
  | {
      kind: "app-state"
      read: "mux-viewport-hold"
      held: boolean
      snapped: boolean
      inSync: boolean
      scrollAction: string
    }
  /** Herdr OSC 9;4 progress bar: unchanged whole window + outer log with window title and printed text (#34529 Piece 82.4 / Piece 131 (b)). */
  | { kind: "app-state"; read: "herdr-progress"; titleSetting?: string }
  /** Multiplexer DECSCLM smooth scrolling: outer log + 400-line equal pace times (#34529 Piece 82.7). */
  | {
      kind: "app-state"
      read: "outer-decsclm"
      pairs: readonly { readonly on: number; readonly off: number }[]
      control: string
      titleSetting?: string
    }
  /** VS Code / Cursor whole-window picture proof for extensions.notifications (OSC 9 vs OSC 99) (#34529 Piece 83.1). */
  | { kind: "app-state"; read: "editor-osc9" }
  /** Windows console OSC 52 clipboard read (BEL + ST, { reply: "cursor only", bytes }, clipboard intact, no new window) (#34529 Piece 83.2). */
  | { kind: "app-state"; read: "conhost-osc52-read" }
  /** Hosted Windows OSC 8 link probe (underline/plain/OSC 8/hover pictures + Ctrl+click + direct open) (#34529 Piece 83.3). */
  | { kind: "app-state"; read: "win-osc8-link"; opened: boolean }
  | { kind: "app-state"; read: "wheel-erase" }
  | { kind: "app-state"; read: "color-reset-pictures"; back: boolean; madeUp: boolean }
  | { kind: "app-state"; read: "counted-alt-screen"; before: number; after: number }
  /** Synchronized output basic cell-paint probe (with and without mode 2026) (#34529). */
  | { kind: "app-state"; read: "basic-sync-output"; held: boolean }
  /** DECSACE rectangle (2) vs normal (0) extent comparison on two rows (#34529). */
  | { kind: "app-state"; read: "decsace-extents" }
  /** OSC 112 cursor color reset compared against pre-color, made-up, and OSC 12 cells (#34529). */
  | { kind: "app-state"; read: "osc112-cursor-reset"; restored: boolean }
  /** OSC 22 pointer pixel capture with off-window move, made-up name, and crosshair (#34529). */
  | { kind: "app-state"; read: "osc22-pointer-pixels"; away: "outside" | "key" }
  /** DECSCLM marker-position samples against a paced scroll, or 400-line pace when mode 4 slows it (#34529). */
  | { kind: "app-state"; read: "decsclm-samples"; smooth?: true; answeredZero?: true }
  | { kind: "app-state"; read: "decsclm-pace"; pairs: readonly { readonly on: number; readonly off: number }[] }
  /** macOS: what the Mac's own sound output did after the app's bell and after the command (#34529). */
  | { kind: "app-state"; read: "mac-sound"; played: boolean }
  /** macOS: the shape of the mouse pointer over our window, asked from the system (#34529). */
  | { kind: "app-state"; read: "mac-pointer"; changed: boolean; both: boolean; resetName?: "text" | "default" }
  /** Shell marks read by a triple click, which selects only text of the same kind (Ghostty, cmux; #34529). */
  | { kind: "app-state"; read: "selected-text"; protocol: string; marks: number; cut: boolean }
  /** Shell marks read by narrowing a Herdr pane and reading the visible rows back (#34529 Piece 90). */
  | {
      kind: "app-state"
      read: "herdr-resize-mark"
      mark: "A" | "P" | "B" | "D" | "set-133" | "set-633"
      protocol: "133" | "633"
      worked: boolean
      setOutcomes?: readonly {
        readonly mark: string
        readonly outcome: "cleared-from-mark" | "cleared-input" | "kept-output"
      }[]
    }
  /** Whole prompt set decided No because its first mark A is No in the same run (#34529 Piece 81.4). */
  | { kind: "app-state"; read: "prompt-set-needs-a"; protocol: "133" | "633" }
  /** The clipboard after a write that changed nothing: still the text the run had put there itself. */
  | { kind: "app-state"; read: "clipboard-kept" }
  /** `listed`: read from the app's own list of notifications, not on the desktop. */
  | { kind: "notification"; text: CardValue; delivered: boolean; deadlineMs: number; listed?: true; forms?: number }
  | { kind: "untestable"; sent: number; answered: number; reasonCode?: string; warpPromptLogged?: true }
  | { kind: "library-state"; state: CardValue | { block: true }; clipboardHeld?: true }
  | {
      kind: "reply-failure"
      producer: "TTY" | "headless"
      attempts: Array<{
        sent: CardValue
        received: CardValue
        timeoutMs: number | null
        matchState: ReplyFailureMatchState
      }>
    }

export type MacIconPlace = "title" | "beside" | "tab" | "window" | "tab and window" | "none"

/** One stored query as the run kept it (read windows are never read here). */
export interface StoredQuery {
  sequence: string
  reason?: string
  match?: string[] | null
  timeoutMs?: number
  sentinel?: { graceMs?: number } | null
}

/** One result's stored record: everything a template may read, nothing it may print without a shape. */
export interface StoredEvidence {
  runId: string
  featureId: string
  subjectKind: string
  /** The program's id, for sentences that name a setting of its own. */
  subjectId?: string
  /** The subject's operating system, as the run recorded it. */
  os: string | null
  status: ProbeStatus
  assertionType?: string
  reasonCode?: string
  /** The kinds of the frames the result cites (`pixels`, `text-cells`). */
  frameKinds: readonly string[]
  /** The stored exchange: what the probe wrote and asked. */
  writes: readonly string[]
  queries: readonly StoredQuery[]
  /** Other stored keys of the exchange (captures, clipboard, titleReads). */
  exchangeExtra: Readonly<Record<string, unknown>>
  /** The parsed `<feature>.callbackResponse`, when the run stored one. */
  callback?: unknown
  /** A headless library's parser state, read windows removed. */
  parserState?: unknown
  assertions: ReadonlyArray<{ kind: string; expected: string; observed: string }>
  /** Structured reply-failure fields attached to a marked test (#37342). */
  replyFailure?: ReplyFailureEvidence
}

function fail(stored: Pick<StoredEvidence, "featureId" | "runId">, kind: string, what: string): never {
  throw new Error(`evidence for ${stored.featureId} (kind ${kind}) in run ${stored.runId}: ${what}`)
}

/** The words a terminal refused a Kitty graphics command with: "ENOTSUPPORTED:animation is not supported". */
function refusalWords(match: unknown): string | false {
  const parts = Array.isArray(match) ? match.filter((part): part is string => typeof part === "string") : []
  const words = parts.map((part) => /ENOTSUPPORTED(?::([^\x1b]+))?/.exec(part)).find(Boolean)
  return words ? words[1]?.trim() || "ENOTSUPPORTED" : false
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}

function at(value: unknown, path: string): unknown {
  let node = value
  for (const key of path.split(".")) {
    if (!isRecord(node)) return undefined
    node = node[key]
  }
  return node
}

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex")
const bytes = (text: string) => new TextEncoder().encode(text).length
const withheld = (text: string): CardValue => ({ withheld: { bytes: bytes(text), ours: false } })

// ---------------------------------------------------------------------------------------------------------
// What a card may show (@cto 0e2bbcf6): positive, per feature.
// ---------------------------------------------------------------------------------------------------------

/**
 * Closed control-reply grammar: CSI reports, SS3 keys, DECRQSS/DECCKSR status strings, OSC colour, pointer-shape
 * and number reports, iTerm2 cell-size and capability reports, X10 mouse reports, and at most two typed characters (a key the probe pressed). Titles,
 * paths, clipboard text, unit IDs and free text do not fit.
 */
const CONTROL_TOKEN = new RegExp(
  [
    // X10 mouse first: its three coordinate bytes follow a final byte a CSI report would end on.
    /\x1b\[M[\s\S]{3}/.source,
    /\x1b\[[<=>?]?[0-9;:]*[ -/]*[@-~]/.source,
    /\x1bO[@-~]/.source,
    /\x1bP[0-9]{0,3}(?:\$r(?:[0-9;:]*[ -/]*[@-~]){0,3}|!~[0-9A-Fa-f]*)\x1b\\/.source,
    /\x1b\][0-9]+(?:;[0-9]+)?;(?:[a-z_]+=)?(?:rgb:[0-9a-fA-F]{1,4}\/[0-9a-fA-F]{1,4}\/[0-9a-fA-F]{1,4}|#[0-9a-fA-F]{3,12})(?:\x07|\x1b\\)/
      .source,
    /\x1b\][0-9]+(?:;[0-9.]+)*(?:\x07|\x1b\\)/.source,
    /\x1b\]22;[a-z_-]{1,24}(?:\x07|\x1b\\)/.source,
    /\x1b\]1337;(?:ReportCellSize=[0-9.;]{1,32}|Capabilities=[A-Za-z0-9]{1,64})(?:\x07|\x1b\\)/.source,
  ].join("|"),
  "y",
)
const TYPED = /[\x01-\x1a\x7f -~]/y

function isControlReply(text: string): boolean {
  if (text === "") return false
  let index = 0
  let typed = 0
  while (index < text.length) {
    CONTROL_TOKEN.lastIndex = index
    const token = CONTROL_TOKEN.exec(text)
    if (token) {
      index += token[0].length
      continue
    }
    TYPED.lastIndex = index
    if (!TYPED.exec(text) || (typed += 1) > 2) return false
    index += 1
  }
  return true
}

const hexText = (hex: string) =>
  hex.length % 2 === 0 && /^[0-9A-Fa-f]*$/.test(hex) ? Buffer.from(hex, "hex").toString("latin1") : undefined
const printable = (text: string, max: number) => text.length <= max && /^[ -~]*$/.test(text)

/** The nonce a clipboard probe wrote, proven equal by the stored clipboard-write digest or length. */
function isOurClipboardNonce(text: string, stored: StoredEvidence, pattern: RegExp): boolean {
  if (!pattern.test(text)) return false
  const events = stored.exchangeExtra.clipboard
  if (!Array.isArray(events)) return false
  return events.some(
    (event) =>
      isRecord(event) &&
      event.kind === "clipboard-write" &&
      (typeof event.sha256 === "string" ? event.sha256 === sha256(text) : event.length === bytes(text)),
  )
}

const wroteIt = (text: string, stored: StoredEvidence) =>
  text !== "" && [...stored.writes, ...stored.queries.map((query) => query.sequence)].some((w) => w.includes(text))

type ShapeCheck = (reply: string, stored: StoredEvidence) => CardValue | undefined

/** Each shape returns the value a card shows, or undefined when the reply does not fit. */
const SHAPES = {
  control: (reply) => (isControlReply(reply) ? { shown: formatControlBytes(reply) } : undefined),
  /** XTVERSION: a name and a version only. */
  xtversion: (reply) => {
    const body = /^\x1bP>\|([ -~]{1,64})\x1b\\$/.exec(reply)?.[1]
    return body && /^[A-Za-z][A-Za-z0-9._+-]*(?: |\()[0-9A-Za-z][0-9A-Za-z._+~-]*\)?$/.test(body)
      ? { shown: body }
      : undefined
  },
  /** XTGETTCAP: the capability name and its value. */
  xtgettcap: (reply) => {
    const found = /^\x1bP([01])\+r([0-9A-Fa-f]+)(?:=([0-9A-Fa-f]*))?\x1b\\$/.exec(reply)
    const name = found?.[2] === undefined ? undefined : hexText(found[2])
    const value = found?.[3] === undefined ? "" : hexText(found[3])
    if (!found || !name || !/^[A-Za-z0-9_]{1,16}$/.test(name) || value === undefined || !printable(value, 64)) {
      return undefined
    }
    if (value.includes("/")) return undefined
    return { shown: found[1] === "1" ? `${name}=${value}` : `${name} (not known to the terminal)` }
  },
  /** XTGETXRES: the resource name and its value, never a path. */
  xtgetxres: (reply) => {
    const found = /^\x1bP([01])\+R([0-9A-Fa-f]+)(?:=([0-9A-Fa-f]*))?\x1b\\$/.exec(reply)
    const name = found?.[2] === undefined ? undefined : hexText(found[2])
    const value = found?.[3] === undefined ? "" : hexText(found[3])
    if (!found || !name || !/^[A-Za-z0-9_.*]{1,40}$/.test(name) || value === undefined || !printable(value, 64)) {
      return undefined
    }
    if (value.includes("/")) return undefined
    return { shown: found[1] === "1" ? `${name}: ${value}` : `${name} (not set)` }
  },
  /** OSC 52: only our own nonce comes back on a card. */
  osc52: (reply, stored) => {
    const payload = /^\x1b\]52;[cps0-7]*;([A-Za-z0-9+/=]*)(?:\x07|\x1b\\)$/.exec(reply)?.[1]
    if (payload === undefined) return undefined
    const text = Buffer.from(payload, "base64").toString("utf8")
    return isOurClipboardNonce(text, stored, /^terminfo-osc52-[0-9a-f-]{36}$/) ? { shown: text } : undefined
  },
  /** OSC 5522: the probe's own status frames, and the test nonce it wrote, never another clipboard value. */
  osc5522: (reply, stored) => {
    if (/^\x1b\]5522;type=write:status=(?:DONE|EIO|EINVAL|ENOSYS|EPERM|EBUSY|EFBIG)\x1b\\$/.test(reply)) {
      return { shown: formatControlBytes(reply) }
    }
    if (/^\x1b\]5522;type=read:status=(?:DONE|ENOSYS|EPERM|EBUSY|OK)\x1b\\$/.test(reply)) {
      return { shown: formatControlBytes(reply) }
    }
    const data = /^\x1b\]5522;type=read:status=DATA:mime=([A-Za-z0-9+/=]+);([A-Za-z0-9+/=]+)\x1b\\$/.exec(reply)
    if (data) {
      const mime = Buffer.from(data[1]!, "base64").toString("utf8")
      const text = Buffer.from(data[2]!, "base64").toString("utf8")
      return mime === "text/plain" && /^terminfo-osc52-[0-9a-f-]{36}$/.test(text) && wroteIt(data[2]!, stored)
        ? { shown: text }
        : undefined
    }
    const osc52 = /^\x1b\]52;[cps0-7]*;([A-Za-z0-9+/=]*)(?:\x07|\x1b\\)$/.exec(reply)?.[1]
    if (osc52 === undefined) return undefined
    const text = Buffer.from(osc52, "base64").toString("utf8")
    return /^terminfo-osc52-[0-9a-f-]{36}$/.test(text) && wroteIt(osc52, stored) ? { shown: text } : undefined
  },
  /** Kitty graphics: an OK acknowledgement with numeric ids only; error text is never shown. */
  "kitty-graphics": (reply) =>
    /^\x1b_G(?:[a-zA-Z]=[0-9]+,?)*;OK\x1b\\$/.test(reply) ? { shown: formatControlBytes(reply) } : undefined,
  /** A paste of our own clipboard nonce, bare or inside bracketed-paste markers. */
  "pasted-nonce": (reply, stored) => {
    const text = /^(?:\x1b\[200~)?(terminfo-paste-[0-9a-f-]{36})(?:\x1b\[201~)?$/.exec(reply)?.[1]
    return text && isOurClipboardNonce(text, stored, /^terminfo-paste-[0-9a-f-]{36}$/)
      ? { shown: formatControlBytes(reply) }
      : undefined
  },
  /** OSC 99 capability report: only the id the probe wrote, and a closed key list on either side of the second semicolon (#44175 1, 2). */
  "kitty-notify": (reply, stored) => {
    const found =
      /^\x1b\]99;i=([0-9a-f-]{1,64}):p=\?(?:;[a-z0-9=,:;?]{0,300}|:[a-z0-9=,:;?]{0,300};)(?:\x07|\x1b\\)$/.exec(reply)
    return found && wroteIt(`i=${found[1]}`, stored) ? { shown: formatControlBytes(reply) } : undefined
  },
  /** OSC 7501 capability report: states and kinds supported, saying "all five states" / "all three kinds" when omitted. */
  osc7501: (reply) => {
    const summary = describeOsc7501DetectionReply(reply)
    return summary ? { shown: `${formatControlBytes(reply)} (${summary})` } : undefined
  },
  /** A title or icon reply: shown only when it is text this probe wrote. */
  "probe-text": (reply, stored) => {
    const title = /^\x1b\][lL]([ -~]*)\x1b\\$/.exec(reply)?.[1]
    return title !== undefined && wroteIt(title, stored) ? { shown: formatControlBytes(reply) } : undefined
  },
} satisfies Record<string, ShapeCheck>
export type ReplyShape = keyof typeof SHAPES

const group = (shapes: readonly ReplyShape[], ids: readonly string[]) =>
  Object.fromEntries(ids.map((id) => [id, shapes])) as Record<string, readonly ReplyShape[]>

/**
 * The reply shapes each feature may show. The control group is the 2026-10-21 closed-grammar census (226 ids,
 * @cto review 758fe191) that run-trace.ts held as REPLY_LIST; it is now checked value by value. An empty list
 * means the feature's replies are always described, never shown. A live reply on a feature with no entry fails
 * the build.
 */
export const REPLY_SHAPES: Readonly<Record<string, readonly ReplyShape[]>> = {
  ...group(
    ["control"],
    [
      "charsets.dec-line-drawing",
      "charsets.dec-special",
      "charsets.g0-g1-switching",
      "charsets.utf8",
      "cursor.ansi-restore",
      "cursor.ansi-save",
      "cursor.cpl",
      "cursor.cud-past-bottom",
      "cursor.cup-boundaries",
      "cursor.cup-scroll-region",
      "cursor.cuu-past-top",
      "cursor.hide",
      "cursor.horizontal-absolute",
      "cursor.hpa",
      "cursor.move.absolute",
      "cursor.move.back",
      "cursor.move.down",
      "cursor.move.forward",
      "cursor.move.home",
      "cursor.move.up",
      "cursor.next-line",
      "cursor.position-report",
      "cursor.reverse-wrap",
      "cursor.save-restore",
      "cursor.shape",
      "cursor.vpa",
      "device.decrpm",
      "device.decrqss",
      "device.dsr-996-color-scheme",
      "device.primary-da",
      "device.secondary-da",
      "device.status-report",
      "device.xtreportcolors",
      "device.xtwinops-14",
      "device.xtwinops-16",
      "device.xtwinops-18",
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
      "erase.ed-scroll-region",
      "erase.el-with-attrs",
      "erase.line.all",
      "erase.line.left",
      "erase.line.right",
      "erase.screen.above",
      "erase.screen.all",
      "erase.screen.below",
      "erase.screen.scrollback",
      "erase.selective",
      "extensions.notifications",
      "extensions.kitty-keyboard",
      "extensions.kitty-keyboard.disambiguate",
      "extensions.kitty-keyboard.report-all-keys",
      "extensions.kitty-keyboard.report-alternate",
      "extensions.kitty-keyboard.report-events",
      "extensions.kitty-keyboard.report-text",
      "extensions.osc-633-vscode",
      "extensions.osc10-fg-color",
      "extensions.osc11-bg-color",
      "extensions.osc117-reset-highlight-bg",
      "extensions.osc119-reset-highlight-fg",
      "extensions.osc12-cursor-color",
      "extensions.osc133-a",
      "extensions.osc133-b",
      "extensions.osc133-c",
      "extensions.osc133-d",
      "extensions.osc133-p",
      "extensions.osc1337-capabilities",
      "extensions.osc1337-cellsize",
      "extensions.osc17-highlight-bg",
      "extensions.osc176-app-id",
      "extensions.osc19-highlight-fg",
      "extensions.osc21-kitty-color",
      "extensions.osc22-pointer",
      "extensions.osc30001-color-stack-push",
      "extensions.osc3008-context",
      "extensions.osc30101-color-stack-pop",
      "extensions.osc4-palette",
      "extensions.osc440-audio",
      "extensions.osc5-special-color",
      "extensions.osc555-flash",
      "extensions.osc633-a",
      "extensions.osc633-b",
      "extensions.osc633-c",
      "extensions.osc633-d",
      "extensions.osc633-e",
      "extensions.osc633-p",
      "extensions.osc66-text-sizing",
      "extensions.osc7-cwd",
      "extensions.osc702-version",
      "extensions.osc710-font-normal",
      "extensions.osc720-scroll-up",
      "extensions.osc776-cell-size",
      "extensions.osc777-notify",
      "extensions.osc7770-font-size",
      "extensions.osc7777-font-window-size",
      "extensions.osc8",
      "extensions.osc9-progress",
      "extensions.semantic-prompts",
      "extensions.sixel",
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
      "input.xtest-click",
      "input.xtest-key",
      "input.xtest-wheel",
      "modes.alt-screen.enter",
      "modes.alt-screen.exit",
      "modes.alt-scroll-1007",
      "modes.altscreen-1047",
      "modes.altscreen-1048",
      "modes.altscreen-47",
      "modes.application-cursor",
      "modes.application-keypad",
      "modes.auto-wrap",
      "modes.color-scheme-reporting",
      "modes.deccolm",
      "modes.decsclm",
      "modes.decsscls",
      "modes.focus-tracking",
      "modes.insert-replace",
      "modes.left-right-margin",
      "modes.mouse-all",
      "modes.mouse-sgr",
      "modes.mouse-tracking",
      "modes.origin",
      "modes.reverse-video",
      "modes.synchronized-output",
      "modes.utf8-mouse-1005",
      "modes.xtpopcolors",
      "modes.xtpopsgr",
      "modes.xtpushcolors",
      "modes.xtpushsgr",
      "modes.xtrestore",
      "modes.xtsave",
      "reset.decaln",
      "reset.ris",
      "reset.sgr",
      "reset.soft",
      "scrollback.accumulate",
      "scrollback.alt-screen",
      "scrollback.decstbm",
      "scrollback.decstbm-reset",
      "scrollback.reverse-index",
      "scrollback.scroll-down",
      "scrollback.scroll-up",
      "scrollback.set-region",
      "scrollback.total-lines",
      "sgr.bg.256",
      "sgr.bg.bright",
      "sgr.bg.default",
      "sgr.bg.standard",
      "sgr.bg.truecolor",
      "sgr.blink",
      "sgr.bold",
      "sgr.faint",
      "sgr.fg.256",
      "sgr.fg.bright",
      "sgr.fg.default",
      "sgr.fg.standard",
      "sgr.fg.truecolor",
      "sgr.hidden",
      "sgr.inverse",
      "sgr.italic",
      "sgr.overline",
      "sgr.reset",
      "sgr.selective-reset.bold",
      "sgr.selective-reset.inverse",
      "sgr.selective-reset.italic",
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
      "sgr.underline.single",
      "text.backspace",
      "text.basic",
      "text.cbt",
      "text.cht",
      "text.combining",
      "text.cr",
      "text.hts",
      "text.index",
      "text.newline",
      "text.next-line",
      "text.overwrite",
      "text.reverse-index-scroll",
      "text.tab",
      "text.tbc",
      "text.wide.cjk",
      "text.wide.emoji",
      "text.wide.emoji-flags",
      "text.wide.emoji-vs16",
      "text.wide.emoji-zwj",
      "text.wrap",
      "unicode.east-asian-ambiguous",
      "unicode.grapheme-cursor",
      "unicode.tab-stops",
      "unicode.wrap-boundary",
      // The cursor-position and device-attribute controls these probes send before or after their target.
      "extensions.osc52-write",
      "extensions.osc666-termprop",
      "extensions.reflow",
      "scrollback.viewport-hold-output",
      "extensions.osc104-reset-palette",
      "extensions.osc110-reset-fg",
      "extensions.osc111-reset-bg",
      "extensions.osc112-reset-cursor",
      "extensions.osc113-reset-pointer-fg",
      "extensions.osc114-reset-pointer-bg",
      // #38699, #38743: the silent rows read back the cursor with a position report (CPR).
      "extensions.osc7577-silent",
      "extensions.osc88-silent",
      "extensions.osc7501-silent",
    ],
  ),
  "device.xtversion": ["xtversion"],
  "device.xtgettcap": ["xtgettcap"],
  "device.xtgetxres": ["xtgetxres"],
  "extensions.osc52-read": ["osc52", "control"],
  "extensions.osc52-clipboard": ["osc52", "control"],
  "extensions.osc5522-clipboard": ["osc5522", "control"],
  ...group(
    ["kitty-graphics"],
    [
      "extensions.kitty-graphics",
      "extensions.kitty-graphics.animation",
      "extensions.kitty-graphics.display",
      "extensions.kitty-graphics.transmit",
      "extensions.kitty-graphics.unicode-placeholders",
    ],
  ),
  "extensions.clipboard-paste": ["pasted-nonce", "control"],
  "modes.bracketed-paste": ["pasted-nonce", "control"],
  "extensions.osc99-kitty-notify": ["kitty-notify"],
  "extensions.osc7501-query": ["osc7501", "control"],
  "device.xtwinops-20": ["probe-text"],
  "extensions.osc0-icon-title": ["probe-text"],
  "extensions.osc1-icon": ["probe-text"],
  "device.xtwinops-21": ["probe-text"],
  // A unit ID and a font name are machine details: always described.
  "device.tertiary-da": [],
  "extensions.font-ligatures": [],
  "extensions.osc701-locale": [],
}

/** Read one live reply through its feature's declared shapes. */
export function replyValue(stored: StoredEvidence, reply: string): CardValue {
  const shapes = REPLY_SHAPES[stored.featureId]
  if (shapes === undefined) fail(stored, "byte-reply", "a reply with no declared shape for this feature")
  for (const shape of shapes) {
    const value = SHAPES[shape](reply, stored)
    if (value) return value
  }
  return withheld(reply)
}

/** Whether a stored reply may appear in the public trace as written (it fits a declared shape). */
export function replyPublishable(stored: StoredEvidence, reply: string): boolean {
  return "shown" in replyValue(stored, reply)
}

/**
 * #45920 (@cpo/term, repairs-1225-3 E7): the mouse tests store the click they injected and what came back, so the
 * three click cards can print the click their own run made and say when no report arrived. Only that record is
 * published: `control` is the click the test itself injected, `pointer` its column and row, and `report` the
 * terminal's answer — a short printable mouse report, or null when nothing came. Any other key, a control that is
 * not a click, or a report that is not a short printable mouse report leaves the record unpublished.
 */
const CLICK_RECORD_KEYS: ReadonlySet<string> = new Set([
  "marker",
  "mode",
  "control",
  "pointer",
  "unmarked",
  "negativeControl",
  "read",
  "report",
])

function isClickRecord(observed: string): boolean {
  if (!observed.startsWith("{")) return false
  let parsed: unknown
  try {
    parsed = JSON.parse(observed)
  } catch {
    return false
  }
  if (!isRecord(parsed)) return false
  if (!Object.keys(parsed).every((key) => CLICK_RECORD_KEYS.has(key))) return false
  if (typeof parsed.control !== "string" || !/^\x1b\[<\d+;\d+;\d+M$/.test(parsed.control)) return false
  const pointer = parsed.pointer
  if (
    pointer !== undefined &&
    (!isRecord(pointer) || !Number.isSafeInteger(pointer.x) || !Number.isSafeInteger(pointer.y))
  ) {
    return false
  }
  const report = parsed.report
  if (
    report !== undefined &&
    report !== null &&
    !(typeof report === "string" && report.length <= 24 && /^[\x1b\x20-\x7e]*$/.test(report))
  ) {
    return false
  }
  return ["marker", "unmarked", "read", "mode"].every(
    (key) => parsed[key] === undefined || typeof parsed[key] === "string",
  )
}

/**
 * Assertion `observed` values a trace may carry for a live terminal, per feature. The reverse-wrap step table
 * reads its measured cursor reports and the click cards read the click their run injected, with whether a report
 * came back; every other live observation is worded by its template instead.
 */
/**
 * #45920 F4 (@cpo/term, repairs-1225-3): a live terminal's answer to one Kitty keyboard key test — the flags the run
 * turned on, the key it sent, the plain-a delivery control and what came back. WezTerm `d841b1c5`/`bc904930` and warp
 * `0fdf985c` store exactly these four plain values, so the card can name the delivery the run measured instead of a
 * flag sentence its own flags contradict. Any other shape stays unpublished.
 */
const kittyKeyDeliveryShape = (observed: string): boolean => {
  if (!observed.startsWith("{")) return false
  let parsed: unknown
  try {
    parsed = JSON.parse(observed)
  } catch {
    return false
  }
  if (!isRecord(parsed)) return false
  const keys = ["control", "flags", "key", "report"]
  // Since Dec 30 a run also stores how the key arrived before the setting, null when it didn't (#34529).
  if (!Object.keys(parsed).every((key) => key === "before" || keys.includes(key))) return false
  return (
    keys.every((key) => key in parsed) &&
    (parsed.before === undefined || parsed.before === null || typeof parsed.before === "string") &&
    typeof parsed.flags === "number" &&
    Number.isInteger(parsed.flags) &&
    typeof parsed.key === "string" &&
    typeof parsed.control === "string" &&
    typeof parsed.report === "string"
  )
}

/**
 * #45888 (@cto 48e073eb): a live terminal's answer to the CSI u key press — which command brought it (Kitty's or
 * xterm's, null when neither did), the key, the plain-a delivery control, the report bytes and, after xterm's pair,
 * Kitty's earlier report. The card names the command from it, so only this shape is published; a form we do not
 * know stays unpublished rather than half-true.
 */
const csiUCommandShape = (observed: string): boolean => {
  if (!observed.startsWith("{")) return false
  let parsed: unknown
  try {
    parsed = JSON.parse(observed)
  } catch {
    return false
  }
  if (!isRecord(parsed)) return false
  const keys = ["command", "key", "control", "before", "report", "kittyReport", "other"]
  if (!Object.keys(parsed).every((key) => keys.includes(key))) return false
  if (typeof parsed.key !== "string" || typeof parsed.control !== "string") return false
  if (!(parsed.command === null || parsed.command === "Kitty's" || parsed.command === "xterm's")) return false
  if (!(parsed.report === null || typeof parsed.report === "string")) return false
  if (!(parsed.kittyReport === undefined || parsed.kittyReport === null || typeof parsed.kittyReport === "string")) {
    return false
  }
  if (!(parsed.before === undefined || parsed.before === null || typeof parsed.before === "string")) return false
  return parsed.other === undefined || typeof parsed.other === "string"
}

/** The reads of the reverse-wrap test; the last four are the backspace over a hard line break (#34529). */
const REVERSE_WRAP_READS: readonly string[] = [
  ...["home", "wrapped", "reverted", "rewrapped", "held"],
  ...["hard-break-set", "hard-reverted", "hard-break-reset", "hard-held"],
]

export const OBSERVED_SHAPES: Readonly<Record<string, (observed: string) => boolean>> = {
  "extensions.kitty-keyboard": kittyKeyDeliveryShape,
  // What was drawn in place of the shift, compared pixel by pixel (#34529).
  "editing.sl": (observed) =>
    /^sha256:[0-9a-f]{64}, equal to the alternative paint "characters were inserted instead of moving the text to the left"$/.test(
      observed,
    ),
  "extensions.osc7577-token": (observed) => /^present, \d+ characters, equal to planted outer sentinel$/.test(observed),
  "extensions.kitty-keyboard.disambiguate": kittyKeyDeliveryShape,
  "extensions.kitty-keyboard.report-all-keys": kittyKeyDeliveryShape,
  "extensions.kitty-keyboard.report-alternate": kittyKeyDeliveryShape,
  "extensions.kitty-keyboard.report-events": kittyKeyDeliveryShape,
  "extensions.kitty-keyboard.report-text": kittyKeyDeliveryShape,
  /**
   * #45920 (@cpo/term 387de2fc): the app card's icon/title read. wezterm `d841b1c5` stores titleA, the icon before,
   * the title after, the icon after and the payload it sent — all plain test text, no read window. Only this exact
   * shape is published: the other stored forms (a controls/readings record, an unhandled pair) say nothing the card
   * reads, and a form we do not know stays unpublished rather than half-true.
   */
  "extensions.osc0-icon-title": (observed) => {
    if (!observed.startsWith("{")) return false
    let parsed: unknown
    try {
      parsed = JSON.parse(observed)
    } catch {
      return false
    }
    if (!isRecord(parsed)) return false
    const keys = ["iconAfter", "iconBefore", "payloadB", "titleA", "titleAfter"]
    if (Object.keys(parsed).length !== keys.length) return false
    if (!keys.every((key) => key in parsed)) return false
    return (
      ["iconBefore", "payloadB", "titleA", "titleAfter"].every((key) => typeof parsed[key] === "string") &&
      (parsed.iconAfter === null || typeof parsed.iconAfter === "string")
    )
  },
  "cursor.reverse-wrap": (observed) => {
    if (!observed.startsWith("{")) return false
    const parsed: unknown = JSON.parse(observed)
    return (
      isRecord(parsed) &&
      Object.keys(parsed).every((key) => ["measured", "hardRows", "hardPlace", "decidedBy"].includes(key)) &&
      (parsed.hardRows === undefined ||
        (Array.isArray(parsed.hardRows) && parsed.hardRows.every((row) => Number.isSafeInteger(row)))) &&
      [undefined, "last column", "after text"].includes(parsed.hardPlace as string | undefined) &&
      [undefined, "wrapped line", "line break", "both"].includes(parsed.decidedBy as string | undefined) &&
      Array.isArray(parsed.measured) &&
      parsed.measured.every(
        (step) =>
          isRecord(step) &&
          REVERSE_WRAP_READS.includes(step.step as string) &&
          (step.report === null ||
            (isRecord(step.report) &&
              Number.isSafeInteger(step.report.row) &&
              Number.isSafeInteger(step.report.col) &&
              Object.keys(step.report).length === 2)),
      )
    )
  },
  "input.csi-u": csiUCommandShape,
  "input.kitty-click-events": isClickRecord,
  "input.urxvt-mouse": isClickRecord,
  "input.x10-mouse": isClickRecord,
}

/**
 * App-state reads (window title, icon name, working directory, line counts, an outer terminal's command log):
 * the paths into the stored callback that a card names, per feature. A feature may declare several, one per
 * stored form; the first whose paths the record holds is read. A path ending in `?` may be absent. A title
 * or path reading is shown only when it is text this probe wrote, or absent; any other value is described.
 * The app's own record of commands (`reader` in the callback) needs no entry: it is read the same way for all.
 */
export type AppStateRead =
  | { read: "readings"; surface: string; readings: ReadonlyArray<readonly [label: string, path: string]> }
  | { read: "sequence"; surface: string; set: string; readings: string; after: string }
  /** `endedBy` names an earlier count: when lines were left there the test ended, and this count is stored as null. */
  | {
      read: "counts"
      surface: string
      counts: ReadonlyArray<readonly [label: string, path: string, endedBy?: string]>
    }
  | { read: "outer-log"; command: string; control: string }
  /** #33630: Screen's reverse video, read from the outer record's findings beside the row's own pixel outcome. */
  | { read: "outer-reverse" }
  /** #34529: titles and icon names a multiplexer passes on, read from the outer terminal's log. */
  | { read: "mux-outer-title"; asks: "title-and-icon" | "icon" | "title" | "restore" }
  /** A command that must print nothing: a printed control moves the cursor, then each report must leave it. */
  | { read: "cursor"; command: string }
  /** A multiplexer's stored OSC 9;4 progress, read after each write (#44175). */
  | { read: "mux-progress" }
  | { read: "taskbar-progress" }
  /** The link an app keeps for each character of the row, against the one the test put there (#44175). */
  | { read: "links" }
  /** Herdr keeps no link per character that a run can read, so the run clicks and notes what gets opened (#34529). */
  | { read: "link-clicks" }

const ICON_AND_TITLE: AppStateRead = {
  read: "readings",
  surface: "icon name and window title",
  readings: [
    ["icon name", "iconAfter"],
    ["window title", "titleAfter"],
  ],
}
const ICON_AND_TITLE_STORED: AppStateRead = {
  read: "readings",
  surface: "window title",
  readings: [
    ["the window title before", "before"],
    ["the window title after the test", "title"],
    ["the window title after the restore", "restored"],
  ],
}
/** #34529: newer Windows runs read the title after a known command, a made-up one and the command under test. */
const TITLE_BESIDE_CONTROLS: AppStateRead = {
  read: "readings",
  surface: "window title",
  readings: [
    ["after OSC 2", "control"],
    ["after a made-up command", "unknown"],
    ["after the command under test", "title"],
  ],
}
const TITLE_STACK: AppStateRead = {
  read: "readings",
  surface: "window title",
  readings: [
    ["after the push and pop", "popFixture.restored"],
    ["at the end", "restored"],
  ],
}
const LINE_TOTALS: AppStateRead = {
  read: "counts",
  surface: "the terminal's lines, history included",
  counts: [
    ["before the test wrote more lines", "baseline.totalLines"],
    ["after", "scroll.totalLines"],
  ],
}

const outerLog = (command: string): AppStateRead => ({
  read: "outer-log",
  command,
  control: "the title change sent after it",
})

export const APP_STATE_READS: Readonly<Record<string, readonly AppStateRead[]>> = {
  "extensions.osc0-icon-title": [
    ICON_AND_TITLE,
    TITLE_BESIDE_CONTROLS,
    ICON_AND_TITLE_STORED,
    { read: "mux-outer-title", asks: "title-and-icon" },
  ],
  "extensions.osc1-icon": [ICON_AND_TITLE, TITLE_BESIDE_CONTROLS, { read: "mux-outer-title", asks: "icon" }],
  "device.xtwinops-22": [TITLE_STACK, { read: "mux-outer-title", asks: "restore" }],
  "device.xtwinops-23": [TITLE_STACK, { read: "mux-outer-title", asks: "restore" }],
  "extensions.osc2-title": [
    { read: "sequence", surface: "window title", set: "values", readings: "readings", after: "negative" },
    { read: "mux-outer-title", asks: "title" },
  ],
  "extensions.osc7-cwd": [
    { read: "sequence", surface: "working directory", set: "paths", readings: "readings", after: "negative" },
    outerLog("The OSC 7 command"),
  ],
  "erase.screen.scrollback": [
    {
      read: "counts",
      surface: "the lines of history above the screen",
      counts: [
        ["before the erase", "before"],
        ["after it", "after"],
        ["after more lines were written", "alive", "after"],
      ],
    },
    {
      read: "counts",
      surface: "the multiplexer's lines of history",
      counts: [
        ["before the erase", "muxHistory.before"],
        ["after it", "muxHistory.after"],
      ],
    },
  ],
  "scrollback.accumulate": [LINE_TOTALS],
  "scrollback.total-lines": [LINE_TOTALS],
  "extensions.osc720-scroll-up": [
    {
      read: "counts",
      surface: "how many lines the view was scrolled back",
      counts: [
        ["before the command", "readings.baseline.viewportOffset"],
        ["after it", "readings.afterOsc720.viewportOffset"],
        ["after a known scroll command", "readings.afterCopyModeControl.viewportOffset?"],
      ],
    },
    outerLog("The OSC 720 command"),
  ],
  "extensions.osc7577-silent": [{ read: "cursor", command: "OSC 7577 program-resume report" }],
  "extensions.osc88-silent": [{ read: "cursor", command: "OSC 88 resume command" }],
  "extensions.osc8": [{ read: "links" }, { read: "link-clicks" }, outerLog("The OSC 8 command")],
  "extensions.osc9-progress": [{ read: "mux-progress" }, { read: "taskbar-progress" }, outerLog("The OSC 9;4 progress command")],
  // #34529: Zellij and Herdr, from the outer log. Other subjects keep their own evidence.
  "extensions.osc113-reset-pointer-fg": [outerLog("The OSC 113 command")],
  "extensions.osc114-reset-pointer-bg": [outerLog("The OSC 114 command")],
  "extensions.osc104-reset-palette": [outerLog("The OSC 104 command")],
  "extensions.osc110-reset-fg": [outerLog("The OSC 110 command")],
  "extensions.osc112-reset-cursor": [outerLog("The OSC 112 command")],
  "extensions.osc117-reset-highlight-bg": [outerLog("The OSC 117 command")],
  "extensions.osc119-reset-highlight-fg": [outerLog("The OSC 119 command")],
  "extensions.osc30001-color-stack-push": [outerLog("The OSC 30001 command")],
  "extensions.osc30101-color-stack-pop": [outerLog("The OSC 30101 command")],
  "extensions.kitty-graphics.transmit": [outerLog("The Kitty graphics transmit command")],
  "extensions.osc176-app-id": [outerLog("The OSC 176 command")],
  "extensions.osc440-audio": [outerLog("The OSC 440 command")],
  "extensions.osc666-termprop": [outerLog("The OSC 666 command")],
  "extensions.osc710-font-normal": [outerLog("The OSC 710 command")],
  "extensions.osc3008-context": [outerLog("The OSC 3008 command")],
  "extensions.osc133-a": [outerLog("The OSC 133;A command")],
  "extensions.osc133-b": [outerLog("The OSC 133;B command")],
  "extensions.osc133-c": [outerLog("The OSC 133;C command")],
  "extensions.osc133-d": [outerLog("The OSC 133;D command")],
  "extensions.osc133-p": [outerLog("The OSC 133;P command")],
  "extensions.osc633-a": [outerLog("The OSC 633;A command")],
  "extensions.osc633-b": [outerLog("The OSC 633;B command")],
  "extensions.osc633-c": [outerLog("The OSC 633;C command")],
  "extensions.osc633-d": [outerLog("The OSC 633;D command")],
  "extensions.osc633-e": [outerLog("The OSC 633;E command")],
  "extensions.osc633-p": [outerLog("The OSC 633;P command")],
  // A whole set sends its first mark here; the test counts the others from their own rows of the same run.
  "extensions.semantic-prompts": [outerLog("The OSC 133;A command")],
  "extensions.osc-633-vscode": [outerLog("The OSC 633;A command")],
  "extensions.osc12-cursor-color": [outerLog("The OSC 12 command")],
  "extensions.osc52-read": [outerLog("The question for the clipboard")],
  "extensions.osc555-flash": [outerLog("The OSC 555 command")],
  "extensions.osc5522-clipboard": [outerLog("The OSC 5522 command")],
  "editing.decrqcra": [outerLog("The checksum request")],
  "modes.alt-scroll-1007": [outerLog("The command that turns the mode on")],
  "modes.color-scheme-reporting": [outerLog("The command that turns color scheme reporting on")],
  "modes.decsclm": [outerLog("The command that turns the mode on")],
  "modes.focus-tracking": [outerLog("The command that turns the mode on")],
  "modes.synchronized-output": [outerLog("The command that turns synchronized output on")],
  "modes.xtpushcolors": [outerLog("The command that saves the color")],
  "modes.xtpopcolors": [outerLog("The command that brings the saved color back")],
  "extensions.osc7501-silent": [{ read: "cursor", command: "OSC 7501 program-status report" }],
  "modes.reverse-video": [{ read: "outer-reverse" }],
  "extensions.osc22-pointer": [
    { read: "outer-log", command: "The pointer-shape command", control: "the title change sent after it" },
  ],
  // #33630: rows a multiplexer subject decides from the outer terminal's command record (Screen 5.0.3, @cto 54b531b4,
  // 04909b3f). Only a record carrying outerCommands takes this read; every other subject keeps its own evidence.
  "extensions.kitty-graphics": [
    { read: "outer-log", command: "The Kitty graphics query", control: "the title change sent after it" },
  ],
  "extensions.osc701-locale": [
    { read: "outer-log", command: "The OSC 701 locale query", control: "the title change sent after it" },
  ],
  "extensions.osc702-version": [
    { read: "outer-log", command: "The OSC 702 version query", control: "the title change sent after it" },
  ],
  "extensions.osc776-cell-size": [
    { read: "outer-log", command: "The OSC 776 cell-size query", control: "the title change sent after it" },
  ],
  "extensions.osc7770-font-size": [
    { read: "outer-log", command: "The OSC 7770 font-size query", control: "the title change sent after it" },
  ],
  "sgr.underline-color-indexed": [
    {
      read: "outer-log",
      command: "The SGR 58 indexed underline-colour command",
      control: "the title change sent after it",
    },
  ],
  "sgr.underline-color-rgb": [
    {
      read: "outer-log",
      command: "The SGR 58 RGB underline-colour command",
      control: "the title change sent after it",
    },
  ],
  "sgr.underline.color": [
    {
      read: "outer-log",
      command: "The SGR 58 RGB underline-colour command",
      control: "the title change sent after it",
    },
  ],
  "sgr.underline-color-reset": [
    { read: "outer-log", command: "The SGR 59 underline-colour reset", control: "the title change sent after it" },
  ],
}

// ---------------------------------------------------------------------------------------------------------
// Reading the stored record into facts.
// ---------------------------------------------------------------------------------------------------------

function waitOf(stored: StoredEvidence, query: StoredQuery): Wait {
  if (query.reason === "sentinel") {
    const graceMs = query.sentinel?.graceMs
    if (graceMs === undefined || !Number.isSafeInteger(graceMs)) {
      return fail(stored, "no-reply", "a fenced query without its grace time")
    }
    return { kind: "fence", graceMs }
  }
  if (query.reason === "timeout") {
    if (query.timeoutMs === undefined) return { kind: "limit" }
    if (!Number.isSafeInteger(query.timeoutMs)) fail(stored, "no-reply", "a timed-out query with a bad time limit")
    return { kind: "limit", ms: query.timeoutMs }
  }
  return fail(stored, "no-reply", `a query that got no reply with reason ${JSON.stringify(query.reason)}`)
}

const answered = (query: StoredQuery) => Array.isArray(query.match) && typeof query.match[0] === "string"

function parseEmbeddedJson(value: unknown): unknown {
  if (typeof value !== "string" || !/^\s*[[{]/.test(value)) return undefined
  return JSON.parse(value)
}

/** Collect every capture object nested in a callback (direct, `.capture`, `.fixtures[]`, or `[{ response }]`). */
function captureObjects(callback: unknown): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = []
  const push = (value: unknown): void => {
    if (isRecord(value)) out.push(value)
  }
  if (Array.isArray(callback)) {
    for (const item of callback) {
      push(item)
      if (isRecord(item)) push(parseEmbeddedJson(item.response))
    }
    return out
  }
  if (!isRecord(callback)) return out
  push(callback)
  push(parseEmbeddedJson(callback.capture))
  if (Array.isArray(callback.fixtures)) {
    for (const fixture of callback.fixtures) {
      push(isRecord(fixture) ? fixture : parseEmbeddedJson(fixture))
    }
  }
  return out
}

function readRegion(value: unknown): Region | undefined {
  if (!isRecord(value)) return undefined
  const { top, left, bottom, right } = value
  return [top, left, bottom, right].every((n) => Number.isSafeInteger(n))
    ? { top: top as number, left: left as number, bottom: bottom as number, right: right as number }
    : undefined
}

function regionFromStart(record: Record<string, unknown>): Region | undefined {
  const startRow = record.startRow
  const startCol = record.startCol
  if (!Number.isSafeInteger(startRow) || !Number.isSafeInteger(startCol)) return undefined
  const sampleCells = Number.isSafeInteger(record.sampleCells)
    ? (record.sampleCells as number)
    : typeof record.sample === "string" && record.sample.length > 0
      ? record.sample.length
      : 1
  return {
    top: startRow as number,
    bottom: startRow as number,
    left: startCol as number,
    right: (startCol as number) + Math.max(1, sampleCells) - 1,
  }
}

function regionOf(stored: StoredEvidence): Region | undefined {
  for (const obj of captureObjects(stored.callback)) {
    const direct = readRegion(obj.region)
    if (direct) return direct
    const fromStart = regionFromStart(obj)
    if (fromStart) return fromStart
    if (isRecord(obj.samples)) {
      const nestedStart = regionFromStart(obj.samples)
      if (nestedStart) return nestedStart
    }
  }
  for (const assertion of stored.assertions) {
    const quoted = /region (\{"top":\d+,"left":\d+,"bottom":\d+,"right":\d+\})/.exec(assertion.expected)?.[1]
    if (quoted) return readRegion(JSON.parse(quoted))
  }
  return undefined
}

const isDigest = (value: unknown): value is string => typeof value === "string" && /^sha256:[0-9a-f]{64}$/.test(value)

const REFLOW_OUTCOMES = new Set([
  "clipped",
  "preserved",
  "reflowed",
  "reflowed-history",
  "reflowed one row lower",
  "truncated",
  "wrapped",
])

type ScreenResult = { region?: Region; outcome: ScreenOutcome; detail?: ScreenDetail }

function screenTripleOutcome(
  stored: StoredEvidence,
  captures: readonly Record<string, unknown>[],
): ScreenResult | undefined {
  let matched: ScreenResult | undefined
  for (const obj of captures) {
    const { seed, after, expected, noAttribute: plain, ignored, walked } = obj
    if (!isDigest(seed) || !isDigest(after) || !isDigest(expected)) continue
    let outcome: ScreenOutcome
    // A colour probe's plain-text or walked-parameter frame can equal its expected frame; that match is then the fact.
    if (isDigest(plain) && after === plain) outcome = "plain"
    else if (isDigest(walked) && after === walked) outcome = "walked"
    else if (after === expected) outcome = "expected"
    else if (after === seed) outcome = "unchanged"
    // The selective erase paints this frame with the protection ignored, so a match means the command erased all of it.
    else if (isDigest(ignored) && after === ignored)
      outcome = stored.featureId === "erase.selective" ? "all-erased" : "ignored"
    else outcome = "changed"
    const region = readRegion(obj.region) ?? regionOf(stored)
    if (stored.status === "unsupported" && outcome !== "expected") return { region, outcome }
    matched ??= { region, outcome }
  }
  return matched
}

function blinkSpanMs(obj: Record<string, unknown>, timing: readonly unknown[]): number {
  if (typeof obj.spanMs === "number" && Number.isFinite(obj.spanMs)) return Math.round(obj.spanMs)
  const first = timing[0]
  const last = timing[timing.length - 1]
  if (
    isRecord(first) &&
    isRecord(last) &&
    typeof first.styledCapturedAt === "number" &&
    typeof last.styledCapturedAt === "number"
  ) {
    return Math.round(last.styledCapturedAt - first.styledCapturedAt)
  }
  return 0
}

function screenSamplesOutcome(
  stored: StoredEvidence,
  captures: readonly Record<string, unknown>[],
): ScreenResult | undefined {
  for (const obj of captures) {
    const samples = obj.samples
    if (!isRecord(samples)) continue
    const region = readRegion(obj.region) ?? regionOf(stored)
    if (stored.featureId === "extensions.osc5-special-color") {
      const boldColour = boldColourScreen(samples, region, stored.status)
      if (boldColour) return boldColour
    }
    if (isDigest(samples.target) && isDigest(samples.plain)) {
      if (samples.target === samples.plain) return { region, outcome: "plain" }
      if (isDigest(samples["single underline"]) && samples.target === samples["single underline"]) {
        return { region, outcome: "single-underline" }
      }
      if (isDigest(samples["made-up"]) && samples.target === samples["made-up"]) return { region, outcome: "ignored" }
      return { region, outcome: stored.status === "supported" ? "held" : "changed" }
    }
    if (isDigest(samples["B plain underline"])) {
      const targets = Object.entries(samples)
        .filter(([key, val]) => key.startsWith("C underline 58:") && isDigest(val))
        .map(([, val]) => val as string)
      if (targets.length > 0) {
        if (targets.every((d) => d === samples["B plain underline"])) return { region, outcome: "plain-underline" }
        return { region, outcome: stored.status === "supported" ? "held" : "changed" }
      }
    }
    if (Array.isArray(samples.timing) && samples.timing.length > 0) {
      const spanMs = blinkSpanMs(obj, samples.timing)
      if (spanMs > 0) {
        return {
          region: regionFromStart(samples) ?? region,
          outcome: stored.status === "supported" ? "held" : "unchanged",
          detail: { kind: "blink", samples: samples.timing.length, spanMs },
        }
      }
    }
  }
  return undefined
}

/**
 * OSC 5 index 0 paints the bold colour without answering the query, so its card reads the same-run frames: the
 * bold sample after the set, its default frame, and plain text and a made-up command as controls. A reset that did
 * not restore the default frame joins the method sentence rather than the result.
 */
function boldColourScreen(
  samples: Record<string, unknown>,
  region: Region | undefined,
  status: string,
): ScreenResult | undefined {
  const { bold, plain, madeUp, target, after, restored } = samples
  if (![bold, plain, madeUp, target, after, restored].every(isDigest)) return undefined
  const saw =
    status === "supported"
      ? target !== bold && after === plain
        ? "kept-set"
        : undefined
      : target === bold
        ? "kept-default"
        : after !== plain
          ? "spread"
          : undefined
  if (!saw) return undefined
  return {
    region,
    outcome: saw === "kept-set" ? "held" : saw === "spread" ? "changed" : "plain",
    detail: { kind: "bold-colour", saw, resetRestored: restored === bold },
  }
}

function screenSpecializedDetail(
  stored: StoredEvidence,
  cb: Record<string, unknown> | undefined,
): ScreenResult | undefined {
  if (stored.status !== "unsupported") return undefined
  // F17 (@cpo/term, repairs-1225-3): OSC 104 and OSC 110 on a live terminal compare the picture after the reset with
  // the one taken with the colour set. The comparison is the assertion's own saved control record: `after` equals
  // `seed` when the reset left the colour in place. Word it as that outcome rather than "cell contents not recorded".
  if (
    stored.featureId === "extensions.osc104-reset-palette" ||
    stored.featureId === "extensions.osc110-reset-fg" ||
    stored.featureId === "extensions.osc111-reset-bg" ||
    stored.featureId === "extensions.osc4-palette" ||
    stored.featureId === "extensions.osc10-fg-color" ||
    stored.featureId === "extensions.osc11-bg-color" ||
    stored.featureId === "extensions.osc21-kitty-color"
  ) {
    const again = isRecord(stored.callback) ? stored.callback.again : undefined
    const setup2 = isRecord(stored.callback) ? stored.callback.setup2 : undefined
    const setup = isRecord(stored.callback) ? stored.callback.setup : undefined
    const control = isRecord(stored.callback) ? stored.callback.control : undefined
    const read =
      (isRecord(again) ? parseEmbeddedJson(again.response) : undefined) ??
      (isRecord(setup2) ? parseEmbeddedJson(setup2.response) : undefined) ??
      (isRecord(setup) ? parseEmbeddedJson(setup.response) : undefined) ??
      (isRecord(control) ? parseEmbeddedJson(control.response) : undefined)
    if (isRecord(read) && isDigest(read.seed) && isDigest(read.after) && isDigest(read.expected)) {
      const region = readRegion(read.region) ?? regionOf(stored)
      const outcome: ScreenOutcome =
        read.after === read.seed ? "unchanged" : read.after === read.expected ? "expected" : "changed"
      return { region, outcome }
    }
  }
  // Kitty Unicode placeholders: the criterion is a pixel comparison, and a pixel-only arm keeps no cell text, so the
  // card reads what the probe itself compared — the placeholder rectangle with the image, the same cells without it,
  // the blank rectangle before the ordinary placement, and that placement against its SGR reference.
  if (stored.featureId === "extensions.kitty-graphics.unicode-placeholders") {
    const parsed = parseEmbeddedJson(stored.assertions[0]?.observed)
    const digests = isRecord(parsed) && isRecord(parsed.digests) ? parsed.digests : undefined
    const withImage = Array.isArray(digests?.withImage) ? digests.withImage.filter(isDigest) : []
    const withoutImage = isDigest(digests?.withoutImage) ? digests.withoutImage : undefined
    const blank = isDigest(digests?.blank) ? digests.blank : undefined
    const ordinary = isDigest(digests?.ordinary) ? digests.ordinary : undefined
    const reference = isDigest(digests?.reference) ? digests.reference : undefined
    if (withImage.length > 0 && withoutImage && blank) {
      // Same with and without the image, whether the cells are blank or show the characters themselves.
      const same = withImage.every((digest) => digest === withoutImage)
      const placement = isRecord(parsed) && isRecord(parsed.virtualPlacement) ? parsed.virtualPlacement : undefined
      const refused = refusalWords(placement?.match)
      return {
        region: isRecord(parsed)
          ? (readRegion((parsed as { region?: unknown }).region) ?? regionOf(stored))
          : regionOf(stored),
        outcome: same ? "unchanged" : "changed",
        detail: {
          kind: "placeholder",
          same,
          ordinary: same && ordinary !== undefined && ordinary === reference && ordinary !== withoutImage,
          refused,
        },
      }
    }
  }
  if (cb) {
    const settledRow = at(cb, "marker.settledRow")
    if (
      Number.isSafeInteger(settledRow) &&
      typeof cb.targetFirstBandElapsedMs === "number" &&
      typeof cb.throttledDurationMs === "number"
    ) {
      return {
        outcome: "changed",
        detail: {
          kind: "smooth-scroll",
          settledRow: settledRow as number,
          firstElapsedMs: Math.round(cb.targetFirstBandElapsedMs),
          throttledMs: Math.round(cb.throttledDurationMs),
        },
      }
    }
    if (isDigest(cb.bottom) && isDigest(cb.afterOsc720)) {
      const stayedAtBottom = cb.afterOsc720 === cb.bottom
      return { outcome: stayedAtBottom ? "unchanged" : "changed", detail: { kind: "scroll-up", stayedAtBottom } }
    }
    if (stored.featureId === "extensions.kitty-graphics.animation" && typeof cb.playbackElapsedMs === "number") {
      const samples = Array.isArray(cb.playbackSamples)
        ? cb.playbackSamples.flatMap((sample) => {
            const digest = isRecord(sample) ? sample.digest : undefined
            return isDigest(digest) ? [digest] : []
          })
        : []
      // Each command the probe sent for the animation left a readback; a refusal there is the read the verdict
      // rests on, and the bytes are never shown on a kitty-graphics card, so the card quotes its words.
      const readbacks = Array.isArray(cb.replies) ? cb.replies : []
      const refused =
        readbacks
          .map((reply) => (isRecord(reply) && isRecord(reply.readback) ? refusalWords(reply.readback.match) : false))
          .find(Boolean) || false
      return {
        region: readRegion(cb.region) ?? regionOf(stored),
        outcome: samples.length > 1 && samples.every((digest) => digest === samples[0]) ? "unchanged" : "changed",
        detail: {
          kind: "animation",
          elapsedMs: Math.round(cb.playbackElapsedMs),
          refused,
          samplesEqual: samples.length > 1 && samples.every((digest) => digest === samples[0]),
        },
      }
    }
    const fromCols = at(cb, "initial.cols")
    const shrink = at(cb, "mainShrink.outcome")
    const grow = at(cb, "mainGrow.outcome")
    if (
      Number.isSafeInteger(fromCols) &&
      Number.isSafeInteger(cb.targetNarrowCols) &&
      typeof shrink === "string" &&
      REFLOW_OUTCOMES.has(shrink) &&
      typeof grow === "string" &&
      REFLOW_OUTCOMES.has(grow)
    ) {
      return {
        outcome: "changed",
        detail: { kind: "reflow", fromCols: fromCols as number, toCols: cb.targetNarrowCols as number, shrink, grow },
      }
    }
    if (stored.featureId === "scrollback.viewport-hold-output") {
      return { outcome: "changed", detail: { kind: "viewport-hold" } }
    }
  }
  if (stored.featureId === "extensions.osc555-flash" && stored.status === "unsupported") {
    const firstSampleMs = at(stored.callback, "firstSampleMs")
    if (typeof firstSampleMs === "number") return { outcome: "unchanged", detail: { kind: "flash", firstSampleMs } }
  }
  if (stored.featureId === "extensions.osc22-pointer") {
    const parsed = parseEmbeddedJson(stored.assertions[0]?.observed)
    const frames = isRecord(parsed) && Array.isArray(parsed.frames) ? parsed.frames : []
    const baseline = frames.find((f) => isRecord(f) && typeof f.label === "string" && f.label.includes("baseline"))
    const crosshair = frames.find((f) => isRecord(f) && typeof f.label === "string" && f.label.includes("crosshair"))
    const unchanged =
      isRecord(baseline) &&
      isRecord(crosshair) &&
      isDigest(baseline.pixelsDigest) &&
      baseline.pixelsDigest === crosshair.pixelsDigest
    return { outcome: unchanged ? "unchanged" : "changed", detail: { kind: "pointer", unchanged } }
  }
  return undefined
}

/** Extract a structured screen outcome and optional closed detail from recorded capture digests. */
/** Each pair's two cells, drawn together, against the same characters drawn apart in the same cells (#34529). */
function ligatureScreen(
  stored: StoredEvidence,
  capture: Record<string, unknown> | undefined,
): ScreenResult | undefined {
  if (stored.featureId !== "extensions.font-ligatures" || !Array.isArray(capture?.samples)) return undefined
  const digests = (phase: string) =>
    new Map(
      (capture.samples as unknown[]).flatMap((sample) => {
        const [column, digest] = [at(sample, "column"), at(sample, "digest")]
        return at(sample, "phase") === phase && typeof column === "number" && isDigest(digest) ? [[column, digest]] : []
      }),
    )
  const [first, second, together] = [digests("first"), digests("second"), digests("target")]
  const passed = stored.status === "supported"
  const whole =
    first.size > 0 && [...first.keys()].every((c) => second.has(c + 1) && together.has(c) && together.has(c + 1))
  if (!whole) return passed ? undefined : { outcome: "unchanged", detail: { kind: "ligatures" } }
  const changed = [...first].filter(
    ([column, digest]) => together.get(column) !== digest || together.get(column + 1) !== second.get(column + 1),
  ).length
  if (changed > 0 !== passed) fail(stored, "screen", "operator pairs that don't fit their result")
  const font = capture.configuredLigatureFont === "JetBrains Mono" ? { font: "JetBrains Mono" } : {}
  const fontProof = capture.fontProof
  let fontVerified = false
  if (fontProof !== undefined) {
    if (
      !isRecord(fontProof) ||
      fontProof.font !== capture.configuredLigatureFont ||
      at(fontProof, "shapeMatch.qualified") !== true ||
      typeof capture.qualifiedLigatureFont !== "string" ||
      !capture.qualifiedLigatureFont.startsWith(`${fontProof.font} (`)
    ) {
      fail(stored, "screen", "ligature font-in-use proof whose shape match did not qualify")
    }
    fontVerified = true
  }
  return {
    outcome: passed ? "expected" : "unchanged",
    detail: { kind: "ligatures", pairs: first.size, changed, ...font, ...(fontVerified && { fontVerified: true }) },
  }
}

/** The condition the run was judged by says which of its two ways a flag passed. */
function flagScreen(stored: StoredEvidence): ScreenResult | undefined {
  const judged = /^Each flag is (one|a single) drawing across two columns/.exec(stored.assertions[0]?.expected ?? "")
  if (stored.featureId !== "text.wide.emoji-flags" || !judged) return undefined
  const passed = stored.status === "supported"
  const control = at(stored.callback, "colorEmojiControl")
  if (control !== undefined) {
    if (!passed && (at(control, "drawn") !== true || at(control, "inColor") !== true)) {
      fail(stored, "screen", "split flags without a drawn color emoji control")
    }
    const fontBlock = at(control, "font")
    if (fontBlock !== undefined && typeof at(fontBlock, "family") !== "string") {
      fail(stored, "screen", "flag color emoji control with an unreadable font name")
    }
  }
  const family = at(control, "font.family")
  const font = family === "Noto Color Emoji" ? { font: "Noto Color Emoji" } : {}
  const drawn = !passed ? "letters" : judged[1] === "one" ? "picture" : "character"
  return { outcome: passed ? "expected" : "changed", detail: { kind: "flags", drawn, ...font } }
}

function themeSwitchScreen(stored: StoredEvidence): ScreenResult | undefined {
  const [off, on, offAgain] = ["off", "on", "offAgain"].map((key) => at(stored.callback, key))
  if (stored.featureId !== "modes.color-scheme-reporting" || !off || !Array.isArray(on) || !offAgain) return undefined
  const turns: unknown[] = [off, ...on, offAgain]
  const [reports, answers, grounds] = ["report", "answer", "textBackground"].map((key) => turns.map((t) => at(t, key)))
  const [codes, expected] = [
    ["", "\x1b[?997;2n", "\x1b[?997;1n", ""],
    ["1", "2", "1", "2"],
  ]
  const same = (list: unknown[] | undefined, other: readonly unknown[]) =>
    JSON.stringify(list) === JSON.stringify(other)
  const passed = stored.status === "supported"
  const [dark, light] = grounds as [unknown, unknown]
  const followed = typeof dark === "string" && typeof light === "string" && dark !== light
  const seen = passed ? "report" : same(answers, expected) ? "answer" : "background"
  if (
    !same(reports, passed ? codes : ["", "", "", ""]) ||
    (seen === "background" && !(followed && same(grounds, [dark, light, dark, light])))
  ) {
    fail(stored, "screen", "a light/dark reading that doesn't fit its result")
  }
  return {
    outcome: passed ? "expected" : "changed",
    detail: { kind: "theme-switch", seen, ...(stored.subjectKind === "mux" && { mux: true as const }) },
  }
}

/** A color that is right, but not to the last digit: the run names the one found and the one it is nearest to (#34529). */
function nearestColorScreen(stored: StoredEvidence): ScreenResult | undefined {
  const decision = at(stored.callback, "colorDecision")
  if (at(decision, "decidedBy") !== "nearest" || stored.status !== "supported") return undefined
  const [found, references] = [at(decision, "found"), at(decision, "references")]
  const of =
    stored.featureId === "erase.el-with-attrs"
      ? "erased"
      : stored.featureId === "modes.reverse-video"
        ? "reversed"
        : "images"
  const pairs = {
    erased: [[found, at(references, "setBackground")]],
    reversed: [
      [at(found, "on"), at(references, "swapped")],
      [at(found, "off"), at(references, "normal")],
    ],
    images: [
      [at(found, "red"), at(references, "first")],
      [at(found, "blue"), at(references, "second")],
    ],
  }[of].map(([seen, reference]) => ({ found: String(seen), reference: String(reference) }))
  if (!pairs.every((pair) => [pair.found, pair.reference].every((color) => /^#[0-9a-f]{6}$/.test(color)))) {
    fail(stored, "screen", "a nearest color without its two colors")
  }
  return { outcome: "expected", detail: { kind: "nearest-color", of, pairs } }
}

/** Terminal's own mark on two lines shows what a mark looks like in this run; the command had two others. */
function ownMarkScreen(stored: StoredEvidence): ScreenResult | undefined {
  const rows = ["ownStart", "ownEnd", "targetRow1", "targetRow2", "unknown"].map((key) => at(stored.callback, key))
  if (!rows[0] || !rows[2]) return undefined
  const changed = rows.map((row) => at(row, "beforeDigest") !== at(row, "afterDigest"))
  const made = stored.status === "supported"
  if (!rows.every(Boolean) || changed.join() !== [true, true, made, made, false].join()) {
    fail(stored, "screen", "prompt marks that don't fit their result")
  }
  return { outcome: made ? "expected" : "unchanged", detail: { kind: "own-marks", made } }
}

/**
 * Scroll rate (DECSSCLS): jump mode vs 9 lines a second, checking whether the red band has already reached its row.
 * Applies to Yes runs and to Piece-65 runs that checked the jump control across multiple looks (`controlLooks`);
 * earlier No runs without `controlLooks` keep their existing `smooth-scroll` detail.
 */
function scrollRateScreen(stored: StoredEvidence, cb: Record<string, unknown> | undefined): ScreenResult | undefined {
  if (stored.featureId !== "modes.decsscls" || !cb) return undefined
  const passed = stored.status === "supported"
  if (!passed && typeof cb.controlLooks !== "number") return undefined
  const settledRow = at(cb, "marker.settledRow")
  const lines = cb.lines
  const controlBand = at(cb, "marker.control")
  const targetBand = at(cb, "marker.target")
  const pairOf = (value: unknown, first: boolean, second: boolean) =>
    Array.isArray(value) && value.length === 2 && value[0] === first && value[1] === second
  if (
    !Number.isSafeInteger(settledRow) ||
    !Number.isSafeInteger(lines) ||
    typeof cb.targetFirstBandElapsedMs !== "number" ||
    typeof cb.throttledDurationMs !== "number" ||
    cb.controlChanged !== false ||
    !pairOf(controlBand, true, true) ||
    (passed
      ? !pairOf(targetBand, false, true) || cb.targetChanged !== true
      : !pairOf(targetBand, true, true) || cb.targetFirstBandElapsedMs >= cb.throttledDurationMs)
  ) {
    fail(stored, "screen", "scroll-rate pictures whose control or marker don't fit")
  }
  return {
    outcome: passed ? "expected" : "changed",
    detail: { kind: "scroll-rate", slowed: passed, lines: lines as number, settledRow: settledRow as number },
  }
}

function altScreen1047RetentionEmpties(stored: StoredEvidence): ScreenResult | undefined {
  if (stored.featureId !== "modes.altscreen-1047" || stored.status !== "supported") return undefined
  if (!Array.isArray(stored.callback) || stored.callback.length !== 3) return undefined
  const partOutcome = (part: unknown): string | undefined => {
    const tests = at(part, "tests")
    if (Array.isArray(tests)) {
      const first = tests.find((t) => isRecord(t) && typeof t.status === "string") as { status?: string } | undefined
      if (first?.status) return first.status
    }
    const resp = parseEmbeddedJson(at(part, "response"))
    const match = at(resp, "match")
    if (match === "expected") return "supported"
    if (match === "ignored" || match === "unchanged") return "unsupported"
    return undefined
  }
  const [restore, retention, cleared] = stored.callback.map(partOutcome)
  if (restore !== "supported" || retention !== "unsupported" || cleared !== "supported") return undefined
  const clearedResp = parseEmbeddedJson(at(stored.callback[2], "response"))
  const region = (isRecord(clearedResp) ? readRegion(clearedResp.region) : undefined) ?? regionOf(stored)
  return { region, outcome: "expected", detail: { kind: "altscreen-1047-empties" } }
}

function tmuxClientSgrScreen(stored: StoredEvidence): ScreenResult | undefined {
  if (
    (stored.featureId !== "sgr.overline" && stored.featureId !== "sgr.underline-color-indexed") ||
    stored.status !== "supported"
  ) {
    return undefined
  }
  const nestedCapture = parseEmbeddedJson(at(stored.callback, "capture"))
  const observedObj = parseEmbeddedJson(stored.assertions[0]?.observed)
  const payload = [stored.callback, nestedCapture, observedObj].find(
    (entry) => isRecord(entry) && at(entry, "tmuxClient") !== undefined,
  )
  if (!payload || !isRecord(payload)) return undefined
  const capability = stored.featureId === "sgr.overline" ? "overline" : "usstyle"
  const features = at(payload, "tmuxClient.features")
  const hasFeature = Array.isArray(features) && features.includes(capability)
  const colors = at(payload, "colors")
  const hasColors =
    capability === "overline" ||
    (Array.isArray(colors) &&
      colors.length >= 2 &&
      colors.every((c) => isRecord(c) && Number.isSafeInteger(c.index) && c.apart === true))
  if (!hasFeature || !hasColors) {
    fail(stored, "screen", "a tmux client capability reading whose feature list or palette check is missing")
  }
  return {
    region: readRegion(at(payload, "picture.region")) ?? regionOf(stored),
    outcome: "expected",
    detail: { kind: "tmux-client-sgr", capability },
  }
}

function screenResult(stored: StoredEvidence, kind: "screen" | "text-readback"): ScreenResult {
  const captures = captureObjects(stored.callback)
  const resolved =
    altScreen1047RetentionEmpties(stored) ??
    tmuxClientSgrScreen(stored) ??
    ligatureScreen(stored, captures[0]) ??
    flagScreen(stored) ??
    nearestColorScreen(stored) ??
    ownMarkScreen(stored) ??
    scrollRateScreen(stored, captures[0]) ??
    screenTripleOutcome(stored, captures) ??
    screenSamplesOutcome(stored, captures) ??
    screenSpecializedDetail(stored, captures[0])
  if (resolved) return resolved
  // No stored comparison: the outcome is the cell's own decided result, which its assertions reached.
  if (stored.assertions.length === 0) fail(stored, kind, "no stored comparison and no assertion")
  if (stored.status === "supported") return { region: regionOf(stored), outcome: "held" }
  if (stored.status === "unsupported") return { region: regionOf(stored), outcome: "unrecorded" }
  return fail(stored, kind, `a screen read with status ${stored.status}`)
}

function readingValue(stored: StoredEvidence, value: unknown, path: string): CardValue {
  if (value === undefined) fail(stored, "app-state", `no stored reading ${path}`)
  if (value === null || value === "") return { absent: true }
  if (typeof value !== "string") fail(stored, "app-state", `reading ${path} is not text`)
  return wroteIt(value, stored) ? { shown: value } : withheld(value)
}

const optional = (path: string) => path.endsWith("?")
const bare = (path: string) => path.replace(/\?$/, "")

/** The first declared read whose required paths this record holds. */
function declaredRead(stored: StoredEvidence): AppStateRead | undefined {
  const required = (read: AppStateRead): string[] => {
    if (read.read === "readings") return read.readings.map(([, path]) => path)
    if (read.read === "sequence") return [read.set, read.readings, read.after]
    if (read.read === "counts") return read.counts.map(([, path]) => path).filter((path) => !optional(path))
    if (read.read === "cursor") return ["control", "readings"]
    if (read.read === "mux-progress")
      return ["before", "control", "secondControl", "indeterminate", "cleared", "restored"]
    if (read.read === "taskbar-progress") return ["maskPixels", "taskbarNotes"]
    if (read.read === "links") return ["links"]
    if (read.read === "link-clicks") return ["detail.opener", "detail.steps"]
    if (read.read === "outer-reverse") return ["outerCommands.findings", "pixels"]
    if (read.read === "mux-outer-title") return ["outerCommands.findings"]
    return ["outerCommands"]
  }
  return APP_STATE_READS[stored.featureId]?.find((read) =>
    required(read).every((path) => at(stored.callback, path) !== undefined),
  )
}

function textList(stored: StoredEvidence, path: string): string[] {
  const value = at(stored.callback, path)
  if (!Array.isArray(value) || !value.every((item) => typeof item === "string")) {
    fail(stored, "app-state", `reading ${path} is not a list of text`)
  }
  return value as string[]
}

/** Each character's stored link: its address, or null for none. */
function linkList(stored: StoredEvidence, value: unknown): Array<string | null> {
  if (
    !Array.isArray(value) ||
    !value.every(
      (link) => at(link, "reported") === true && (at(link, "uri") === null || typeof at(link, "uri") === "string"),
    )
  ) {
    fail(stored, "app-state", "a link read without an address or none for each character")
  }
  return (value as unknown[]).map((link) => at(link, "uri") as string | null)
}

/** Clicks in order: visible address, plain word, word in a made-up command, word with the link, plain word, address. */
function linkClicks(stored: StoredEvidence): EvidenceFacts {
  const steps = at(stored.callback, "detail.steps")
  const opened = Array.isArray(steps) ? steps.map((step) => at(step, "opened")) : []
  const [first, plain, madeUp, linked, again, last] = opened
  const address = (value: unknown, letter: string) =>
    typeof value === "string" && value.startsWith("https://example.com/") && value.endsWith(letter)
  const rawGesture = at(stored.callback, "detail.gesture")
  if (rawGesture !== undefined && rawGesture !== "click" && rawGesture !== "ctrl-click") {
    fail(stored, "app-state", `link click with an unrecognized gesture ${JSON.stringify(rawGesture)}`)
  }
  const gesture = rawGesture as "click" | "ctrl-click" | undefined
  const pointerProof = at(stored.callback, "detail.pointerProof")
  if (pointerProof !== undefined) {
    const cellOf = (key: string) => {
      const col = at(pointerProof, `${key}.col`)
      const row = at(pointerProof, `${key}.row`)
      return Number.isSafeInteger(col) && Number.isSafeInteger(row) ? { col: col as number, row: row as number } : null
    }
    const [target, move, click] = [cellOf("target"), cellOf("move"), cellOf("click")]
    if (
      !target ||
      !move ||
      !click ||
      Math.abs(move.col - target.col) > 1 ||
      Math.abs(move.row - target.row) > 1 ||
      Math.abs(click.col - target.col) > 1 ||
      Math.abs(click.row - target.row) > 1
    ) {
      fail(stored, "app-state", "link clicks whose pointer move/click calibration missed the target cell")
    }
  }
  const passed = stored.status === "supported"
  if (!passed && gesture !== undefined) {
    const portal = at(stored.callback, "detail.portal")
    const program = at(stored.callback, "detail.program")
    if (program === "ghostty") {
      if (at(portal, "checked") !== true || at(portal, "active") !== false) {
        fail(stored, "app-state", "Ghostty link No without a verified inactive desktop portal check")
      }
    } else if (portal !== undefined && (at(portal, "checked") !== true || at(portal, "active") === true)) {
      fail(stored, "app-state", "link No while a desktop portal was active or unchecked")
    }
    const timing = at(stored.callback, "detail.timing")
    const waited = at(timing, "waitedOnTargetMs")
    const required = at(timing, "requiredNoWaitMs")
    const slowest = at(timing, "slowestOpenMs")
    if (
      typeof waited !== "number" ||
      typeof required !== "number" ||
      typeof slowest !== "number" ||
      required < 3000 ||
      waited < required
    ) {
      fail(stored, "app-state", "link No without a full post-click wait")
    }
    if (at(stored.callback, "detail.directSelfTest.ok") !== true) {
      fail(stored, "app-state", "link No without a verified direct opener self-test")
    }
  }
  if (
    opened.length !== 6 ||
    !address(first, "a") ||
    !address(last, "f") ||
    [plain, madeUp, again].some((value) => value !== "") ||
    !(linked === "" || address(linked, "d")) ||
    (linked !== "") !== passed
  ) {
    fail(stored, "app-state", "clicks on a link without the controls that open a visible address and nothing else")
  }
  return {
    kind: "app-state",
    read: "link-clicks",
    clicks: opened.length,
    opened: linked !== "",
    ...(gesture !== undefined && { gesture }),
  }
}

function declaredFacts(stored: StoredEvidence, read: AppStateRead): EvidenceFacts {
  if (read.read === "links") {
    const kept = linkList(stored, at(stored.callback, "links"))
    const put = linkList(stored, at(parseEmbeddedJson(stored.assertions[0]?.expected), "links"))
    const linked = put.filter((uri) => uri !== null).length
    if (kept.length !== put.length || linked === 0) {
      fail(stored, "app-state", "a link read that does not cover the characters its assertion names")
    }
    return {
      kind: "app-state",
      read: "links",
      linked,
      carried: put.filter((uri, index) => uri !== null && kept[index] === uri).length,
      beside: put.length - linked,
      leaked: put.filter((uri, index) => uri === null && kept[index] !== null).length,
    }
  }
  if (read.read === "link-clicks") return linkClicks(stored)
  if (read.read === "readings") {
    return {
      kind: "app-state",
      read: "readings",
      surface: read.surface,
      readings: read.readings.map(([label, path]) => ({
        label,
        value: readingValue(stored, at(stored.callback, path), path),
      })),
    }
  }
  if (read.read === "sequence") {
    const set = textList(stored, read.set)
    const readings = textList(stored, read.readings)
    return {
      kind: "app-state",
      read: "sequence",
      surface: read.surface,
      set: set.length,
      matched: set.filter((value, index) => readings[index] === value).length,
      after: readingValue(stored, at(stored.callback, read.after), read.after),
    }
  }
  if (read.read === "counts") {
    return {
      kind: "app-state",
      read: "counts",
      surface: read.surface,
      counts: read.counts.flatMap(([label, path, endedBy]) => {
        const lines = at(stored.callback, bare(path))
        if (lines === undefined && optional(path)) return []
        if (lines === null && endedBy !== undefined && Number(at(stored.callback, endedBy)) > 0) return []
        if (!Number.isSafeInteger(lines)) fail(stored, "app-state", `count ${bare(path)} is not a whole number`)
        return [{ label, lines: lines as number }]
      }),
    }
  }
  if (read.read === "cursor") {
    // The cursor position each report must leave is the one the run's own assertion recorded.
    const control = at(stored.callback, "control")
    const readings = at(stored.callback, "readings")
    const left = /leaves (cursor row \d+ col \d+)$/.exec(stored.assertions[0]?.expected ?? "")?.[1]
    if (
      typeof control !== "string" ||
      !Array.isArray(readings) ||
      !readings.every((reading) => typeof at(reading, "shown") === "string") ||
      left === undefined
    ) {
      fail(stored, "app-state", "a cursor read without its control, its readings and the position they must leave")
    }
    return {
      kind: "app-state",
      read: "cursor",
      command: read.command,
      control: control.replace(/^cursor /, ""),
      reports: readings.length,
      unchanged: readings.filter((reading) => at(reading, "shown") === left).length,
    }
  }
  if (read.read === "mux-progress") {
    const labels: ReadonlyArray<readonly [key: string, label: string]> = [
      ["before", "before any write"],
      ["control", "the first control"],
      ["secondControl", "the second control"],
      ["indeterminate", "the indeterminate write"],
      ["cleared", "the clear"],
      ["restored", "the restore"],
    ]
    return {
      kind: "app-state",
      read: "mux-progress",
      steps: labels.map(([key, label]) => {
        const reading = at(stored.callback, key)
        const state = at(reading, "state")
        const value = at(reading, "value")
        if (!Number.isSafeInteger(state) || !(value === null || Number.isSafeInteger(value))) {
          fail(stored, "app-state", `a mux progress read without its ${key} state and value`)
        }
        return { label, state: state as number, value: value as number | null }
      }),
    }
  }
  if (read.read === "taskbar-progress") {
    const [p, n] = [at(stored.callback, "maskPixels"), at(stored.callback, "taskbarNotes")]
    const ok =
      /^(at rest|changed( transiently)?|different|missing or changed|like the control, (back at rest|did not clear)|same pixels and colors, back at rest)$/
    const isOk = (v: unknown) => typeof v === "string" && ok.test(v)
    if (!Number.isSafeInteger(p) || !Array.isArray(n) || n.length !== 4 || !n.every(isOk))
      fail(stored, "app-state", "a taskbar progress read with unexpected values")
    return { kind: "app-state", read: "taskbar-progress", pixels: p as number, notes: n as string[] }
  }
  if (read.read === "outer-reverse") {
    const [held, blankReversed, drawnOnly, restored, lateSet] = [
      "held",
      "blankReversed",
      "drawnOnly",
      "restored",
      "lateSet",
    ].map((key) => at(stored.callback, `outerCommands.findings.${key}`))
    const pixels = at(stored.callback, "pixels")
    if (
      [held, blankReversed, drawnOnly, restored, lateSet].some((value) => typeof value !== "boolean") ||
      (pixels !== "supported" && pixels !== "unsupported")
    ) {
      fail(stored, "app-state", "a reverse-video outer read without its findings and the pixel outcome")
    }
    return {
      kind: "app-state",
      read: "outer-reverse",
      route:
        held && blankReversed
          ? "both"
          : held
            ? "held"
            : blankReversed
              ? "redrawn"
              : drawnOnly
                ? "drawn-only"
                : lateSet
                  ? "late"
                  : "none",
      restored: restored as boolean,
      reversed: pixels === "supported",
    }
  }
  if (read.read === "mux-outer-title") {
    const [first, made, title, icon, restored, other, closed] = [
      "first",
      "made",
      "title",
      "icon",
      "restored",
      "other",
      "closed",
    ].map((key) => at(stored.callback, `outerCommands.findings.${key}`))
    const passed = stored.status === "supported"
    const failed = stored.status === "unsupported"
    const allBool = [first, made, title, icon, restored, other, closed].every((value) => typeof value === "boolean")
    const fits =
      allBool &&
      first === true &&
      made === false &&
      ((read.asks === "title-and-icon" &&
        ((passed && title === true && icon === true) ||
          (failed && closed === true && title === true && icon === false))) ||
        (read.asks === "icon" &&
          ((passed && icon === true && title === false) ||
            (failed && (title === true || (closed === true && icon === false))))) ||
        (read.asks === "title" && passed && title === true) ||
        (read.asks === "restore" &&
          ((passed && title === true && restored === true && other === false) ||
            (failed && closed === true && restored === false))))
    if (!fits) {
      fail(stored, "app-state", "a multiplexer title log reading whose controls don't fit its result")
    }
    const passedOn = at(stored.callback, "outerCommands.passedOn")
    return {
      kind: "app-state",
      read: "mux-outer-title",
      asks: read.asks,
      title: title as boolean,
      icon: icon as boolean,
      restored: restored as boolean,
      ...(passedOn === "title-by-setting" && { titleSetting: titleSetting(stored) }),
    }
  }
  const sent = at(stored.callback, "outerCommands.targetSent")
  // Herdr OSC 9;4 (#34529 Piece 43 Step 6 / Piece 82.4 / Piece 131 (b)): whole-window unchanged + outer log shows
  // window title & printed text.
  if (stored.featureId === "extensions.osc9-progress" && at(stored.callback, "seen.herdrProgressCheck") === true) {
    const nonce = at(stored.callback, "outerCommands.detail.nonce")
    const lines = at(stored.callback, "outerCommands.detail.unknown.lines")
    const controls = at(stored.callback, "outerCommands.detail.commands.control")
    const passedOn = at(stored.callback, "outerCommands.passedOn")
    const controlArrived =
      (typeof controls === "number" && Number.isSafeInteger(controls) && controls >= 0) ||
      (typeof nonce === "string" &&
        Array.isArray(lines) &&
        wroteIt(nonce, stored) &&
        lines.some((line) => typeof line === "string" && line.includes(nonce)))
    if (
      stored.status !== "unsupported" ||
      sent !== false ||
      (passedOn !== "title" && passedOn !== "title-by-setting") ||
      !controlArrived ||
      at(stored.callback, "seen.wholeWindowUnchanged") !== true
    ) {
      fail(
        stored,
        "app-state",
        "a progress outer-log reading without the window title, the printed text control, and wholeWindowUnchanged",
      )
    }
    return {
      kind: "app-state",
      read: "herdr-progress",
      ...(passedOn === "title-by-setting" && { titleSetting: titleSetting(stored) }),
    }
  }
  // The checksum request (#34529): the title's own place in the stored bytes proves everything before it was read, and
  // the same terminal, started directly, received this very command.
  if (at(stored.callback, "outerCommands.findings.rawBytes") === true) {
    const passed = at(stored.callback, "outerCommands.passedOn")
    if (
      sent !== false ||
      at(stored.callback, "outerCommands.detail.exactTargetFound") !== false ||
      at(stored.callback, "outerCommands.findings.titleAfterCommand") !== true ||
      at(stored.callback, "outerCommands.detail.directControl.commandPresent") !== true ||
      (passed !== "title" && passed !== "title-by-setting")
    ) {
      fail(stored, "app-state", "received bytes without the title behind the command, or without the direct control")
    }
    return {
      kind: "app-state",
      read: "outer-log",
      command: read.command,
      control: "the title sent after it",
      ...(passed === "title-by-setting" && { titleSetting: titleSetting(stored) }),
      sent: false,
      controlArrived: true,
      fromBytes: true,
    }
  }
  // Multiplexer DECSCLM (#34529 Piece 82.7): outer log + measured 400-line pace pairs called equal ("same").
  if (stored.featureId === "modes.decsclm") {
    const nonce = at(stored.callback, "outerCommands.detail.nonce")
    const lines = at(stored.callback, "outerCommands.detail.unknown.lines")
    const controls = at(stored.callback, "outerCommands.detail.commands.control")
    const passedOn = at(stored.callback, "outerCommands.passedOn")
    const rawPairs = at(stored.callback, "seen.pace.pairs")
    const validPairs =
      Array.isArray(rawPairs) &&
      rawPairs.length > 0 &&
      rawPairs.every(
        (p) =>
          isRecord(p) &&
          typeof p.on === "number" &&
          Number.isFinite(p.on) &&
          p.on >= 0 &&
          typeof p.off === "number" &&
          Number.isFinite(p.off) &&
          p.off >= 0,
      )
    const controlArrived =
      (typeof controls === "number" && Number.isSafeInteger(controls) && controls >= 0) ||
      (typeof nonce === "string" &&
        Array.isArray(lines) &&
        wroteIt(nonce, stored) &&
        lines.some((line) => typeof line === "string" && line.includes(nonce)))
    if (
      stored.status !== "unsupported" ||
      sent !== false ||
      !controlArrived ||
      at(stored.callback, "seen.pace.verdict") !== "same" ||
      !validPairs
    ) {
      fail(stored, "app-state", "a smooth-scrolling outer-log reading without equal measured times for 400 lines")
    }
    const control =
      passedOn === undefined
        ? read.control
        : passedOn === "nothing"
          ? "the text printed after it"
          : "the text and the title sent after it"
    return {
      kind: "app-state",
      read: "outer-decsclm",
      pairs: (rawPairs as Array<{ on: number; off: number }>).map(({ on, off }) => ({ on, off })),
      control,
      ...(passedOn === "title-by-setting" && { titleSetting: titleSetting(stored) }),
    }
  }
  // GNU Screen modes.synchronized-output (#34529 Piece 87 Part C): Kitty outer log + direct Kitty control + CPR fence.
  if (stored.featureId === "modes.synchronized-output") {
    const nonce = at(stored.callback, "outerCommands.detail.nonce")
    const lines = at(stored.callback, "outerCommands.detail.unknown.lines")
    const controls = at(stored.callback, "outerCommands.detail.commands.control")
    const passedOn = at(stored.callback, "outerCommands.passedOn")
    const fenceRow = at(stored.callback, "seen.fence.row")
    const fenceCol = at(stored.callback, "seen.fence.col")
    const controlArrived =
      (typeof controls === "number" && Number.isSafeInteger(controls) && controls >= 0) ||
      (typeof nonce === "string" &&
        Array.isArray(lines) &&
        wroteIt(nonce, stored) &&
        lines.some((line) => typeof line === "string" && line.includes(nonce)))
    if (
      stored.status !== "unsupported" ||
      sent !== false ||
      (passedOn !== "title" && passedOn !== "title-by-setting") ||
      at(stored.callback, "outerCommands.findings.directKittyControlVerified") !== true ||
      at(stored.callback, "outerCommands.detail.directControl.commandPresent") !== true ||
      !Number.isSafeInteger(fenceRow) ||
      !Number.isSafeInteger(fenceCol) ||
      !controlArrived
    ) {
      fail(
        stored,
        "app-state",
        "a synchronized-output outer-log reading without its direct control, title, or cursor fence",
      )
    }
    return {
      kind: "app-state",
      read: "outer-log",
      command: read.command,
      control: "the text and the title sent after it",
      ...(passedOn === "title-by-setting" && { titleSetting: titleSetting(stored) }),
      sent: false,
      controlArrived: true,
    }
  }
  // GNU Screen modes.color-scheme-reporting (#34529 Piece 112 / Piece 113): Kitty outer log + direct Kitty control + silent CSI ? 996 n + zero CSI ? 997 + CPR fence.
  if (stored.featureId === "modes.color-scheme-reporting") {
    const nonce = at(stored.callback, "outerCommands.detail.nonce")
    const lines = at(stored.callback, "outerCommands.detail.unknown.lines")
    const controls = at(stored.callback, "outerCommands.detail.commands.control")
    const passedOn = at(stored.callback, "outerCommands.passedOn")
    const fenceRow = at(stored.callback, "seen.fence.row")
    const fenceCol = at(stored.callback, "seen.fence.col")
    const controlArrived =
      (typeof controls === "number" && Number.isSafeInteger(controls) && controls >= 0) ||
      (typeof nonce === "string" &&
        Array.isArray(lines) &&
        wroteIt(nonce, stored) &&
        lines.some((line) => typeof line === "string" && line.includes(nonce)))
    if (
      stored.status !== "unsupported" ||
      sent !== false ||
      (passedOn !== "title" && passedOn !== "title-by-setting") ||
      at(stored.callback, "outerCommands.findings.directKittyControlVerified") !== true ||
      at(stored.callback, "outerCommands.detail.directControl.commandPresent") !== true ||
      !Number.isSafeInteger(fenceRow) ||
      !Number.isSafeInteger(fenceCol) ||
      at(stored.callback, "seen.schemeSilent") !== true ||
      at(stored.callback, "seen.noReport997") !== true ||
      !controlArrived
    ) {
      fail(
        stored,
        "app-state",
        "a color-scheme outer-log reading without silent query, zero 997 reports, direct control, title, or cursor fence",
      )
    }
    return {
      kind: "app-state",
      read: "outer-log",
      command: read.command,
      control: "the text and the title sent after it",
      ...(passedOn === "title-by-setting" && { titleSetting: titleSetting(stored) }),
      sent: false,
      controlArrived: true,
      schemeSilent: true,
    }
  }
  // Piece 127 (#34529) controlled Kitty outer-log rows: command absent, text+title arrived, CPR fence answered, direct Kitty control confirmed.
  if (at(stored.callback, "seen.controlledKittyLog") === true) {
    const nonce = at(stored.callback, "outerCommands.detail.nonce")
    const lines = at(stored.callback, "outerCommands.detail.unknown.lines")
    const controls = at(stored.callback, "outerCommands.detail.commands.control")
    const passedOn = at(stored.callback, "outerCommands.passedOn")
    const fenceRow = at(stored.callback, "seen.fence.row")
    const fenceCol = at(stored.callback, "seen.fence.col")
    const controlArrived =
      (typeof controls === "number" && Number.isSafeInteger(controls) && controls >= 0) ||
      (typeof nonce === "string" &&
        Array.isArray(lines) &&
        wroteIt(nonce, stored) &&
        lines.some((line) => typeof line === "string" && line.includes(nonce)))
    if (
      stored.status !== "unsupported" ||
      sent !== false ||
      (passedOn !== "title" && passedOn !== "title-by-setting") ||
      at(stored.callback, "outerCommands.findings.directKittyControlVerified") !== true ||
      at(stored.callback, "outerCommands.detail.directControl.commandPresent") !== true ||
      !Number.isSafeInteger(fenceRow) ||
      !Number.isSafeInteger(fenceCol) ||
      !controlArrived
    ) {
      fail(
        stored,
        "app-state",
        "a controlled outer-log reading without its direct Kitty control, title, or cursor fence",
      )
    }
    return {
      kind: "app-state",
      read: "outer-log",
      command: read.command,
      control: "the text and the title sent after it",
      ...(passedOn === "title-by-setting" && { titleSetting: titleSetting(stored) }),
      sent: false,
      controlArrived: true,
    }
  }
  // Screen single-screen modes.alt-scroll-1007 (#34529 Piece 43 / Piece 91): all 3 pictures match, wheel sends arrows off/on/off, mode 1007 absent from outer log.
  if (stored.featureId === "modes.alt-scroll-1007" && at(stored.callback, "seen.screenSingleScreen") === true) {
    const nonce = at(stored.callback, "outerCommands.detail.nonce")
    const lines = at(stored.callback, "outerCommands.detail.unknown.lines")
    const controls = at(stored.callback, "outerCommands.detail.commands.control")
    const passedOn = at(stored.callback, "outerCommands.passedOn")
    const picMain = at(stored.callback, "seen.pictures.main")
    const picAlt = at(stored.callback, "seen.pictures.alternate")
    const picRestored = at(stored.callback, "seen.pictures.restored")
    const ctrl = at(stored.callback, "seen.control")
    const turns = ["reset", "set", "again"].map((k) => at(stored.callback, `seen.${k}`))
    const controlArrived =
      (typeof controls === "number" && Number.isSafeInteger(controls) && controls >= 0) ||
      (typeof nonce === "string" &&
        Array.isArray(lines) &&
        wroteIt(nonce, stored) &&
        lines.some((line) => typeof line === "string" && line.includes(nonce)))
    if (
      stored.status !== "unsupported" ||
      sent !== false ||
      !controlArrived ||
      at(stored.callback, "seen.pictures.switches") !== false ||
      !isDigest(picMain) ||
      picAlt !== picMain ||
      picRestored !== picMain ||
      typeof ctrl !== "string" ||
      !ctrl.startsWith("\x1b[<64;") ||
      turns.some((t) => typeof t !== "string" || !/^\x1b[[O]A/.test(t))
    ) {
      fail(
        stored,
        "app-state",
        "a single-screen alt-scroll reading whose pictures, wheel replies, or outer log controls don't fit",
      )
    }
    return {
      kind: "app-state",
      read: "outer-log",
      command: read.command,
      control: "the text and the title sent after it",
      ...(passedOn === "title-by-setting" && { titleSetting: titleSetting(stored) }),
      sent: false,
      controlArrived: true,
      singleScreen: true,
    }
  }
  const nonce = at(stored.callback, "outerCommands.detail.nonce")
  const lines = at(stored.callback, "outerCommands.detail.unknown.lines")
  const controls = at(stored.callback, "outerCommands.detail.commands.control")
  if (
    typeof sent !== "boolean" ||
    typeof nonce !== "string" ||
    !Array.isArray(lines) ||
    !Number.isSafeInteger(controls)
  ) {
    fail(stored, "app-state", "an outer command log without the target, the control's text and the logged lines")
  }
  // Newer runs also print a text right after the command and store what the multiplexer passed on with it (#34529).
  const passedOn = at(stored.callback, "outerCommands.passedOn")
  const control =
    passedOn === undefined
      ? read.control
      : passedOn === "nothing"
        ? "the text printed after it"
        : "the text and the title sent after it"
  return {
    kind: "app-state",
    read: "outer-log",
    command: read.command,
    control,
    ...(passedOn === "title-by-setting" && { titleSetting: titleSetting(stored) }),
    sent,
    // Newer runs store where the control stands in the log (0 = at its start), older ones how often it came.
    controlArrived:
      (passedOn === undefined ? (controls as number) > 0 : (controls as number) >= 0) ||
      (wroteIt(nonce, stored) && lines.some((line) => typeof line === "string" && line.includes(nonce))),
  }
}

/**
 * #34529: the Windows console's own report on each command, or the log in which VS Code and Cursor list the commands
 * they don't know (their record names its `source`). It proves "not handled" only when every form of the command
 * came back FAIL, a known command came back OK with its effect seen, and a made-up one came back FAIL.
 */
function consoleTrace(stored: StoredEvidence): EvidenceFacts | undefined {
  const commands = at(stored.callback, "commands")
  if (!Array.isArray(commands) || at(stored.callback, "known.effect") === undefined) return undefined
  const isCsiEntry = (entry: unknown) => {
    const body = at(entry, "body")
    return typeof body === "string" && body.startsWith("CSI ")
  }
  const matches = (entry: unknown, answer: string) =>
    isCsiEntry(entry) ? at(entry, "csi") === answer : at(entry, "bel") === answer && at(entry, "st") === answer
  if (
    commands.length === 0 ||
    !commands.every((entry) => matches(entry, "FAIL")) ||
    !matches(at(stored.callback, "known"), "OK") ||
    at(stored.callback, "known.effect") !== true ||
    !matches(at(stored.callback, "unknown"), "FAIL")
  ) {
    fail(stored, "app-state", "a console report that doesn't prove the command unhandled")
  }
  const source = at(stored.callback, "source")
  if (
    source !== undefined &&
    source !== "VS Code" &&
    source !== "Cursor" &&
    source !== "iTerm2" &&
    source !== "Warp" &&
    source !== "Alacritty"
  ) {
    fail(stored, "app-state", "a command report from an app without words of its own")
  }
  // The commands as they went out for the log, from the test's own fixed list. Anything else is not for the page.
  const bodies = commands.map((entry) => at(entry, "body"))
  const plain = (body: unknown): body is string =>
    typeof body === "string" && (/^\d+(?:;[\x20-\x7e]+)?$/.test(body) || /^CSI [\x20-\x7e]+$/.test(body))
  if (source !== undefined && !bodies.every(plain)) fail(stored, "app-state", "a command without its plain text")
  const csi = bodies.some((body) => typeof body === "string" && body.startsWith("CSI "))
  return {
    kind: "app-state",
    read: "console-trace",
    commands: commands.length,
    ...(source !== undefined && { editor: bodies.filter(plain) }),
    ...(source === "iTerm2" && { iterm2: true as const }),
    ...(source === "Warp" && { warp: true as const }),
    ...(source === "Alacritty" && { alacritty: true as const }),
    ...(csi && { csi: true as const }),
  }
}

/**
 * #34529: xterm's own trace, from the same source built with its trace option. It proves "not known" only when each of
 * the test's commands and a made-up one are unrecognized with both endings, and the title command isn't.
 */
function ownTrace(stored: StoredEvidence): EvidenceFacts | undefined {
  const commands = at(stored.callback, "commands")
  // Ghostty drops an unknown command without a word, so its own parser was asked from the same source.
  if (at(stored.callback, "unknownMaxBytes") !== undefined && isRecord(commands)) {
    const each = (entry: unknown, fits: (ending: unknown) => boolean) => fits(at(entry, "st")) && fits(at(entry, "bel"))
    const unknown = (entry: unknown, body: unknown) =>
      each(entry, (e) => at(e, "tag") === "unknown" && at(e, "truncated") === false && at(e, "content") === body)
    const known = (entry: unknown) =>
      each(
        entry,
        (e) => typeof at(e, "tag") === "string" && !["unknown", "invalid", "null"].includes(at(e, "tag") as string),
      )
    const bodies = Object.keys(commands)
    if (
      stored.subjectId !== "ghostty" ||
      bodies.length === 0 ||
      !bodies.every((body) => /^\d+(?:;[\x20-\x7e]*)?$/.test(body) && unknown(commands[body], body)) ||
      !known(at(stored.callback, "controls.osc2")) ||
      !known(at(stored.callback, "controls.osc8")) ||
      !unknown(at(stored.callback, "controls.madeUp7999"), at(stored.callback, "controls.madeUp7999.payload"))
    ) {
      fail(stored, "app-state", "Ghostty's own parser that doesn't prove the command unknown")
    }
    return { kind: "app-state", read: "own-trace", bodies, parser: true }
  }
  if (at(stored.callback, "traceSha256") === undefined || !isRecord(commands)) return undefined
  const both = (entry: unknown, verdict: string) => at(entry, "st") === verdict && at(entry, "bel") === verdict
  const bodies = Object.keys(commands)
  // OSC 555 has no text, and xterm drops every bare number before it looks it up: the number is asked with a text too.
  const noText =
    bodies.join() === "555" &&
    both(commands["555"], "found-no-data") &&
    both(at(stored.callback, "controls.bareMadeUp7999"), "found-no-data") &&
    both(at(stored.callback, "controls.bareKnown4"), "found-no-data") &&
    both(at(stored.callback, "controls.osc555WithText"), "unrecognized")
  if (
    stored.subjectId !== "xterm" ||
    bodies.length === 0 ||
    !bodies.every((body) => /^\d+(?:;[\x20-\x7e]*)?$/.test(body) && (noText || both(commands[body], "unrecognized"))) ||
    !both(at(stored.callback, "controls.osc2"), "known") ||
    !both(at(stored.callback, "controls.madeUp7999"), "unrecognized")
  ) {
    fail(stored, "app-state", "xterm's own trace that doesn't prove the command unknown")
  }
  return { kind: "app-state", read: "own-trace", bodies, ...(noText && { noText: true as const }) }
}

/** What each multiplexer calls the setting that passes a program's title on; neither does it as delivered (#34529). */
const TITLE_SETTINGS: Readonly<Record<string, string>> = { herdr: "window_title", tmux: "set-titles" }

function titleSetting(stored: StoredEvidence): string {
  return TITLE_SETTINGS[stored.subjectId ?? ""] ?? fail(stored, "app-state", "a title setting without a known name")
}

/** Both rounds of a held view: another picture than the bottom's, and the bottom shows again exactly afterwards. */
function heldView(stored: StoredEvidence): boolean {
  if (stored.featureId !== "scrollback.viewport-hold-output" || stored.status !== "supported") return false
  const phases = at(stored.callback, "phases")
  if (!Array.isArray(phases) || phases.map((phase) => at(phase, "phase")).join() !== "ordinary,synchronized")
    return false
  return phases.every((phase) => {
    const [held, bottom] = [at(phase, "held"), at(phase, "bottom")]
    return isDigest(held) && isDigest(bottom) && held !== bottom && at(phase, "restored") === bottom
  })
}

const isWarpWheelRoute = (route: unknown): boolean =>
  typeof route === "string" && route.includes("mouse wheel over owned window")

/** Warp's five mouse-wheel history rows (#34529 Piece 68, ccbacf956c0). */
function warpWheelReading(stored: StoredEvidence): EvidenceFacts | undefined {
  const read = (path: string) => at(stored.callback, path)
  if (!isWarpWheelRoute(read("route"))) return undefined
  const passed = stored.status === "supported"
  const refuse = (what: string) => fail(stored, "app-state", what)

  if (stored.featureId === "scrollback.viewport-hold-output") {
    // The whole bottom pictures may differ in Warp's scrollbar alone, which shrinks as lines arrive. The test compares
    // the text area and stores no result unless it came back.
    const phases = read("phases")
    if (!Array.isArray(phases) || phases.length === 0) refuse("a wheel-hold reading with no phases")
    if (passed) {
      const ok =
        phases.map((phase) => at(phase, "phase")).join() === "ordinary,synchronized" &&
        phases.every((phase) => {
          const [held, bottom, restored] = [at(phase, "held"), at(phase, "bottom"), at(phase, "restored")]
          const shifts = [at(phase, "shift"), at(phase, "controlShift")]
          return (
            [held, bottom, restored].every(isDigest) &&
            held !== bottom &&
            held !== restored &&
            shifts.every((shift) => Number.isSafeInteger(shift) && (shift as number) > 0)
          )
        })
      if (!ok) refuse("a wheel-hold Yes without both ordinary and synchronized phases held")
      return { kind: "app-state", read: "warp-wheel-hold", held: true }
    }
    const last = phases.at(-1)
    const phaseName = at(last, "phase")
    if (phaseName !== "ordinary" && phaseName !== "synchronized") refuse("a wheel-hold No without a valid phase")
    const bottom = at(last, "bottom")
    if (!isDigest(bottom) || !isDigest(at(last, "restored"))) refuse("a wheel-hold No without a restored bottom")
    const snapped = at(last, "outcome") === "snapped"
    if (snapped) {
      const held = at(last, "held")
      if (!Array.isArray(held) || held.length === 0 || !held.every(isDigest)) {
        refuse("a wheel-hold snap without target digests")
      }
      return {
        kind: "app-state",
        read: "warp-wheel-hold",
        held: false,
        snapped: true,
        inSync: phaseName === "synchronized",
      }
    }
    const [shift, controlShift] = [at(last, "shift"), at(last, "controlShift")]
    if (!Number.isSafeInteger(shift) || shift !== controlShift || !isDigest(at(last, "held"))) {
      refuse("a wheel-hold follow reading whose shifts or digest don't fit")
    }
    return {
      kind: "app-state",
      read: "warp-wheel-hold",
      held: false,
      snapped: false,
      inSync: phaseName === "synchronized",
    }
  }

  if (stored.featureId === "scrollback.accumulate" || stored.featureId === "scrollback.total-lines") {
    const lines = read("readBackLines")
    if (
      !passed ||
      !Number.isSafeInteger(lines) ||
      (lines as number) < 1 ||
      read("shift") !== lines ||
      read("endOfHistoryReached") !== false ||
      !isDigest(read("held")) ||
      !isDigest(read("reference"))
    ) {
      refuse("a mouse-wheel history reading whose lines or pictures don't fit")
    }
    return { kind: "app-state", read: "warp-wheel-history", lines: lines as number }
  }

  if (stored.featureId === "scrollback.alt-screen") {
    const shift = read("shift")
    if (
      !Number.isSafeInteger(shift) ||
      (shift as number) < 1 ||
      !isDigest(read("beforeHeld")) ||
      !isDigest(read("held")) ||
      !isDigest(read("reference"))
    ) {
      refuse("a mouse-wheel alternate-screen reading whose shift or pictures don't fit")
    }
    return { kind: "app-state", read: "warp-wheel-alt-screen", keptSeparate: passed, lines: shift as number }
  }

  if (stored.featureId === "erase.screen.scrollback") {
    if (!isDigest(read("beforeHeld")) || !isDigest(read("afterScreen"))) {
      refuse("a mouse-wheel erase reading without its before/after pictures")
    }
    if (passed) {
      const beforeShift = read("beforeShift")
      const afterHeld = read("afterHeld")
      const hasPaintedFields =
        read("paintedOver") !== undefined ||
        read("matchedOwnRows") !== undefined ||
        read("bandsAboveChecked") !== undefined ||
        read("matchedHistoryRows") !== undefined ||
        read("comparison") !== undefined
      if (
        !Number.isSafeInteger(beforeShift) ||
        (beforeShift as number) < 1 ||
        !isDigest(read("beforeReference")) ||
        !Array.isArray(afterHeld) ||
        afterHeld.length === 0 ||
        !afterHeld.every(isDigest)
      ) {
        refuse("a mouse-wheel erase Yes whose control shift or post-erase pictures don't fit")
      }
      if (hasPaintedFields) {
        const shiftRows = read("n")
        const matchedOwnRows = read("matchedOwnRows")
        const bandsAboveChecked = read("bandsAboveChecked")
        const matchedHistoryRows = read("matchedHistoryRows")
        const comparison = read("comparison")
        const paintedOver = read("paintedOver")
        if (
          !Number.isSafeInteger(shiftRows) ||
          (shiftRows as number) < 1 ||
          !Number.isSafeInteger(matchedOwnRows) ||
          (matchedOwnRows as number) < 5 ||
          !Number.isSafeInteger(bandsAboveChecked) ||
          (bandsAboveChecked as number) < 1 ||
          matchedHistoryRows !== 0 ||
          comparison !== "exact comparison of the text area without the scrollbar strip" ||
          paintedOver !== "rows above ours painted over"
        ) {
          refuse("a painted-over mouse-wheel erase Yes whose redacted fields don't fit")
        }
        return {
          kind: "app-state",
          read: "warp-wheel-erase-painted",
          lines: beforeShift as number,
          shiftRows: shiftRows as number,
        }
      }
      return { kind: "app-state", read: "warp-wheel-erase", erased: true, lines: beforeShift as number }
    }
    const shift = read("shift")
    if (
      !Number.isSafeInteger(shift) ||
      (shift as number) < 1 ||
      !isDigest(read("held")) ||
      !isDigest(read("reference"))
    ) {
      refuse("a mouse-wheel erase No whose remaining history shift or pictures don't fit")
    }
    return { kind: "app-state", read: "warp-wheel-erase", erased: false, lines: shift as number }
  }

  return undefined
}

/** Direct app whose own source refuses Kitty animation commands silently while pictures show nothing moves (#34529). */
function animationSourceRefusalReading(stored: StoredEvidence): EvidenceFacts | undefined {
  if (stored.featureId !== "extensions.kitty-graphics.animation" || stored.status !== "unsupported") return undefined
  const read = (path: string) => at(stored.callback, path)
  const sourceRefusal = read("sourceRefusal")
  if (typeof sourceRefusal !== "string" || sourceRefusal.trim().length === 0) return undefined
  const refuse = (what: string) => fail(stored, "app-state", what)
  const blank = read("digests.blank")
  const reference = read("digests.reference")
  const still = read("digests.still")
  const clientFrame = read("digests.clientFrame")
  const clientFrameWhole = read("digests.clientFrameWhole")
  const samples = read("playbackSamples")
  const stillOk =
    Array.isArray(still) &&
    still.length === 2 &&
    isDigest(still[0]) &&
    still[0] === still[1] &&
    isDigest(blank) &&
    still[0] !== blank &&
    isDigest(reference) &&
    still[0] === reference
  const samplesOk =
    Array.isArray(samples) &&
    samples.length >= 5 &&
    samples.every((s) => isDigest(at(s, "digest")) && at(s, "digest") === (still as unknown[])[0]) &&
    samples.every((s) => isDigest(at(s, "wholeDigest")) && at(s, "wholeDigest") === at(samples[0], "wholeDigest"))
  const handOk =
    Array.isArray(clientFrame) &&
    clientFrame.length === 2 &&
    clientFrame[0] === (still as unknown[])[0] &&
    clientFrame[1] === (still as unknown[])[0] &&
    Array.isArray(clientFrameWhole) &&
    clientFrameWhole.length === 2 &&
    isDigest(clientFrameWhole[0]) &&
    clientFrameWhole[0] === clientFrameWhole[1]
  if (!stillOk || !samplesOk || !handOk) {
    refuse("moving-image pictures whose still image, playback, or hand selection don't fit")
  }
  return { kind: "app-state", read: "animation-source-refusal" }
}

/** Multiplexer that accepts Kitty animation commands and shows only the first frame while its outer terminal plays it (#34529 Piece 91). */
function muxAnimationFirstFrameReading(stored: StoredEvidence): EvidenceFacts | undefined {
  if (
    stored.featureId !== "extensions.kitty-graphics.animation" ||
    stored.status !== "unsupported" ||
    stored.subjectKind !== "mux"
  ) {
    return undefined
  }
  const read = (path: string) => at(stored.callback, path)
  const outer = read("outerPlaysAnimation")
  if (outer === undefined) return undefined
  const refuse = (what: string) => fail(stored, "app-state", what)
  const outerOk =
    isRecord(outer) &&
    typeof outer.controlRunId === "string" &&
    outer.controlRunId.trim().length > 0 &&
    typeof outer.terminalId === "string" &&
    outer.terminalId.trim().length > 0 &&
    typeof outer.version === "string" &&
    outer.version.trim().length > 0
  const blank = read("digests.blank")
  const reference = read("digests.reference")
  const still = read("digests.still")
  const clientFrame = read("digests.clientFrame")
  const clientFrameWhole = read("digests.clientFrameWhole")
  const samples = read("playbackSamples")
  const replies = read("replies")
  const stillOk =
    Array.isArray(still) &&
    still.length === 2 &&
    isDigest(still[0]) &&
    still[0] === still[1] &&
    isDigest(blank) &&
    still[0] !== blank &&
    isDigest(reference) &&
    still[0] === reference
  const samplesOk =
    Array.isArray(samples) &&
    samples.length >= 5 &&
    samples.every((s) => isDigest(at(s, "digest")) && at(s, "digest") === (still as unknown[])[0]) &&
    samples.every((s) => isDigest(at(s, "wholeDigest")) && at(s, "wholeDigest") === at(samples[0], "wholeDigest"))
  const handOk =
    Array.isArray(clientFrame) &&
    clientFrame.length === 2 &&
    clientFrame[0] === (still as unknown[])[0] &&
    clientFrame[1] === (still as unknown[])[0] &&
    Array.isArray(clientFrameWhole) &&
    clientFrameWhole.length === 2 &&
    isDigest(clientFrameWhole[0]) &&
    clientFrameWhole[0] === clientFrameWhole[1]
  const refused =
    Array.isArray(replies) &&
    replies.some((reply) => isRecord(reply) && isRecord(reply.readback) && Boolean(refusalWords(reply.readback.match)))
  if (!outerOk || !stillOk || !samplesOk || !handOk || refused) {
    refuse("multiplexer moving-image pictures whose still image, playback, hand selection, or outer control don't fit")
  }
  return { kind: "app-state", read: "mux-animation-first-frame" }
}

/** Whole-window picture proof for VS Code / Cursor `extensions.notifications` (editor-osc9-notifications.ts, #34529 Piece 83.1). */
function editorOsc9NotificationReading(stored: StoredEvidence): EvidenceFacts | undefined {
  if (stored.featureId !== "extensions.notifications" || stored.status !== "unsupported") return undefined
  const cb = stored.callback
  if (!isRecord(cb)) return undefined
  const steps = at(cb, "steps")
  const hasOsc9Steps =
    Array.isArray(steps) &&
    steps.some((s) => typeof at(s, "kind") === "string" && /^osc9(?:9)?-/.test(String(at(s, "kind"))))
  if (at(cb, "baselineDigest") === undefined && !hasOsc9Steps) return undefined

  const refuse = (why: string): never => fail(stored, "app-state", `editor OSC 9 reading: ${why}`)
  if (at(cb, "unexpectedWindow") !== undefined) refuse("unexpected window appeared")
  if (!isDigest(at(cb, "baselineDigest")) || !isDigest(at(cb, "restDigest"))) {
    refuse("missing baseline or rest window digest")
  }
  const osc9WaitMs = at(cb, "osc9WaitMs")
  if (typeof osc9WaitMs !== "number" || !Number.isFinite(osc9WaitMs) || osc9WaitMs <= 0) {
    refuse("missing OSC 9 wait duration")
  }
  if (at(cb, "closingControlWentAway") !== true) {
    refuse("closing OSC 99 control did not go away on its own")
  }
  const expectedKinds = ["osc99-open", "osc9-bel", "osc9-st", "osc99-close"] as const
  if (!Array.isArray(steps) || steps.length !== 4) refuse("expected four notification steps")
  for (let i = 0; i < expectedKinds.length; i++) {
    const step = steps[i]
    const kind = expectedKinds[i]
    if (!isRecord(step) || at(step, "kind") !== kind) refuse(`step ${i + 1} must be ${kind}`)
    if (at(step, "cprAnswered") !== true) refuse(`step ${kind} did not answer cursor position`)
    const changed = at(step, "changed")
    if (kind === "osc99-open") {
      if (changed !== true || at(step, "closedOnItsOwn") !== true) {
        refuse("opening OSC 99 did not appear and close on its own")
      }
    } else if (kind === "osc99-close") {
      if (changed !== true) refuse("closing OSC 99 did not appear")
    } else {
      const elapsedMs = at(step, "elapsedMs")
      const waitTargetMs = at(step, "waitTargetMs")
      const longestGapMs = at(step, "longestGapMs")
      const polls = at(step, "polls")
      if (changed !== false) refuse(`${kind} changed the window`)
      if (
        typeof waitTargetMs !== "number" ||
        !Number.isFinite(waitTargetMs) ||
        waitTargetMs < (osc9WaitMs as number) ||
        typeof elapsedMs !== "number" ||
        !Number.isFinite(elapsedMs) ||
        elapsedMs < waitTargetMs ||
        typeof polls !== "number" ||
        polls < 1
      ) {
        refuse(`${kind} did not stay unchanged over its full waiting time`)
      }
      if (
        typeof longestGapMs !== "number" ||
        !Number.isFinite(longestGapMs) ||
        longestGapMs < 0 ||
        longestGapMs > 2500
      ) {
        refuse(`${kind} had a gap longer than 2500 ms between pictures`)
      }
    }
  }
  return { kind: "app-state", read: "editor-osc9" }
}

/** Windows console OSC 52 clipboard read: invented text written, asked twice (BEL + ST) with cursor-only replies (#34529 Piece 83.2). */
function conhostOsc52ReadReading(stored: StoredEvidence): EvidenceFacts | undefined {
  if (stored.featureId !== "extensions.osc52-read") return undefined
  const cb = stored.callback
  if (!isRecord(cb)) return undefined
  if (at(cb, "clipboardMatchedBefore") === undefined && at(cb, "bel") === undefined) return undefined

  const refuse = (why: string): never => fail(stored, "app-state", `conhost OSC 52 read: ${why}`)
  if (stored.status !== "unsupported") refuse("only a No is graded for this reading")
  if (at(cb, "clipboardMatchedBefore") !== true) refuse("clipboard did not match invented text before asking")
  if (at(cb, "clipboardMatchedAfter") !== true) refuse("clipboard did not keep invented text after asking")
  for (const key of ["bel", "st"] as const) {
    const part = at(cb, key)
    if (!isRecord(part)) refuse(`missing ${key} summary`)
    if (at(part, "raw") !== undefined) refuse(`${key} must not store raw reply bytes`)
    const reply = at(part, "reply")
    const bytes = at(part, "bytes")
    if (reply !== "cursor only") refuse(`${key} reply was ${JSON.stringify(reply)}, expected "cursor only"`)
    if (typeof bytes !== "number" || !Number.isInteger(bytes) || bytes <= 0) {
      refuse(`${key} missing positive reply byte count`)
    }
  }
  const beforeCount = at(cb, "beforeWindowCount")
  const afterCount = at(cb, "afterWindowCount")
  if (typeof beforeCount !== "number" || beforeCount < 1 || typeof afterCount !== "number" || afterCount < 1) {
    refuse("missing verified visible-window list counts")
  }
  const newWindows = at(cb, "newWindows")
  if (!Array.isArray(newWindows) || newWindows.length !== 0) {
    refuse("a new window appeared during the clipboard read")
  }
  return { kind: "app-state", read: "conhost-osc52-read" }
}

/** Hosted Windows OSC 8 picture + pointer + Ctrl+click + direct-catcher-last reading (windows-osc8-link.ts, #34529 Piece 83.3). */
function windowsOsc8LinkReading(stored: StoredEvidence): EvidenceFacts | undefined {
  if (stored.featureId !== "extensions.osc8" || (stored.status !== "unsupported" && stored.status !== "supported")) {
    return undefined
  }
  const cb = stored.callback
  if (!isRecord(cb)) return undefined
  if (at(cb, "ctrlClickWaitedMs") === undefined && at(cb, "reportedClickCell") === undefined) return undefined

  const refuse = (why: string): never => fail(stored, "app-state", `Windows OSC 8 link reading: ${why}`)
  const validCell = (cell: unknown): boolean => {
    const col = at(cell, "col")
    const row = at(cell, "row")
    return (
      typeof col === "number" &&
      Number.isInteger(col) &&
      col > 0 &&
      typeof row === "number" &&
      Number.isInteger(row) &&
      row > 0
    )
  }
  if (!validCell(at(cb, "reportedMoveCell")) || !validCell(at(cb, "reportedClickCell"))) {
    refuse("missing verified pointer move/click cell")
  }
  const waited = at(cb, "ctrlClickWaitedMs")
  if (typeof waited !== "number" || !Number.isFinite(waited) || waited < 0) {
    refuse("missing Ctrl+click wait time")
  }
  const newWinList = at(cb, "newWindows")
  if (Array.isArray(newWinList) && newWinList.length > 0) {
    refuse("a new window appeared after Ctrl+click")
  }
  const newWinCount = at(cb, "newWindowsAfterClick")
  if (newWinCount !== undefined && newWinCount !== 0) {
    refuse("a new window appeared after Ctrl+click")
  }
  const extraHits = at(cb, "hits")
  if (Array.isArray(extraHits) && extraHits.length > 0) {
    refuse("unexpected address arrived at our catcher")
  }
  if (stored.status === "supported") {
    if (at(cb, "opened") !== true) refuse("supported result without opened=true")
    const observed = parseEmbeddedJson(stored.assertions[0]?.observed)
    if (isRecord(observed)) {
      const openedPath = at(observed, "openedPath")
      if (typeof openedPath !== "string" || !openedPath.startsWith("/osc8-")) {
        refuse("supported result without our hidden OSC 8 path")
      }
    }
    return { kind: "app-state", read: "win-osc8-link", opened: true }
  }
  if (at(cb, "underlineDifferedFromPlain") !== true) refuse("underline control did not differ from plain text")
  if (at(cb, "printedMatchedPlain") !== true) refuse("printed OSC 8 link did not match plain text")
  if (at(cb, "hoverMatchedPrinted") !== true) refuse("hovered OSC 8 link changed from printed")
  if (newWinCount !== 0) refuse("missing zero newWindowsAfterClick check")
  const directMs = at(cb, "directSelfTestMs")
  if (typeof directMs !== "number" || !Number.isFinite(directMs) || directMs < 0) {
    refuse("missing direct link open self-test time")
  }
  if ((waited as number) < Math.max(2000, (directMs as number) * 3)) {
    refuse("Ctrl+click wait was shorter than 3x the direct link open time")
  }
  return { kind: "app-state", read: "win-osc8-link", opened: false }
}

/** Whole-window progress-bar pictures across 37%, 73%, 37% replay, clears, and two controls (#34529). */
function osc9ProgressPixelsReading(stored: StoredEvidence): EvidenceFacts | undefined {
  if (stored.featureId !== "extensions.osc9-progress" || stored.status !== "supported") return undefined
  const frames = at(stored.callback, "frames")
  if (!Array.isArray(frames) || frames.length < 13) return undefined
  const byLabel = new Map<string, string>()
  for (const frame of frames) {
    const label = at(frame, "label")
    const digest = at(frame, "pixelsDigest")
    if (typeof label === "string" && isDigest(digest)) byLabel.set(label, digest)
  }
  const get = (suffix: string) => byLabel.get(`extensions.osc9-progress: ${suffix}`)
  // Where the first two pictures differ, the test goes on until the window is at rest and numbers those pictures.
  const settled = [...byLabel].filter(([label]) => label.includes(": stable settle ")).at(-1)?.[1]
  const base2 = get("stable second")
  const base1 = settled ?? get("stable first")
  const madeUp = get("made-up OSC control")
  const notice = get("numbered text-notification control")
  const p37a = get("normal 37 first")
  const p37b = get("normal 37 second")
  const c37 = get("normal 37 cleared")
  const p73a = get("normal 73 first")
  const p73b = get("normal 73 second")
  const c73 = get("normal 73 cleared")
  const r37a = get("normal 37 replay first")
  const r37b = get("normal 37 replay second")
  const cr37 = get("normal 37 replay cleared")
  if (!base1 || !p37a || !p73a || !r37a) return undefined
  const ok =
    (settled !== undefined || base1 === base2) &&
    madeUp === base1 &&
    notice === base1 &&
    p37a === p37b &&
    p37a !== base1 &&
    c37 === base1 &&
    p73a === p73b &&
    p73a !== base1 &&
    p73a !== p37a &&
    c73 === base1 &&
    r37a === r37b &&
    r37a === p37a &&
    cr37 === base1
  if (!ok) {
    fail(stored, "app-state", "progress-bar pictures whose 37%, 73%, clear, or control digests don't match")
  }
  return { kind: "app-state", read: "osc9-progress-window" }
}

/** XTGETXRES where the run asked several named settings plus a made-up control, all answered "not set" (#34529). */
function xtgetxresAllNotSetReading(stored: StoredEvidence): EvidenceFacts | undefined {
  if (stored.featureId !== "device.xtgetxres" || stored.status !== "unsupported") return undefined
  const queries = at(stored.callback, "queries")
  if (!Array.isArray(queries) || queries.length < 2) return undefined
  const names: string[] = []
  let madeUp: string | undefined
  for (const entry of queries) {
    const name = at(entry, "name")
    const status = at(entry, "status")
    const frame = at(entry, "frame")
    if (typeof name !== "string" || !/^[A-Za-z0-9_.*]{1,40}$/.test(name) || status !== "not-set") {
      fail(stored, "app-state", "an XTGETXRES record that isn't all not-set replies")
    }
    const hex = typeof frame === "string" ? /^\x1bP0\+R([0-9A-Fa-f]+)\x1b\\$/.exec(frame)?.[1] : undefined
    if (!hex || hexText(hex) !== name) {
      fail(stored, "app-state", "an XTGETXRES not-set reply whose hex doesn't match the asked name")
    }
    if (name === "terminfoNoSuchXres") madeUp = name
    else names.push(name)
  }
  if (names.length === 0) fail(stored, "app-state", "an XTGETXRES record without real setting names")
  return { kind: "app-state", read: "xtgetxres-not-set", names, ...(madeUp ? { madeUp } : {}) }
}

/** Record payload from callback or the assertion's observed JSON when a probe stores its record there. */
function storedPayload(stored: StoredEvidence): Record<string, unknown> | undefined {
  if (isRecord(stored.callback)) return stored.callback
  const parsed = parseEmbeddedJson(stored.assertions[0]?.observed)
  return isRecord(parsed) ? parsed : undefined
}

/** Bare-card readers driven strictly by each probe's own stored record (#34529 Piece 73). */
function bareRecordReading(stored: StoredEvidence): EvidenceFacts | undefined {
  const cb = storedPayload(stored)
  if (!cb) return undefined
  const refuse = (what: string) => fail(stored, "app-state", what)

  // 1. cursor.hide: 3 digests of the cursor cell (shown, hidden, restored).
  if (stored.featureId === "cursor.hide" && stored.status === "supported") {
    const row = at(cb, "cursor.row")
    const col = at(cb, "cursor.col")
    const digests = at(cb, "digests")
    if (Number.isSafeInteger(row) && Number.isSafeInteger(col) && Array.isArray(digests) && digests.length === 3) {
      const [shown, hidden, restored] = digests.map((d) => at(d, "cells"))
      if (!isDigest(shown) || !isDigest(hidden) || !isDigest(restored) || shown === hidden || shown !== restored) {
        refuse("cursor-hide digests that don't show a hide and restore")
      }
      return { kind: "app-state", read: "cursor-hide", row: row as number, col: col as number }
    }
  }

  // 2. Silent OSC reports (osc88-silent, osc7501-silent, osc7577-silent): cursor readings + screen checks.
  if (
    stored.status === "supported" &&
    /^extensions\.osc(?:88|7501|7577)-silent$/.test(stored.featureId) &&
    Array.isArray(cb.screen) &&
    Array.isArray(cb.readings)
  ) {
    // Two printed letters move the cursor to column 3; a silent report leaves it at column 1.
    const cursorOk =
      cb.control === "cursor row 1 col 3" &&
      cb.readings.length === cb.screen.length &&
      cb.readings.every((r) => at(r, "shown") === "cursor row 1 col 1")
    const screenOk =
      cb.screen.length > 0 &&
      cb.screen.every((entry) => {
        const obj = typeof entry === "string" ? parseEmbeddedJson(entry) : entry
        if (!isRecord(obj)) return false
        const { seed, after, expected, ignored } = obj
        return (
          isDigest(seed) &&
          isDigest(after) &&
          isDigest(expected) &&
          isDigest(ignored) &&
          after === seed &&
          expected === seed &&
          ignored !== seed
        )
      })
    if (!cursorOk || !screenOk) refuse("silent-OSC checks whose cursor or screen digests don't match")
    return { kind: "app-state", read: "silent-osc-screen", reports: cb.screen.length }
  }

  // 3. extensions.reflow (supported): verified shrink & grow outcomes.
  if (stored.featureId === "extensions.reflow" && stored.status === "supported") {
    const fromCols = at(cb, "initial.cols")
    const toCols = cb.targetNarrowCols
    const shrink = at(cb, "mainShrink.outcome")
    const grow = at(cb, "mainGrow.outcome")
    if (
      Number.isSafeInteger(fromCols) &&
      Number.isSafeInteger(toCols) &&
      typeof shrink === "string" &&
      typeof grow === "string"
    ) {
      // A later form follows one line through two rounds; there that line decides, not the separate grow.
      const rounds = Array.isArray(cb.sameLineRounds) ? cb.sameLineRounds : []
      const followed =
        rounds.length === 2 &&
        rounds.every((r) => at(r, "narrow.outcome") === "reflowed" && at(r, "wide.outcome") === "reflowed")
      const shrinkOk = shrink === "reflowed" || shrink === "reflowed-history"
      const growOk = grow === "reflowed" || grow === "reflowed one row lower"
      if (shrinkOk && followed && !growOk) {
        return {
          kind: "app-state",
          read: "reflow-ok",
          fromCols: fromCols as number,
          toCols: toCols as number,
          sameLine: true,
        }
      }
      if (!shrinkOk || !growOk) refuse("reflow outcomes that don't show rewrapping on both shrink and grow")
      return { kind: "app-state", read: "reflow-ok", fromCols: fromCols as number, toCols: toCols as number }
    }
  }

  // 4. Held-viewport scrollback rows (non-Warp-wheel routes).
  if (typeof cb.route === "string" && cb.route.trim().length > 0 && !isWarpWheelRoute(cb.route)) {
    const passed = stored.status === "supported"
    if (stored.featureId === "scrollback.accumulate" && passed && Number.isSafeInteger(cb.shift)) {
      if ((cb.shift as number) < 2) refuse("held accumulate shift below 2 lines")
      return { kind: "app-state", read: "held-accumulate", lines: cb.shift as number }
    }
    if (stored.featureId === "scrollback.total-lines" && passed && Number.isSafeInteger(cb.growth)) {
      if ((cb.growth as number) < 1) refuse("held total-lines growth below 1 line")
      return { kind: "app-state", read: "held-total-lines", growth: cb.growth as number }
    }
    if (
      stored.featureId === "scrollback.alt-screen" &&
      Number.isSafeInteger(cb.shift) &&
      isDigest(cb.held) &&
      isDigest(cb.reference)
    ) {
      if ((cb.shift as number) < 1) refuse("held alt-screen shift below 1 line")
      return { kind: "app-state", read: "held-alt-screen", lines: cb.shift as number, keptSeparate: passed }
    }
    if (stored.featureId === "erase.screen.scrollback") {
      if (passed && cb.shift === undefined) return { kind: "app-state", read: "held-erase", erased: true }
      if (!passed && Number.isSafeInteger(cb.shift) && (cb.shift as number) > 1) {
        return { kind: "app-state", read: "held-erase", erased: false }
      }
    }
    if (stored.featureId === "extensions.osc720-scroll-up") {
      if (passed && Number.isSafeInteger(cb.shift)) {
        if ((cb.shift as number) < 1) refuse("held OSC 720 shift below 1 line")
        return { kind: "app-state", read: "held-osc720", scrolled: true, lines: cb.shift as number }
      }
      const bottom = cb.bottom
      const held = cb.held
      const pageUp = cb.pageUp
      if (
        !passed &&
        isDigest(bottom) &&
        Array.isArray(held) &&
        held.length >= 2 &&
        held.every((d) => d === bottom) &&
        isDigest(pageUp) &&
        pageUp !== bottom
      ) {
        return { kind: "app-state", read: "held-osc720", scrolled: false }
      }
    }
    if (stored.featureId === "scrollback.viewport-hold-output" && isRecord(cb.phases)) {
      const classify = (phase: unknown, name: "ordinary" | "synchronized") => {
        if (!isRecord(phase) || phase.phase !== name) return null
        const bBefore = phase.bottomBeforeFirstLine
        const cScroll = phase.controlScrolledFirstLine
        const cRestore = phase.controlRestoredFirstLine
        const before = phase.beforeOutputFirstLine
        const quietMs = phase.quietWaitMs
        const quiet = phase.quietFirstLine
        const pos = phase.positionAnswered
        const after = phase.afterOutputFirstLine
        const confirm = phase.afterOutputFirstLineConfirm
        const bAfter = phase.bottomAfterFirstLine
        if (
          !Number.isSafeInteger(bBefore) ||
          (bBefore as number) < 10 ||
          !Number.isSafeInteger(cScroll) ||
          (cScroll as number) >= (bBefore as number) ||
          cRestore !== bBefore ||
          !Number.isSafeInteger(before) ||
          (before as number) >= (bBefore as number) ||
          typeof quietMs !== "number" ||
          quietMs < 200 ||
          quiet !== before ||
          pos !== true ||
          bAfter !== (bBefore as number) + 1 ||
          !Number.isSafeInteger(after) ||
          after !== confirm
        ) {
          return null
        }
        if (after === before) return "held" as const
        if (after === bAfter) return "snapped" as const
        if (after === (before as number) + 1) return "followed" as const
        return null
      }
      const ordinary = classify(cb.phases.ordinary, "ordinary")
      const synchronized = classify(cb.phases.synchronized, "synchronized")
      if (ordinary === null || synchronized === null) {
        refuse("multiplexer viewport-hold phases that don't satisfy the test's controls")
      }
      const routeRaw = typeof cb.route === "string" ? cb.route.trim() : ""
      const routeMatch =
        /delivered (?:copy-mode keys|scroll commands) \(([^;()]+);\s*(?:exit|return) with [^;()]+\)$/.exec(routeRaw)
      const scrollAction = routeMatch?.[1]?.trim().replace(/\bPage_?Up\b/g, "Page Up")
      if (!scrollAction || /\b(?:kitty|wezterm|ghostty|alacritty|xterm)\b/i.test(scrollAction)) {
        refuse("multiplexer viewport-hold reading without a recognized scroll key or command in route")
      }
      const held = ordinary === "held" && synchronized === "held"
      if (passed !== held) refuse("multiplexer viewport-hold phases that don't match the verdict")
      const failed = ordinary !== "held" ? ordinary : synchronized
      return {
        kind: "app-state",
        read: "mux-viewport-hold",
        held,
        snapped: !held && failed === "snapped",
        inSync: !held && ordinary === "held",
        scrollAction,
      }
    }
  }

  // 4b. The older CSI 3 J form: five pictures around a wheel turn before and after it. Where a multiplexer's own
  // count of its history decided, its copy mode may draw something of its own into the last picture (tmux).
  if (
    stored.featureId === "erase.screen.scrollback" &&
    stored.status === "supported" &&
    isDigest(cb.erased) &&
    cb.muxHistory === undefined
  ) {
    const { bottom, history, restored, erased, after } = cb
    // The bottom may look different after CSI 3 J where the app draws a scrollbar (Ghostty), so it is its own control.
    if (
      ![bottom, history, erased, after].every(isDigest) ||
      history === bottom ||
      restored !== bottom ||
      after !== erased ||
      after === history
    ) {
      refuse("wheel pictures that don't show the older lines before and none after CSI 3 J")
    }
    return { kind: "app-state", read: "wheel-erase" }
  }
  // 4c. Where the program itself says how many lines its history holds.
  if (
    stored.featureId === "scrollback.alt-screen" &&
    stored.subjectKind !== "lib" &&
    cb.row === "scrollback.alt-screen"
  ) {
    const { k0, k1, k2, m } = cb
    if (Number.isSafeInteger(k0) && Number.isSafeInteger(k1) && Number.isSafeInteger(m) && (k0 as number) > 0) {
      const kept = k1 === k0 && k2 === (k1 as number) + 1
      const mixed = k1 === (k0 as number) + (m as number)
      if (stored.status === "supported" ? !kept : !mixed) refuse("history counts that don't match the verdict")
      return { kind: "app-state", read: "counted-alt-screen", before: k0 as number, after: k1 as number }
    }
  }

  // 5. modes.synchronized-output basic cell-paint probe (reads array).
  if (stored.featureId === "modes.synchronized-output" && cb.form === "basic" && Array.isArray(cb.reads)) {
    const reads = cb.reads as unknown[]
    const ofPhase = (phase: string) => reads.filter((r) => at(r, "phase") === phase)
    const baselines = ofPhase("baseline")
    const controls = ofPhase("control")
    const cleared = ofPhase("control cleared")
    const heldReads = ofPhase("held")
    const released = ofPhase("released")
    const passed = stored.status === "supported"
    const setupOk =
      baselines.length > 0 &&
      baselines.every((r) => at(r, "located") === null) &&
      controls.some((r) => isRecord(at(r, "located"))) &&
      cleared.some((r) => at(r, "located") === null) &&
      heldReads.length > 0
    const verdictOk = passed
      ? heldReads.every((r) => at(r, "located") === null) && released.some((r) => isRecord(at(r, "located")))
      : heldReads.some((r) => isRecord(at(r, "located")))
    // An app that let go by itself in one round and held in the next is told by neither sentence.
    if (
      setupOk &&
      passed &&
      heldReads.some((r) => at(r, "located") === null) &&
      heldReads.some((r) => isRecord(at(r, "located")))
    )
      return undefined
    if (!setupOk || !verdictOk) refuse("basic synchronized-output reads that don't match the verdict")
    return { kind: "app-state", read: "basic-sync-output", held: passed }
  }

  // 6. editing.decsace: 3 cell digests (seed, rectangle extent 2, normal extent 0).
  if (
    stored.featureId === "editing.decsace" &&
    stored.status === "supported" &&
    cb.kind === "cells" &&
    Array.isArray(cb.digests)
  ) {
    const [seed, rect, span] = cb.digests
    if (
      cb.digests.length !== 3 ||
      !isDigest(seed) ||
      !isDigest(rect) ||
      !isDigest(span) ||
      seed === rect ||
      seed === span ||
      rect === span
    ) {
      refuse("DECSACE digests that don't distinguish rectangle and normal modes")
    }
    return { kind: "app-state", read: "decsace-extents" }
  }

  // 7. extensions.osc112-reset-cursor: shown, hidden, restored, made-up, set, and reset digest.
  if (
    stored.featureId === "extensions.osc112-reset-cursor" &&
    stored.assertionType !== "query_reply" &&
    Array.isArray(cb.frames) &&
    isRecord(cb.reset)
  ) {
    const findRegion = (suffix: string) =>
      at(
        (cb.frames as unknown[]).find(
          (f) => typeof at(f, "label") === "string" && (at(f, "label") as string).endsWith(suffix),
        ),
        "regionDigest",
      )
    const before = findRegion("shown second")
    const hidden = findRegion("hidden")
    const restored = findRegion("shown restored")
    const madeUp = findRegion("made-up OSC")
    const set = findRegion("colour set (second colour)") ?? findRegion("colour set")
    const resetDigest = at(cb.reset, "digest")
    const passed = stored.status === "supported"
    const ok =
      isDigest(before) &&
      isDigest(hidden) &&
      isDigest(restored) &&
      isDigest(madeUp) &&
      isDigest(set) &&
      isDigest(resetDigest) &&
      hidden !== before &&
      restored === before &&
      madeUp === before &&
      set !== before &&
      (passed ? resetDigest === before : resetDigest === set)
    if (!ok) refuse("OSC 112 cursor-reset digests that don't match the verdict")
    return { kind: "app-state", read: "osc112-cursor-reset", restored: passed }
  }

  // 8. extensions.osc22-pointer (supported): Linux Xvfb pointer pixel captures.
  if (stored.featureId === "extensions.osc22-pointer" && stored.status === "supported" && Array.isArray(cb.frames)) {
    const findWhole = (suffix: string) =>
      at(
        (cb.frames as unknown[]).find(
          (f) => typeof at(f, "label") === "string" && (at(f, "label") as string).endsWith(suffix),
        ),
        "pixelsDigest",
      )
    const baseline = findWhole("baseline second")
    const outside = findWhole("pointer outside the owned window")
    const away = outside ?? findWhole("keypress hides pointer")
    const shown = findWhole("motion restores pointer")
    const madeUp = findWhole("made-up name at baseline")
    const cross1 = findWhole("crosshair first")
    const cross2 = findWhole("crosshair second")
    if (baseline !== undefined && cross1 !== undefined) {
      const ok =
        isDigest(baseline) &&
        isDigest(away) &&
        isDigest(shown) &&
        isDigest(madeUp) &&
        isDigest(cross1) &&
        isDigest(cross2) &&
        away !== baseline &&
        shown === baseline &&
        madeUp === baseline &&
        cross1 === cross2 &&
        cross1 !== baseline
      if (!ok) refuse("OSC 22 pointer pixel captures that don't show a crosshair change")
      return { kind: "app-state", read: "osc22-pointer-pixels", away: outside === undefined ? "key" : "outside" }
    }
  }

  // 9a. modes.decsclm: 400-line scroll pace Yes (scrollPace: on >= 2 * off && on - off >= 20 in all 3 pairs).
  if (stored.featureId === "modes.decsclm" && stored.status === "supported" && isRecord(cb.pace)) {
    const rawPairs = cb.pace.pairs
    const claimed = [cb.snapshot, cb.afterSet].some((ps) => ps === 1 || ps === 2 || ps === 3)
    const pairs: { on: number; off: number }[] = []
    const pairsOk =
      cb.pace.verdict === "slower" &&
      Array.isArray(rawPairs) &&
      rawPairs.length === 3 &&
      rawPairs.every((p) => {
        const [on, off] = [at(p, "on"), at(p, "off")]
        if (
          typeof on !== "number" ||
          typeof off !== "number" ||
          !Number.isFinite(on) ||
          !Number.isFinite(off) ||
          off < 0 ||
          on < off * 2 ||
          on - off < 20
        ) {
          return false
        }
        pairs.push({ on: Math.round(on), off: Math.round(off) })
        return true
      })
    if (!claimed || !pairsOk) refuse("DECSCLM 400-line pace reading whose pairs or mode answer don't fit")
    return { kind: "app-state", read: "decsclm-pace", pairs }
  }

  // 9b. modes.decsclm: marker-position samples against a paced scroll (win-decsclm & Linux scrollCadence shape).
  if (
    stored.featureId === "modes.decsclm" &&
    (stored.status === "unsupported" || stored.status === "supported") &&
    Array.isArray(cb.samples)
  ) {
    const samples = cb.samples as unknown[]
    const yOf = (label: string) =>
      at(
        samples.find((s) => at(s, "label") === label),
        "y",
      )
    const bottomY = yOf("marker at bottom")
    const paced3Y = yOf("paced control at 3 lines")
    const paced9Y = yOf("paced control at 9 lines")
    const offScrolls = samples.filter(
      (s) => typeof at(s, "label") === "string" && /mode off: scroll$/.test(at(s, "label") as string),
    )
    const onScrolls = samples.filter(
      (s) => typeof at(s, "label") === "string" && /mode on: scroll$/.test(at(s, "label") as string),
    )
    if (
      typeof bottomY === "number" &&
      typeof paced3Y === "number" &&
      typeof paced9Y === "number" &&
      offScrolls.length > 0 &&
      onScrolls.length > 0
    ) {
      const [lo, hi] = [Math.min(bottomY, paced9Y), Math.max(bottomY, paced9Y)]
      const pacedMid = paced3Y > lo && paced3Y < hi
      if (stored.status === "supported") {
        const offJumped = offScrolls.every((s) => at(s, "y") === paced9Y)
        const trials = new Map<string, number[]>()
        for (const s of onScrolls) {
          const label = at(s, "label") as string
          const y = at(s, "y")
          if (typeof y !== "number") refuse("DECSCLM marker-position sample without a y coordinate")
          const key = label.split(",")[0] ?? label
          trials.set(key, [...(trials.get(key) ?? []), y as number])
        }
        const everyTrialSmooth =
          trials.size >= 3 &&
          [...trials.values()].every((ys) => ys.some((y) => y > lo && y < hi) && ys.at(-1) === paced9Y)
        if (!pacedMid || !offJumped || !everyTrialSmooth) {
          refuse("DECSCLM marker-position samples that don't show intermediate motion with mode 4 on")
        }
        return { kind: "app-state", read: "decsclm-samples", smooth: true }
      }
      const allJumped =
        offScrolls.every((s) => at(s, "y") === paced9Y) && onScrolls.every((s) => at(s, "y") === paced9Y)
      if (!pacedMid || !allJumped) refuse("DECSCLM marker-position samples that don't show an immediate jump")
      const answeredZero = cb.snapshot === 0 && (cb.afterSet === 0 || cb.afterSet === undefined)
      return { kind: "app-state", read: "decsclm-samples", ...(answeredZero && { answeredZero: true }) }
    }
  }

  // 10. A color reset read by pictures: before the set, with it, after a made-up command, and after the reset.
  if (/^extensions\.osc(?:104-reset-palette|110-reset-fg|111-reset-bg)$/.test(stored.featureId) && isRecord(cb.setup)) {
    const picture = (part: string, name: string) => {
      const read = isRecord(cb[part]) ? parseEmbeddedJson((cb[part] as Record<string, unknown>).response) : undefined
      return at(read, name)
    }
    const [before, set, after, madeUp] = [
      picture("control", "seed"),
      picture("setup", "after"),
      picture("again", "seed"),
      picture("madeUp", "after"),
    ]
    if (isDigest(before) && isDigest(set) && isDigest(after)) {
      const back = stored.status === "supported"
      if (set === before || after !== (back ? before : set) || (madeUp !== undefined && madeUp !== set)) {
        refuse("color-reset pictures that don't match the verdict")
      }
      return { kind: "app-state", read: "color-reset-pictures", back, madeUp: madeUp !== undefined }
    }
  }

  return undefined
}

/** The Mac's own readers for titles, links and folders. Each says only what its controls in the same run allow (#34529). */
function macReading(stored: StoredEvidence): EvidenceFacts | undefined {
  const read = (path: string) => at(stored.callback, path)
  const reader = read("reader")
  const passed = stored.status === "supported"
  const editor = read("editorOnly") === true
  const refuse = (what: string) => fail(stored, "app-state", what)
  if (!passed && stored.featureId === "extensions.osc9-progress" && read("socketControl") !== undefined) {
    const looks = (path: string) => {
      const all = read(path)
      if (!Array.isArray(all) || all.length === 0) refuse(`no look at ${path}`)
      return (all as unknown[]).map((look) => {
        const digest = at(look, "windowDigest")
        if (!isDigest(digest) || at(look, "socketProgress.readable") !== true) refuse(`an unreadable look at ${path}`)
        return { digest, present: at(look, "socketProgress.present") }
      })
    }
    const start = looks("baselineLooks").at(-1)!.digest
    const silent = ["madeUpLooks", "normal50Looks", "error50Looks", "indeterminateLooks", "clearedLooks"]
    const shown = looks("socketControl.afterSetLooks").at(-1)!
    const cleared = looks("socketControl.afterClearLooks").at(-1)!
    if (
      !silent.flatMap(looks).every(({ digest, present }) => digest === start && present === false) ||
      shown.digest === start ||
      shown.present !== true ||
      cleared.digest !== start ||
      cleared.present !== false
    ) {
      refuse("progress looks whose control or result don't fit")
    }
    return { kind: "app-state", read: "mac-progress" }
  }
  if (reader === "darwin-nscursor-currentSystem") {
    const shape = (step: string) => {
      const digest = read(`${step}.imageDigest`)
      return read(`${step}.readable`) === true && isDigest(digest) ? digest : refuse(`no pointer shape at ${step}`)
    }
    const normal = shape("baseline1")
    const [cross, pointer] = [shape("crosshair1"), shape("pointer1")]
    const quiet = ["baseline2", "unknownName", "restored1", "restored2"].every((step) => shape(step) === normal)
    const controls = [shape("preControl"), shape("postControl")]
    if (
      !quiet ||
      shape("crosshair2") !== cross ||
      controls.includes(normal) ||
      (passed ? cross === normal || controls.includes(cross) : cross !== normal || pointer !== normal)
    ) {
      refuse("pointer shapes whose controls or result don't fit")
    }
    const resetName = read("restoredBy")
    if (resetName !== undefined && resetName !== "text" && resetName !== "default") refuse("a reset by an unknown name")
    return {
      kind: "app-state",
      read: "mac-pointer",
      changed: passed,
      both: pointer !== normal,
      ...(resetName !== undefined && { resetName: resetName as "text" | "default" }),
    }
  }
  if (reader === "mac-osc0") {
    const [second, after, wanted] = [read("controls.second"), read("target.after"), read("target.expected")]
    const controls =
      read("controls.first") === read("controls.expectedFirst") &&
      second === read("controls.expectedSecond") &&
      read("unknown.after") === second
    if (!controls || typeof wanted !== "string" || after !== (passed ? wanted : second)) {
      refuse("a title reading whose controls or result don't fit")
    }
    return { kind: "app-state", read: "mac-title", editor, set: passed }
  }
  if (reader === "mac-osc1") {
    const [title, text, after] = [read("titleA"), read("payloadB"), read("windowTitle.afterB")]
    if (typeof title !== "string" || typeof text !== "string" || read("unknown.after") !== title) {
      refuse("a short-name reading without its controls")
    }
    const [tab, window] = [read("tabTitle.matchedB") === true, read("minimizedTitle.matchedB") === true]
    const bar = read("shownTitle.afterB")
    const shown: MacIconPlace =
      after === text
        ? "title"
        : typeof bar === "string" && bar.includes(text as string)
          ? "beside"
          : tab && window && !editor
            ? "tab and window"
            : tab && !editor
              ? "tab"
              : window
                ? "window"
                : "none"
    if ((shown !== "title" && after !== title) || (shown !== "title" && shown !== "none") !== passed) {
      refuse("a short-name reading that doesn't fit its result")
    }
    const seen = (path: string) => read(path) !== undefined && read(`${path}.unreadableReason`) === undefined
    const places = editor
      ? ["the terminal's title", "the editor's window title"]
      : ["the window title", ...(read("tabTitle.hasPlace") === true && seen("tabTitle") ? ["the tab"] : [])]
    if (!seen("minimizedTitle")) refuse("a short-name reading without the minimized window")
    return {
      kind: "app-state",
      read: "mac-icon-title",
      editor,
      places: [...places, "the name of the minimized window"],
      shown,
    }
  }
  if (reader === "link-click") {
    const opened = read("target.opened")
    const quiet = [read("bare"), read("unknown"), read("beside")].every((value) => value === "")
    const label = read("detail.gesture.label")
    const steps = read("detail.steps")
    if (
      !quiet ||
      !Array.isArray(steps) ||
      (label !== "Cmd+click" && label !== "Cmd+double-click") ||
      (passed
        ? opened !== read("target.expected")
        : opened !== "" || !read("visible.opened") || read("visible.opened") !== read("visible.expected"))
    ) {
      refuse("clicks on a link without the controls that open nothing else")
    }
    return {
      kind: "app-state",
      read: "mac-links",
      clicks: (steps as unknown[]).length,
      double: label === "Cmd+double-click",
      opened: passed,
    }
  }
  if (reader === "mac-osc7") {
    const both = (path: string, value: unknown) => {
      const pair = read(path)
      return Array.isArray(pair) && pair.length === 2 && pair.every((item) => item === value)
    }
    const start = (read("before") as unknown[] | undefined)?.[0]
    const [a, b] = passed ? [read("expectedA"), read("expectedB")] : [start, start]
    if (
      read("programFolderUnchanged") !== "yes" ||
      read("expectedA") === read("expectedB") ||
      !both("unknown", start) ||
      !both("targetA", a) ||
      !both("targetB", b) ||
      (!passed && read("routeControl.verified") !== true)
    ) {
      refuse("a folder reading whose controls or result don't fit")
    }
    return { kind: "app-state", read: "mac-folder", followed: passed }
  }
  if (reader === "warp-new-tab-osc7") {
    const [a, b] = passed ? ["A", "B"] : ["start folder", "start folder"]
    if (
      read("programFolderUnchanged") !== "yes" ||
      read("allStepsOurTabActive") !== true ||
      read("allTabsClosedBySighup") !== true ||
      read("control") !== "start folder" ||
      read("unknown") !== "start folder" ||
      read("targetA") !== a ||
      read("targetB") !== b ||
      (!passed && read("sameAsOurTab") !== "yes")
    ) {
      refuse("a new-tab folder reading whose controls or result don't fit")
    }
    return { kind: "app-state", read: "mac-folder-tab", followed: passed }
  }
  if (reader === "scstream-osc555" && stored.featureId === "extensions.osc555-flash") {
    const rounds = read("rounds")
    const maxGap = read("maxGapMs")
    const ok =
      read("permission") === true &&
      read("promptDetected") !== true &&
      read("streamStopped") === false &&
      Array.isArray(rounds) &&
      rounds.length === 3 &&
      rounds.every(
        (round) =>
          at(round, "osc7999PositionAnswered") === true &&
          at(round, "osc7999Changed") === false &&
          at(round, "osc555PositionAnswered") === true &&
          at(round, "unknownFrames") === 0 &&
          (passed
            ? at(round, "osc555Changed") === true && at(round, "osc555Returned") === true
            : at(round, "ownFlashBeforeSeen") === true &&
              at(round, "ownFlashBeforeReturned") === true &&
              at(round, "ownFlashAfterSeen") === true &&
              at(round, "ownFlashAfterReturned") === true &&
              at(round, "osc555Changed") === false),
      ) &&
      (passed ? typeof read("effectRef") === "string" : typeof maxGap === "number" && maxGap <= 40)
    if (!ok) refuse("a flash reading whose controls or result don't fit")
    return { kind: "app-state", read: "mac-flash", flashed: passed }
  }
  if (reader === "scstream-smooth-scroll" && stored.featureId === "modes.decsclm") {
    const trials = read("trials")
    const snapshot = read("snapshot")
    const afterSet = read("afterSet")
    const maxGap = read("maxJumpGapMs")
    const namedMode = [snapshot, afterSet].some((ps) => ps === 1 || ps === 2 || ps === 3)
    const list = Array.isArray(trials) ? trials : []
    const on = list.filter((trial) => at(trial, "modeOn") === true)
    const off = list.filter((trial) => at(trial, "modeOn") === false)
    const ok =
      read("permission") === true &&
      read("promptDetected") !== true &&
      read("streamStopped") === false &&
      read("glidedWithModeOff") === false &&
      list.length === 6 &&
      on.length === 3 &&
      off.length === 3 &&
      list.every(
        (trial) =>
          at(trial, "startedAtOld") === true &&
          at(trial, "reachedNew") === true &&
          at(trial, "posBeforeAnswered") === true &&
          at(trial, "posAfterAnswered") === true &&
          at(trial, "unknownFrames") === 0,
      ) &&
      off.every((trial) => at(trial, "intermediateFrames") === 0) &&
      (passed
        ? on.every((trial) => {
            const count = at(trial, "intermediateFrames")
            return typeof count === "number" && count >= 2
          }) &&
          snapshot !== 4 &&
          afterSet !== 4 &&
          typeof read("midOnRef") === "string"
        : on.every((trial) => at(trial, "intermediateFrames") === 0) &&
          typeof maxGap === "number" &&
          maxGap <= 40 &&
          (snapshot !== null || read("snapshotEndAnswered") === true) &&
          (afterSet !== null || read("afterSetEndAnswered") === true))
    if (!ok) refuse("a smooth-scroll reading whose trials or result don't fit")
    return { kind: "app-state", read: "mac-smooth-scroll", smooth: passed, namedMode }
  }
  if (reader === "scstream-sync-output" && stored.featureId === "modes.synchronized-output") {
    const rounds = read("rounds")
    const probeMs = read("selfReleaseProbeMs")
    const snapshot = read("snapshot")
    const ok =
      read("permission") === true &&
      read("promptDetected") !== true &&
      read("streamStopped") === false &&
      Array.isArray(rounds) &&
      rounds.length === 3 &&
      rounds.every(
        (round) =>
          typeof at(round, "controlLatencyMs") === "number" &&
          at(round, "controlSettled") === true &&
          at(round, "controlCleared") === true &&
          at(round, "heldCleared") === true &&
          at(round, "unknownFrames") === 0 &&
          at(round, "allPositionsAnswered") === true &&
          (passed
            ? at(round, "heldShowedMarker") === false &&
              typeof at(round, "heldFrameCount") === "number" &&
              (at(round, "heldFrameCount") as number) >= 3 &&
              at(round, "releasedShowedMarker") === true &&
              at(round, "releasedSettled") === true &&
              typeof at(round, "releasedFromPaintMs") === "number"
            : at(round, "heldShowedMarker") === true &&
              typeof at(round, "heldFirstMarkerMs") === "number" &&
              (at(round, "heldFirstMarkerMs") as number) <= 100 &&
              typeof at(round, "heldGapMs") === "number" &&
              (at(round, "heldGapMs") as number) <= 40),
      ) &&
      (passed
        ? typeof read("releasedRef") === "string" &&
          (probeMs === null || (typeof probeMs === "number" && probeMs > 100))
        : typeof probeMs === "number" &&
          probeMs <= 100 &&
          snapshot !== 2 &&
          (snapshot !== null || read("snapshotEndAnswered") === true))
    if (!ok) refuse("a synchronized-output reading whose rounds or result don't fit")
    const selfReleaseMs = passed && typeof probeMs === "number" ? Math.round(probeMs / 10) * 10 : undefined
    return {
      kind: "app-state",
      read: "mac-sync-output",
      held: passed,
      ...(selfReleaseMs !== undefined && { selfReleaseMs }),
    }
  }
  if (reader === "win32-printwindow-sync-output" && stored.featureId === "modes.synchronized-output") {
    const rounds = read("rounds")
    const probeMs = read("selfReleaseProbeMs")
    const selfReleaseLabel = read("selfReleaseLabel")
    const worstAppearedMs = read("worstAppearedMs")
    const snapshot = read("snapshot")
    const flashBeforeTries = read("flashBeforeTries")
    const flashAfterTries = read("flashAfterTries")
    const ownershipChecks = read("ownershipChecks")
    const flashSideOk = (tries: unknown) =>
      Array.isArray(tries) &&
      tries.length >= 1 &&
      tries.length <= 6 &&
      tries.every((t) => at(t, "clearPosAnswered") === true && typeof at(t, "caught") === "boolean") &&
      tries.some((t) => at(t, "caught") === true)
    const ownershipOk =
      ownershipChecks === undefined ||
      (Array.isArray(ownershipChecks) && ownershipChecks.every((c) => at(c, "ok") === true))
    const ok =
      read("permission") === true &&
      read("promptDetected") !== true &&
      read("streamStopped") === false &&
      read("requireFlashChecks") === true &&
      flashSideOk(flashBeforeTries) &&
      flashSideOk(flashAfterTries) &&
      ownershipOk &&
      typeof selfReleaseLabel === "string" &&
      selfReleaseLabel !== "not read" &&
      Array.isArray(rounds) &&
      rounds.length === 3 &&
      rounds.every(
        (round) =>
          typeof at(round, "controlLatencyMs") === "number" &&
          at(round, "controlSettled") === true &&
          at(round, "controlCleared") === true &&
          at(round, "heldCleared") === true &&
          at(round, "unknownFrames") === 0 &&
          at(round, "allPositionsAnswered") === true &&
          (passed
            ? at(round, "heldShowedMarker") === false &&
              typeof at(round, "heldFrameCount") === "number" &&
              (at(round, "heldFrameCount") as number) >= 3 &&
              at(round, "releasedShowedMarker") === true &&
              at(round, "releasedSettled") === true &&
              typeof at(round, "releasedFromPaintMs") === "number"
            : at(round, "heldShowedMarker") === true &&
              typeof at(round, "heldFirstMarkerMs") === "number" &&
              (at(round, "heldFirstMarkerMs") as number) <= 100),
      ) &&
      (passed
        ? typeof read("releasedRef") === "string" &&
          (probeMs === null || (typeof probeMs === "number" && probeMs > 100))
        : typeof worstAppearedMs === "number" &&
          worstAppearedMs > 0 &&
          worstAppearedMs <= 100 &&
          typeof probeMs === "number" &&
          probeMs <= 100 &&
          snapshot !== 2 &&
          (snapshot !== null || read("snapshotEndAnswered") === true))
    if (!ok) refuse("a Windows synchronized-output reading whose flashes, rounds or result don't fit")
    const selfReleaseMs = passed && typeof probeMs === "number" ? Math.round(probeMs / 10) * 10 : undefined
    return {
      kind: "app-state",
      read: "win-sync-output",
      held: passed,
      ...(!passed && { worstAppearedMs: worstAppearedMs as number }),
      ...(selfReleaseMs !== undefined && { selfReleaseMs }),
    }
  }
  return undefined
}

const listed = (items: readonly string[]) => `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`

const MAC_ICON_SEEN: Readonly<Record<MacIconPlace, string>> = {
  title: "Its text replaced the title.",
  beside: "Its text appeared beside the title, in the title bar and in the name of the minimized window.",
  tab: "Its text appeared in the tab; the window title stayed.",
  window: "Its text appeared in the name of the minimized window; the window title stayed.",
  "tab and window": "Its text appeared in the tab and in the name of the minimized window; the window title stayed.",
  none: "Its text appeared in none of them.",
}

const PROMPT_SET_FIRST_MARK_ID: Readonly<
  Record<string, { readonly markId: string; readonly protocol: "133" | "633" }>
> = {
  "extensions.semantic-prompts": { markId: "extensions.osc133-a", protocol: "133" },
  "extensions.osc-633-vscode": { markId: "extensions.osc633-a", protocol: "633" },
}

/** Prompt set (`semantic-prompts` or `osc-633-vscode`) decided No because its first mark A is No (#34529 Piece 81.4). */
function promptSetNeedsAReading(stored: StoredEvidence): EvidenceFacts | undefined {
  if (stored.status !== "unsupported") return undefined
  const spec = PROMPT_SET_FIRST_MARK_ID[stored.featureId]
  if (!spec) return undefined
  const expectedLine = `${stored.featureId} requires its first mark (${spec.markId}) to be supported`
  const assertion = stored.assertions.find((a) => a.kind === "negative" && a.expected === expectedLine)
  if (!assertion) return undefined
  if (!assertion.observed.includes(`First mark ${spec.markId}:`)) {
    fail(stored, "app-state", `a prompt-set No missing its first mark (${spec.markId}) reading`)
  }
  return { kind: "app-state", read: "prompt-set-needs-a", protocol: spec.protocol }
}

/** Each mark was tried in two lines: did the selection stop at it? The known mark must cut and a made-up command must not. */
function selectedText(stored: StoredEvidence): EvidenceFacts | undefined {
  const detail = at(stored.callback, "detail")
  const several = at(detail, "readings")
  const readings: unknown[] = Array.isArray(several) ? several : [detail]
  const samples = readings.flatMap((one) => {
    const list = at(one, "samples")
    return Array.isArray(list) ? (list as unknown[]) : []
  })
  const attempts = samples.map((one) => at(one, "detail.attempts"))
  if (!attempts.length || !attempts.every((one) => Array.isArray(one) && one.every((try_) => at(try_, "selected")))) {
    return undefined
  }
  const cut = stored.status === "supported"
  const recorded = at(samples[0], "detail.protocol")
  // Before the test also tried OSC 633 it knew one family and didn't write its number down (Ghostty on Linux, #34529).
  const protocol = recorded ?? (stored.featureId.startsWith("extensions.osc133-") ? "133" : undefined)
  const fits = samples.every((one) => {
    const [before, wanted] = [at(one, "target.before"), at(one, "target.expected")]
    return (
      before !== wanted &&
      at(one, "detail.protocol") === recorded &&
      at(one, "unknown.after") === before &&
      at(one, "handled.after") === wanted &&
      at(one, "target.after") === (cut ? wanted : before)
    )
  })
  if (!fits || typeof protocol !== "string") {
    fail(stored, "app-state", "selected text whose controls or result don't fit")
  }
  return { kind: "app-state", read: "selected-text", protocol: protocol as string, marks: readings.length, cut }
}

const HERDR_RESIZE_MARK: Readonly<
  Record<
    string,
    {
      readonly mark: "A" | "P" | "B" | "D" | "set-133" | "set-633"
      readonly protocol: "133" | "633"
      readonly effect?: "position" | "phase"
      readonly setMarks?: readonly string[]
    }
  >
> = {
  "extensions.osc133-a": { mark: "A", protocol: "133", effect: "position" },
  "extensions.osc133-p": { mark: "P", protocol: "133", effect: "position" },
  "extensions.osc133-b": { mark: "B", protocol: "133", effect: "phase" },
  "extensions.osc133-d": { mark: "D", protocol: "133", effect: "phase" },
  "extensions.osc633-a": { mark: "A", protocol: "633", effect: "position" },
  "extensions.osc633-b": { mark: "B", protocol: "633", effect: "phase" },
  "extensions.osc633-d": { mark: "D", protocol: "633", effect: "phase" },
  "extensions.semantic-prompts": { mark: "set-133", protocol: "133", setMarks: ["A", "B", "C", "D"] },
  "extensions.osc-633-vscode": { mark: "set-633", protocol: "633", setMarks: ["A", "C", "D"] },
}

const HERDR_WHOLE_ROWS_NOTE = "Herdr works with whole rows here; the column wasn't tested."
type HerdrResizeOutcome = "cleared-from-mark" | "cleared-input" | "kept-output"

function hasHerdrResizePrompt(reading: unknown): boolean {
  const samples = at(reading, "samples")
  return Array.isArray(samples) && samples.some((sample) => at(sample, "detail.prompt") === "133;A;redraw=1")
}

function validateHerdrMarkReading(
  stored: StoredEvidence,
  reading: unknown,
  expectedFeatureId: string,
  expectedEffect: "position" | "phase",
  worked: boolean,
): HerdrResizeOutcome | "unchanged" {
  if (
    !isRecord(reading) ||
    reading.featureId !== expectedFeatureId ||
    reading.effect !== expectedEffect ||
    reading.control !== "mark" ||
    reading.settings !== "default"
  ) {
    fail(stored, "app-state", `Herdr resize-mark reading for ${expectedFeatureId} is missing metadata`)
  }
  const histBefore = at(reading, "history.before")
  const histAfter = at(reading, "history.after")
  if (typeof histBefore !== "string" || histBefore.length === 0 || histAfter !== histBefore) {
    fail(stored, "app-state", `Herdr resize-mark reading for ${expectedFeatureId} did not keep its history anchor`)
  }
  const samples = reading.samples
  if (!Array.isArray(samples) || samples.length !== 2) {
    fail(stored, "app-state", `Herdr resize-mark reading for ${expectedFeatureId} does not have two samples`)
  }
  const pairs: { before: string; after: string; expected: string }[] = []
  for (const sample of samples) {
    if (at(sample, "detail.prompt") !== "133;A;redraw=1") {
      fail(stored, "app-state", `Herdr resize-mark sample for ${expectedFeatureId} is missing its redraw prompt`)
    }
    if (expectedEffect === "position" && at(sample, "detail.note") !== HERDR_WHOLE_ROWS_NOTE) {
      fail(stored, "app-state", `Herdr position mark ${expectedFeatureId} is missing its whole-row note`)
    }
    const before = at(sample, "target.before")
    const expected = at(sample, "target.expected")
    const after = at(sample, "target.after")
    const unknownBefore = at(sample, "unknown.before")
    const unknownAfter = at(sample, "unknown.after")
    const handledBefore = at(sample, "handled.before")
    const handledAfter = at(sample, "handled.after")
    const handledExpected = at(sample, "handled.expected")
    if (
      typeof before !== "string" ||
      typeof expected !== "string" ||
      typeof after !== "string" ||
      before === expected
    ) {
      fail(stored, "app-state", `Herdr resize-mark sample for ${expectedFeatureId} has invalid before/expected`)
    }
    if (unknownBefore !== before || unknownAfter !== before) {
      fail(stored, "app-state", `Herdr resize-mark sample for ${expectedFeatureId} failed its unknown-mark control`)
    }
    if (handledBefore !== before || handledExpected !== expected || handledAfter !== expected) {
      fail(stored, "app-state", `Herdr resize-mark sample for ${expectedFeatureId} failed its known-mark control`)
    }
    if (after !== (worked ? expected : before)) {
      fail(stored, "app-state", `Herdr resize-mark sample for ${expectedFeatureId} disagrees with status`)
    }
    pairs.push({ before, after, expected })
  }
  if (!worked) return "unchanged"
  if (
    expectedEffect === "position" &&
    pairs[0]!.before === "above and first and second" &&
    pairs[0]!.after === "above" &&
    pairs[1]!.before === "above and first and second" &&
    pairs[1]!.after === "above and first"
  ) {
    return "cleared-from-mark"
  }
  if (expectedEffect === "phase" && pairs.every((p) => p.before.endsWith("kept") && p.after.endsWith("input"))) {
    return "cleared-input"
  }
  if (expectedEffect === "phase" && pairs.every((p) => p.before === "cleared" && p.after.endsWith("output"))) {
    return "kept-output"
  }
  fail(stored, "app-state", `Herdr resize-mark sample for ${expectedFeatureId} has an unrecognized before/after pair`)
}

/** Herdr shell marks (133 A/B/D/P/set and 633 A/B/D/set) read by narrowing the pane and checking kept lines (#34529). */
function herdrResizeMark(stored: StoredEvidence): EvidenceFacts | undefined {
  if (stored.subjectKind !== "mux") return undefined
  const spec = HERDR_RESIZE_MARK[stored.featureId]
  if (!spec || at(stored.callback, "reader") !== "state") return undefined
  const detail = at(stored.callback, "detail")
  if (!isRecord(detail)) return undefined
  if (stored.status !== "supported" && stored.status !== "unsupported") return undefined
  const worked = stored.status === "supported"
  if (spec.setMarks) {
    const readings = detail.readings
    if (!Array.isArray(readings) || !readings.some(hasHerdrResizePrompt)) return undefined
    const marks = detail.marks
    if (
      !Array.isArray(marks) ||
      marks.length !== spec.setMarks.length ||
      !marks.every((m, i) => m === spec.setMarks![i]) ||
      readings.length !== spec.setMarks.length
    ) {
      fail(stored, "app-state", `Herdr resize-mark set ${stored.featureId} is missing expected marks`)
    }
    const setOutcomes: { mark: string; outcome: HerdrResizeOutcome }[] = []
    spec.setMarks.forEach((mark, i) => {
      const fid = `extensions.osc${spec.protocol}-${mark.toLowerCase()}`
      const outcome = validateHerdrMarkReading(stored, readings[i], fid, mark === "A" ? "position" : "phase", worked)
      if (worked) {
        if (outcome === "unchanged")
          fail(stored, "app-state", `Herdr resize-mark set ${stored.featureId} had an unchanged mark`)
        setOutcomes.push({ mark, outcome })
      }
    })
    return {
      kind: "app-state",
      read: "herdr-resize-mark",
      mark: spec.mark,
      protocol: spec.protocol,
      worked,
      ...(worked && { setOutcomes }),
    }
  }
  if (!hasHerdrResizePrompt(detail)) return undefined
  validateHerdrMarkReading(stored, detail, stored.featureId, spec.effect!, worked)
  return { kind: "app-state", read: "herdr-resize-mark", mark: spec.mark, protocol: spec.protocol, worked }
}

/** The marks WezTerm reads in a run of the whole set, as "A" to "D"; none for a run of one mark. */
function zoneMarks(stored: StoredEvidence): string[] {
  if (stored.featureId !== "extensions.semantic-prompts") return []
  return ["A", "B", "C", "D"].filter((mark) => {
    const outcome = at(stored.callback, `detail.outcomes.${mark.toLowerCase()}`)
    if (outcome !== "yes" && outcome !== "no") fail(stored, "app-state", "a set of marks with an undecided one")
    return outcome === "yes"
  })
}

function appState(stored: StoredEvidence): EvidenceFacts {
  const selected = selectedText(stored)
  if (selected) return selected
  const herdrMark = herdrResizeMark(stored)
  if (herdrMark) return herdrMark
  const declared = declaredRead(stored)
  if (declared) return declaredFacts(stored, declared)
  const trace = consoleTrace(stored) ?? ownTrace(stored)
  if (trace) return trace
  const reader = at(stored.callback, "reader")
  if (reader === "state") {
    const [before, after, expected] = ["before", "after", "expected"].map((key) => at(stored.callback, `target.${key}`))
    const [handledAfter, handledExpected] = ["after", "expected"].map((key) => at(stored.callback, `handled.${key}`))
    if ([before, after, expected, handledAfter, handledExpected].some((v) => typeof v !== "string")) {
      fail(stored, "app-state", "an app record without before, after and expected states")
    }
    return {
      kind: "app-state",
      read: "state",
      target: after === expected ? "expected" : after === before ? "unchanged" : "other",
      control: handledAfter === handledExpected ? "worked" : "failed",
      ...(at(stored.callback, "detail.reader") === "wezterm-zones" && { zones: zoneMarks(stored) }),
      ...(stored.subjectKind === "mux" && { mux: true as const }),
    }
  }
  if (reader === "report") {
    const code = at(stored.callback, "target.code")
    const reports = at(stored.callback, "target.reports")
    const controlCode = at(stored.callback, "unknown.code")
    const controlReports = at(stored.callback, "unknown.reports")
    if (
      typeof code !== "string" ||
      !/^[0-9]{1,6}$/.test(code) ||
      !Array.isArray(reports) ||
      typeof controlCode !== "string" ||
      !Array.isArray(controlReports)
    ) {
      fail(stored, "app-state", "an app log without the command code and its reports")
    }
    return {
      kind: "app-state",
      read: "report",
      code,
      listed: reports.includes(code),
      controlListed: controlReports.includes(controlCode),
    }
  }
  return fail(stored, "app-state", "no declared reading for this feature")
}

/** cmux lists its own notifications; the test sends one text per command and looks for it there (#34529). */
const CMUX_NOTIFICATION_STEPS: Readonly<Record<string, string>> = {
  "extensions.notifications": "9",
  "extensions.osc777-notify": "777",
  "extensions.osc99-kitty-notify": "99",
}

type CmuxStep = {
  readonly sequence?: unknown
  readonly nonce?: unknown
  readonly matchedEntry?: unknown
  readonly retry?: CmuxStep
}

/** The steps of this run that sent the feature's command, in each form it has and each try; undefined for any other record. */
export function cmuxNotificationSteps(featureId: string, callback: unknown): readonly CmuxStep[] | undefined {
  const command = CMUX_NOTIFICATION_STEPS[featureId]
  const record = (callback ?? {}) as { channel?: unknown; order?: readonly string[]; steps?: Record<string, CmuxStep> }
  if (command === undefined || record.channel !== "terminal-only") return undefined
  return (record.order ?? []).flatMap((key) =>
    key === command || key.startsWith(`${command}-`)
      ? [record.steps?.[key] ?? {}, ...(record.steps?.[key]?.retry ? [record.steps[key].retry] : [])]
      : [],
  )
}

function cmuxNotification(stored: StoredEvidence): EvidenceFacts | undefined {
  const steps = cmuxNotificationSteps(stored.featureId, stored.callback)
  if (steps === undefined) return undefined
  const waited = at(stored.callback, "requiredWaitMs")
  const arrived = steps.find((step) => step.matchedEntry != null)
  const text = (arrived ?? steps[0])?.nonce
  if (typeof text !== "string" || !Number.isSafeInteger(waited)) {
    fail(stored, "notification", "a notification list without its text and wait")
  }
  return {
    kind: "notification",
    text: { shown: text },
    delivered: arrived !== undefined,
    deadlineMs: waited as number,
    listed: true,
    ...(arrived === undefined && steps.length > 2 && { forms: steps.filter((step) => step.retry).length }),
  }
}

/** The Mac says whether anything plays; the app's own bell before and after shows that a sound would have been seen. */
function macSound(stored: StoredEvidence): EvidenceFacts | undefined {
  if (stored.featureId !== "extensions.osc440-audio") return undefined
  const plays = (step: string) => at(stored.callback, `${step}.anyRunningSomewhere`)
  if (plays("bellStart") !== true || plays("bellEnd") !== true || plays("unknown7999") !== false) {
    fail(stored, "app-state", "a sound test without both bells and the silent made-up command")
  }
  return {
    kind: "app-state",
    read: "mac-sound",
    played: plays("target440Bell") === true || plays("target440System") === true,
  }
}

function dualScreenMouseReading(stored: StoredEvidence): EvidenceFacts | undefined {
  if (stored.featureId !== "input.button-event-mouse" && stored.featureId !== "modes.mouse-all") return undefined
  const altOn = at(stored.callback, "altScreen.on")
  const normalOn = at(stored.callback, "normalScreen.on")
  if (altOn === undefined || normalOn === undefined || at(stored.callback, "sizes") === undefined) return undefined
  const drag = stored.featureId === "input.button-event-mouse"
  const ok = (v: unknown): v is string[] => Array.isArray(v) && v.length > 0 && v.every((s) => typeof s === "string")
  if (at(stored.callback, "mode") !== (drag ? "1002" : "1003") || !ok(altOn) || !ok(normalOn))
    fail(stored, "app-state", "a dual-screen mouse record with unexpected mode or screen arrays")
  const motion = drag ? /\x1b\[<32;\d+;\d+M/ : /\x1b\[<35;\d+;\d+M/
  const altSamples = altOn.map((raw) => motion.exec(raw)?.[0])
  if (altSamples.some((s) => s === undefined))
    fail(stored, "app-state", "a dual-screen mouse record missing second-screen motion reports")
  const normalSamples = normalOn.map((raw) => motion.exec(raw)?.[0])
  const reported = normalSamples.every((s) => s !== undefined)
  const normalOutcome = reported
    ? "reported"
    : drag && normalOn.every((raw) => /^\x1b\[<0;\d+;\d+M\x1b\[<0;\d+;\d+ma$/.test(raw))
      ? "press-release-only"
      : !drag && normalOn.every((raw) => raw === "a")
        ? "key-only"
        : fail(stored, "app-state", "a dual-screen mouse record with unexpected normal-screen bytes")
  if ((stored.status === "supported") !== reported)
    fail(stored, "app-state", "a dual-screen mouse record whose normal-screen bytes disagree with its status")
  return {
    kind: "app-state",
    read: "dual-screen-mouse",
    gesture: drag ? "drag" : "move",
    altCount: altOn.length,
    altSample: formatControlBytes(altSamples[0]!),
    normalCount: normalOn.length,
    normalOutcome,
    ...(reported && { normalSample: formatControlBytes(normalSamples[0]!) }),
    ...(normalOutcome === "press-release-only" && { normalSample: formatControlBytes(normalOn[0]!.slice(0, -1)) }),
  }
}

function notification(stored: StoredEvidence): EvidenceFacts {
  const listed = cmuxNotification(stored) ?? macSound(stored)
  if (listed) return listed
  const nonce = at(stored.callback, "nonce")
  const deadlineMs = at(stored.callback, "deadlineMs")
  const missed = at(stored.callback, "noNonceCallByDeadline")
  if (typeof nonce !== "string" || !Number.isSafeInteger(deadlineMs) || typeof missed !== "boolean") {
    fail(stored, "notification", "a notification record without its text, deadline and outcome")
  }
  return {
    kind: "notification",
    text: wroteIt(nonce, stored) ? { shown: nonce } : withheld(nonce),
    delivered: !missed,
    deadlineMs: deadlineMs as number,
  }
}

function environment(stored: StoredEvidence): EvidenceFacts {
  const declared = ENVIRONMENT_READS[stored.featureId]
  if (!declared) fail(stored, "environment", "no declared variable for this feature")
  const present = at(stored.callback, "present")
  // The launch marker is the collector run's id, set in the environment of the terminal it started; equal
  // means this terminal was started fresh for this run. Neither id is shown.
  const marker = at(stored.callback, "launchMarker")
  const runId = at(stored.callback, "runId")
  if (typeof present !== "boolean" || typeof marker !== "string" || typeof runId !== "string") {
    fail(stored, "environment", "an environment read without present, its launch marker and the run's id")
  }
  const facts = {
    kind: "environment" as const,
    variable: declared.variable,
    launcher: typeof at(stored.callback, "mux") === "string" ? ("multiplexer" as const) : ("terminal" as const),
    fresh: marker === runId,
  }
  if ("secret" in declared) {
    // The record keeps only the length; there is no value to read, and none is looked for.
    const length = at(stored.callback, "length")
    if (!Number.isSafeInteger(length)) fail(stored, "environment", "a secret environment read without its length")
    return {
      ...facts,
      value: present ? { withheld: { bytes: length as number, ours: false } } : { absent: true },
    }
  }
  const value = at(stored.callback, "value")
  if (typeof value !== "string") fail(stored, "environment", "an environment read without its value")
  return {
    ...facts,
    value: !present ? { absent: true } : declared.value.test(value) ? { shown: value } : withheld(value),
  }
}

/** Sort one stored result into its evidence kind and read the fields that kind's template needs. */
export function evidenceFacts(stored: StoredEvidence): EvidenceFacts {
  if (stored.replyFailure !== undefined) {
    return {
      kind: "reply-failure",
      producer: stored.replyFailure.producer,
      attempts: stored.replyFailure.attempts.map((attempt) => ({
        sent: { shown: formatControlBytes(attempt.sent) },
        received:
          attempt.received === null
            ? { absent: true }
            : stored.replyFailure?.producer === "headless"
              ? { shown: formatControlBytes(attempt.received) }
              : stored.featureId in REPLY_SHAPES
                ? replyValue(stored, attempt.received)
                : (SHAPES.control(attempt.received) ?? withheld(attempt.received)),
        timeoutMs: attempt.timeoutMs,
        matchState: attempt.matchState,
      })),
    }
  }
  if (stored.status === "untestable") {
    const warp = stored.subjectId === "warp" && /^extensions\.osc133-[abp]$/.test(stored.featureId)
    const cmds = warp && at(stored.callback, "source") === "Warp" ? at(stored.callback, "commands") : undefined
    const logged = Array.isArray(cmds) && cmds.length > 0 && cmds.every((c) => at(c, "bel") === "OK" && at(c, "st") === "OK")
    return {
      kind: "untestable",
      sent: stored.writes.length + stored.queries.length,
      answered: stored.queries.filter(answered).length,
      ...(stored.reasonCode !== undefined && { reasonCode: stored.reasonCode }),
      ...(logged && { warpPromptLogged: true as const }),
    }
  }
  if (stored.subjectKind === "lib") {
    if (stored.parserState !== undefined) {
      return {
        kind: "library-state",
        state:
          typeof stored.parserState === "string" ? { shown: formatControlBytes(stored.parserState) } : { block: true },
        ...(stored.featureId === "extensions.osc5522-clipboard" &&
          stored.status === "supported" &&
          stored.assertions.length === 2 &&
          stored.assertions.every(({ observed }) => /^terminfo-osc5522-[0-9a-f-]{36}$/.test(observed)) && {
            clipboardHeld: true,
          }),
      }
    }
    const observed = stored.assertions.map((assertion) => assertion.observed).filter((value) => value !== "")
    if (observed.length === 0) fail(stored, "library-state", "no parser state and no observed value")
    return { kind: "library-state", state: { block: true } }
  }
  if (stored.assertionType === "process_environment") return environment(stored)
  if (stored.assertionType === "notification") return notification(stored)
  // Judged by the reports, with pictures (macOS) or without (Linux).
  const themeSwitch = themeSwitchScreen(stored)
  if (themeSwitch) return { kind: "screen", ...themeSwitch }
  // Pictures taken beside a macOS reading, such as cmux's own page beside a link, don't decide it.
  const mac = macReading(stored)
  if (mac) return mac
  const warpWheel = warpWheelReading(stored)
  if (warpWheel) return warpWheel
  const animSource = animationSourceRefusalReading(stored)
  if (animSource) return animSource
  const muxAnimFirst = muxAnimationFirstFrameReading(stored)
  if (muxAnimFirst) return muxAnimFirst
  const progressWindow = osc9ProgressPixelsReading(stored)
  if (progressWindow) return progressWindow
  const editorOsc9 = editorOsc9NotificationReading(stored)
  if (editorOsc9) return editorOsc9
  const conhostOsc52 = conhostOsc52ReadReading(stored)
  if (conhostOsc52) return conhostOsc52
  const winOsc8 = windowsOsc8LinkReading(stored)
  if (winOsc8) return winOsc8
  const xresNotSet = xtgetxresAllNotSetReading(stored)
  if (xresNotSet) return xresNotSet
  const bareRead = bareRecordReading(stored)
  if (bareRead) return bareRead
  const setNeedsA = promptSetNeedsAReading(stored)
  if (setNeedsA) return setNeedsA
  const dualMouse = dualScreenMouseReading(stored)
  if (dualMouse) return dualMouse
  if (heldView(stored)) return { kind: "app-state", read: "held-view" }
  // A No from the app's own command log, also when the test had taken pictures before it asked the log.
  const log = stored.status === "unsupported" ? (consoleTrace(stored) ?? ownTrace(stored)) : undefined
  if (log) return log
  // App-state report/state logs (e.g. OSC 555 unhandled-command logs) stay app-state even if capture metadata sits alongside.
  const readerKind = at(stored.callback, "reader")
  if (readerKind === "report" || readerKind === "state") return appState(stored)
  // A declared count, or a command missing from the outer terminal's log, can decide a buffer-state assertion even
  // when the test had also taken pictures.
  if (stored.assertionType === "buffer_state" && "captures" in stored.exchangeExtra) {
    const read = declaredRead(stored)
    const missing = read?.read === "outer-log" && at(stored.callback, "outerCommands.targetSent") === false
    if (read?.read === "counts" || (missing && stored.status === "unsupported")) return declaredFacts(stored, read!)
  }
  if (stored.frameKinds.includes("text-cells")) {
    const result = screenResult(stored, "text-readback")
    return {
      kind: "text-readback",
      ...result,
      // Windows Terminal's text comes from the app itself; other Windows reads come from the console host (#45872).
      reader: /"source":"the console host's buffer/u.test(JSON.stringify(stored.exchangeExtra.captures ?? []))
        ? "console host"
        : "app snapshot",
    }
  }
  const undecidedColorPicture =
    stored.assertionType === "query_reply" && typeof at(stored.callback, "pictureUndecided") === "string"
  if (stored.assertionType === "screenshot" || ("captures" in stored.exchangeExtra && !undecidedColorPicture)) {
    return { kind: "screen", ...screenResult(stored, "screen") }
  }
  // Screen passes this question on, and the terminal around it answers with the color it was started with: the answer
  // is what a reader wants to see, not the record of the terminal around it (#34529).
  const passedOnAnswer = stored.featureId === "extensions.osc11-bg-color" && stored.queries.some(answered)
  if (stored.assertionType === "buffer_state" && !passedOnAnswer) return appState(stored)
  // The replies of such a run belong to its own checks before and after the write.
  if (
    stored.assertionType === "clipboard" &&
    stored.status === "unsupported" &&
    stored.assertions.some(({ observed }) => observed === `terminfo-owned-clipboard-${stored.runId}`)
  ) {
    return { kind: "app-state", read: "clipboard-kept" }
  }
  // macOS (#34529): the app's own Copy put a text there first; OSC 5522 then changed nothing and brought no answer.
  if (
    stored.featureId === "extensions.osc5522-clipboard" &&
    stored.status === "unsupported" &&
    at(stored.callback, "controlCopyWorked") === true
  ) {
    const kept =
      at(stored.callback, "clipboardMatchesControl") === true && at(stored.callback, "clipboardMatchesWrite") === false
    if (!kept || at(stored.callback, "da1Answered") !== true) {
      fail(stored, "app-state", "a clipboard test whose first text wasn't still there")
    }
    return { kind: "app-state", read: "clipboard-kept" }
  }
  // Tertiary DA (CSI = c) answered with primary DA (DA1) ahead of a clean DSR 5n fence (#34529).
  if (stored.featureId === "device.tertiary-da" && stored.status === "unsupported") {
    const da1 = stored.assertions.find((a) => /^\x1b\[\?[0-9;]*c$/.test(a.observed))?.observed
    if (
      da1 &&
      stored.queries.some((q) => q.sequence === "\x1b[=c\x1b[5n" && q.match?.[0] === "\x1b[0n") &&
      stored.queries.some((q) => q.sequence === "\x1b[5n" && q.match?.[0] === "\x1b[0n")
    ) {
      return { kind: "app-state", read: "da3-replied-da1", reply: da1 }
    }
  }
  if (stored.queries.length > 0) {
    const replies = stored.queries
      .filter(answered)
      .map((query) =>
        replyValue(stored, query.match?.[0] ?? fail(stored, "byte-reply", "an answered query without its reply")),
      )
    const silent = stored.queries.filter((query) => !answered(query)).map((query) => waitOf(stored, query))
    if (replies.length > 0) return { kind: "byte-reply", queries: stored.queries.length, replies, silent }
    return {
      kind: "no-reply",
      queries: stored.queries.length,
      waits: silent,
      readOnly: stored.queries.every((query) => query.sequence === ""),
    }
  }
  return fail(stored, "none", "no query, screen read, environment read, app-state read or notification stored")
}

// ---------------------------------------------------------------------------------------------------------
// The templates: one per kind, one or two sentences each.
// ---------------------------------------------------------------------------------------------------------

function words(value: CardValue): string {
  if ("shown" in value) return value.shown
  if ("absent" in value) return "nothing"
  return `a value we don't show (${value.withheld.bytes} bytes, not text the test sent)`
}

/** A text reading (a title, a path, our nonce) in quotes; a described or absent value in words. */
const quoted = (value: CardValue) => ("shown" in value ? `"${formatControlBytes(value.shown)}"` : words(value))

function list(values: readonly string[]): string {
  const head = values.slice(0, 4)
  const more = values.length - head.length
  return more > 0 ? `${head.join(", ")} and ${more} more` : head.join(", ")
}

const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`

/**
 * How the test waited for the replies that never came: behind a device check the terminal did answer (a
 * fence), or up to a time limit. Older runs kept no time limit for a timed-out read.
 */
function waited(waits: readonly Wait[]): { fenced: true; ms: string } | { fenced: false; within: string } {
  const ms = (values: number[]) => {
    const unique = [...new Set(values)].sort((a, b) => a - b)
    return unique.length === 1 ? `${unique[0]} ms` : `${unique[0]}–${unique.at(-1)} ms`
  }
  if (waits.every((wait) => wait.kind === "fence")) return { fenced: true, ms: ms(waits.map((wait) => wait.graceMs)) }
  if (waits.some((wait) => wait.kind === "limit" && wait.ms === undefined)) {
    return { fenced: false, within: "before the test stopped waiting" }
  }
  return {
    fenced: false,
    // Every limit wait holds its time here: a limit with none returned "before the test stopped waiting" above.
    within: `within ${ms(waits.flatMap((wait) => (wait.kind === "fence" ? [wait.graceMs] : wait.ms === undefined ? [] : [wait.ms])))}`,
  }
}

function rows(region: Region): string {
  const span = (a: number, b: number, one: string) => (a === b ? `${one} ${a}` : `${one}s ${a}–${b}`)
  return `${span(region.top, region.bottom, "row")}, ${span(region.left, region.right, "column")}`
}

const SCREEN_OUTCOME: Readonly<Record<ScreenOutcome, string>> = {
  unchanged: "did not change.",
  expected: "matched the expected result.",
  changed: "changed, but not to the expected result.",
  plain: "looked the same as plain text with no attribute set.",
  ignored: "looked the same as when the command is ignored, not like the expected result.",
  "all-erased": "are all empty, so the protected text was erased too.",
  walked: "looked the same as when the color parameters are misread, with no underline color set.",
  "single-underline": "rendered the same as a single underline.",
  "plain-underline": "kept the plain underline with no color change.",
  held: "showed the expected result.",
  unrecorded: "did not match; individual cell contents were not recorded in this run's trace.",
}

const SAVE_RESTORE_PROBES = new Set([
  "cursor.save-restore",
  "cursor.ansi-save",
  "cursor.ansi-restore",
  "modes.altscreen-1048",
])

/** Parse a CPR reply formatted by formatControlBytes (`ESC [ r;c R`) into `r;c`. */
function cprCoord(value: CardValue): string | undefined {
  if (!("shown" in value)) return undefined
  return /^ESC \[ (\d+;\d+) R$/.exec(value.shown)?.[1]
}

/** Plain explanation of what cursor-position replies prove (#37631). */
function cursorReplySentence(probeId: string, replies: readonly CardValue[]): string | undefined {
  if (replies.length < 2) return undefined
  const coords = replies.map(cprCoord)
  if (coords.some((c) => c === undefined)) return undefined
  const positions = coords as string[]
  if (SAVE_RESTORE_PROBES.has(probeId) && positions.length === 3) {
    const [saved, moved, restored] = positions as [string, string, string]
    return restored === saved
      ? `Cursor saved at ${saved}, moved to ${moved}, restored: back at ${restored}.`
      : `Cursor saved at ${saved}, moved to ${moved}, restored: stayed at ${restored} instead of ${saved}.`
  }
  if (probeId === "cursor.position-report") {
    return `Reported cursor positions ${positions.join(", ")} as requested.`
  }
  if (probeId.startsWith("cursor.")) {
    if (positions.length === 2) return `Cursor moved from ${positions[0]} to ${positions[1]}.`
    if (positions.length === 3) {
      return `Cursor started at ${positions[1]}, moved to ${positions[2]} (replies: ${positions.join(" → ")}).`
    }
    return `Cursor reported ${positions.join(" → ")} across the position checks.`
  }
  return undefined
}

function screenDetailSentences(detail: ScreenDetail, region?: Region): string[] {
  switch (detail.kind) {
    case "altscreen-1047-empties":
      return [
        region
          ? `Compared ${rows(region)} of the screen with the expected result.`
          : "Checked the screen after the test.",
        "Mode 47 empties the second screen too, so we can't tell which command did it here.",
      ]
    case "tmux-client-sgr":
      return detail.capability === "overline"
        ? [
            "Compared the drawn text on screen and checked tmux's list of what the terminal around it supports.",
            "The line above the text matched, and the terminal around tmux lists overline support.",
          ]
        : [
            "Compared the colored underlines on screen and checked tmux's list of what the terminal around it supports.",
            "The palette underline colors matched, and the terminal around tmux accepts palette underline colors.",
          ]
    case "blink":
      return [
        `Sampled ${region ? rows(region) : "the styled cells"} ${detail.samples} times across ${detail.spanMs} ms.`,
        "Those cells never changed between samples (no blink).",
      ]
    case "smooth-scroll":
      return [
        `Checked row ${detail.settledRow} of the screen during a throttled scroll.`,
        `The content was already settled after ${detail.firstElapsedMs} ms, inside the ${detail.throttledMs} ms throttled window.`,
      ]
    case "flash":
      return [
        `Took pictures for two seconds after the command, the first one ${detail.firstSampleMs} ms after it.`,
        "None of them showed a flash.",
      ]
    case "flags":
      return [
        `Compared pictures of two countries' flags with plain letters and a wide character${detail.font ? `, with ${detail.font} as the color emoji font` : ""}, then wrote over each second column.`,
        detail.drawn === "character"
          ? "Each flag was one drawing, and all of it went away."
          : detail.drawn === "picture"
            ? "Each flag was one drawing; its first letter stayed."
            : "Both flags began with the same drawing, the letter they share.",
      ]
    case "ligatures":
      if (detail.pairs !== undefined) {
        const { pairs, changed, font, fontVerified } = detail
        return [
          `Compared ${pairs} pairs of characters with the same characters drawn apart${font ? `, in ${font}, a font with ligatures` : ""}.`,
          changed === 0
            ? fontVerified
              ? "None of the pairs looked different when drawn together. Another check showed that the font was in use."
              : "None of the pairs looked different when drawn together."
            : `${changed === pairs ? `All ${pairs}` : `Only ${changed} of the ${pairs}`} pairs looked different when drawn together.`,
        ]
      }
      return [
        "Ligature cells matched isolated single-character controls.",
        "Every cell matched its isolated glyph with no ligature substitution.",
      ]
    case "nearest-color": {
      const [first, second] = detail.pairs.map(({ found, reference }) => `${found} instead of ${reference}`)
      if (detail.of === "reversed") {
        return [
          "Compared the background with reverse video on and with it off.",
          `On, the app draws it in ${detail.pairs[0]!.found}, almost the text's own color ${detail.pairs[0]!.reference}, and off brings ${detail.pairs[1]!.found} back.`,
        ]
      }
      return detail.of === "erased"
        ? [
            "Compared the erased cells with cells written on the same background color.",
            `The app draws erased cells in a slightly different shade, ${first}.`,
          ]
        : [
            "Compared a red and a blue image with cells that have the same colors as their background.",
            `The app draws image colors slightly differently: red as ${first}, blue as ${second}.`,
          ]
    }
    case "own-marks":
      return [
        "Had the app mark two lines itself with its own menu command, and sent this command on two other lines.",
        detail.made
          ? "All four lines got the same mark, and a made-up command left none."
          : "The app's own marks showed up both times, but this command left none.",
      ]
    case "scroll-rate":
      return [
        `Scrolled ${detail.lines} lines with a red band that ends on row ${detail.settledRow}, first in jump mode and then set to 9 lines a second.`,
        detail.slowed
          ? `In jump mode the red band was already on row ${detail.settledRow} at the first look; at 9 lines a second it had not arrived yet and reached row ${detail.settledRow} afterwards.`
          : `The red band was already on row ${detail.settledRow} at the first look, while a 9-lines-a-second scroll would still be running, just as in jump mode.`,
      ]
    case "theme-switch": {
      const who = detail.mux ? "the multiplexer" : "the app"
      return [
        "Switched the system between light and dark four times, twice with the mode on, and listened after each switch.",
        detail.seen === "report"
          ? "The right report came both times the mode was on, and none while it was off."
          : detail.seen === "answer"
            ? `No report came, although each time we asked, ${who} named the right theme.`
            : `No report came, although ${who} changed its own background each time.`,
      ]
    }
    case "scroll-up":
      return [
        "Captured the viewport at the bottom and scrolled into history before sending OSC 720.",
        detail.stayedAtBottom
          ? "After OSC 720, the viewport matched the bottom frame and did not scroll up."
          : "After OSC 720, the viewport did not match the scrolled history frame.",
      ]
    case "animation":
      return [
        detail.refused
          ? `The terminal answered “${detail.refused}”, and the frames look the same throughout playback.`
          : detail.samplesEqual
            ? "The frames look the same throughout playback, and neither timed playback nor frame selection changed them."
            : "The second frame appeared, but neither timed playback nor frame selection restored the first frame.",
        `Compared ${region ? rows(region) : "the image cells"} of the screen across ${detail.elapsedMs} ms of animation playback.`,
      ]
    case "reflow":
      return [
        `Resized the terminal between ${detail.fromCols} and ${detail.toCols} columns and checked the screen cells.`,
        `Lines were ${detail.shrink} on shrink and ${detail.grow} on grow rather than rewrapped.`,
      ]
    case "viewport-hold":
      return [
        "Scrolled into history and wrote new output while watching the viewport.",
        "The screen returned to the bottom instead of holding its scrolled position.",
      ]
    case "placeholder":
      // The outcome leads, like the pointer captures: a card's Received reads the first sentence. Both stored facts
      // are named: the terminal's refusal of the placement, and the cells that look the same with and without it.
      return [
        detail.same
          ? detail.refused
            ? `The terminal answered “${detail.refused}”, and the cells look the same with and without the image.`
            : "The placeholder cells look the same with the image in place and without it."
          : "The placeholder cells changed when the image was placed.",
        detail.ordinary
          ? "Placed over those cells the ordinary way, the same image did show."
          : "Placed the image over the placeholder cells and compared the rectangle with the same cells without it.",
      ]
    case "bold-colour":
      return [
        detail.resetRestored
          ? "Compared the bold sample on the screen before and after the command, with plain text and a made-up command as controls."
          : "Compared the bold sample on the screen before and after the command, with plain text and a made-up command as controls; the reset afterwards did not restore its default frame.",
        detail.saw === "kept-set"
          ? "The bold text kept its color after the command."
          : detail.saw === "spread"
            ? "The command changed the color of normal text too."
            : "The bold text kept its default color after the command.",
      ]
    case "pointer":
      return [
        detail.unchanged
          ? "Pointer cursor matched the baseline after OSC 22."
          : "Pointer cursor after OSC 22 did not match the expected crosshair and restore sequence.",
        "Compared pointer-cursor captures after OSC 22 with the baseline capture.",
      ]
  }
}

const UNTESTABLE_REASON: Readonly<Record<string, string>> = {
  permission: "the test needed a permission this run did not have",
  "policy-refused": "this run's settings did not allow the test",
}

// An intersection, not Extract: the screen facts declare kind "screen" | "text-readback" in one member, which Extract
// drops for either kind alone, leaving those two templates typed never.
type Template<K extends EvidenceKind> = (facts: EvidenceFacts & { kind: K }, probeId: string) => string[]

const TEMPLATES: { [K in EvidenceKind]: Template<K> } = {
  "byte-reply": ({ replies, silent }, probeId) => {
    const [only] = replies
    const cursorProof = silent.length === 0 ? cursorReplySentence(probeId, replies) : undefined
    const sent =
      cursorProof ??
      (replies.length === 1 && only !== undefined
        ? `The terminal sent back ${words(only)}.`
        : `The terminal sent back ${replies.length} replies: ${list(replies.map(words))}.`)
    if (silent.length === 0) return [sent]
    const other = silent.length === 1 ? "The other query" : `The other ${silent.length} queries`
    const wait = waited(silent)
    return [
      sent,
      wait.fenced
        ? `${other} got no reply: the terminal answered the device check sent after ${silent.length === 1 ? "it" : "each one"}, and nothing else came within ${wait.ms}.`
        : `${other} got no reply ${wait.within}.`,
    ]
  },
  "no-reply": ({ queries, waits, readOnly }) => {
    const wait = waited(waits)
    if (!wait.fenced) {
      if (readOnly) return [`The terminal sent nothing ${wait.within}.`]
      return [
        queries === 1
          ? `No reply came back ${wait.within}.`
          : `None of the ${queries} queries got a reply ${wait.within}.`,
      ]
    }
    return [
      queries === 1 ? "No reply came back to the query." : `None of the ${queries} queries got a reply.`,
      `The terminal did answer the device check sent after ${queries === 1 ? "it" : "each one"}, and nothing else came within ${wait.ms}.`,
    ]
  },
  environment: ({ variable, launcher, fresh, value }) => [
    `The ${launcher} was ${fresh ? "started fresh for this run" : "not started fresh for this run"}, and ${
      "absent" in value
        ? `${variable} was not set in the environment it gave the test.`
        : `it set ${variable} to ${quoted(value)} in the environment it gave the test.`
    }`,
  ],
  screen: ({ region, outcome, detail }) => {
    if (detail) return screenDetailSentences(detail, region)
    if (outcome === "unrecorded") {
      // #45920 G13 (@cpo/term, repairs-1225-3): a run that recorded no cell contents states no observed result —
      // leave the trace placeholder out and keep only what the test did.
      return [region ? `Checked ${rows(region)} of the screen after the test.` : "Checked the screen after the test."]
    }
    return [
      region
        ? `Compared ${rows(region)} of the screen with the expected result.`
        : "Checked the screen after the test.",
      `${region ? "Those cells" : "It"} ${SCREEN_OUTCOME[outcome]}`,
    ]
  },
  "text-readback": ({ region, outcome, detail, reader }) => {
    if (detail) return screenDetailSentences(detail, region)
    return [
      `Read ${region ? rows(region) : "the screen"} as text from ${
        reader === "console host" ? "the console host's buffer" : "the terminal's own text snapshot"
      }, not from its pixels.`,
      `${region ? "Those cells" : "It"} ${SCREEN_OUTCOME[outcome]}`,
    ]
  },
  "app-state": (facts) => {
    if (facts.read === "readings") {
      return [
        `Read the ${facts.surface} back after the test: ${facts.readings
          .map(({ label, value }) => `${label}, ${"absent" in value ? "not set" : quoted(value)}`)
          .join("; ")}.`,
      ]
    }
    if (facts.read === "sequence") {
      return [
        `Set the ${facts.surface} ${plural(facts.set, "time")} and read it back each time: ${facts.matched} of ${facts.set} readings matched.`,
        "absent" in facts.after
          ? "A made-up command then left it empty."
          : `A made-up command then left it at ${quoted(facts.after)}.`,
      ]
    }
    if (facts.read === "counts") {
      const counts = facts.counts.map(({ label, lines }) => `${lines} ${label}`)
      return [
        `Counted ${facts.surface}: ${counts.slice(0, -1).join(", ")}${counts.length > 1 ? " and " : ""}${counts.at(-1)}.`,
      ]
    }
    if (facts.read === "links") {
      return [
        "Read the app's own record of the link on each character.",
        facts.carried === facts.linked && facts.leaked === 0
          ? `All ${facts.linked} characters the link was put on carry its address, and the ${facts.beside} beside them carry no link.`
          : `Of the ${facts.linked} characters the link was put on, ${facts.carried} had its address; of the ${facts.beside} beside them, ${facts.leaked} had a link.`,
      ]
    }
    if (facts.read === "mux-progress") {
      const steps = facts.steps.map(
        ({ label, state, value }) => `${label}: state ${state}${value === null ? ", no value" : ` at ${value}%`}`,
      )
      return [`Read the multiplexer's stored OSC 9;4 progress after each write — ${steps.join("; ")}.`]
    }
    if (facts.read === "taskbar-progress") {
      const [madeUp, bel, st] = facts.notes.map((n) =>
        n === "at rest" ? "no change" : n === "like the control, back at rest" ? "the same change, then back" : n,
      )
      return [
        `Our own progress signal changed ${facts.pixels} pixels of the console's taskbar button, at the start and at the end. ` +
          `Made-up OSC 9;7999: ${madeUp}; OSC 9;4;1;50 ended by BEL: ${bel}; ended by ESC \\: ${st}.`,
      ]
    }
    if (facts.read === "dual-screen-mouse") {
      const noun = facts.gesture === "drag" ? "drags" : "moves"
      return [
        `On the second screen each of ${facts.altCount} ${noun} brought reports, such as ${facts.altSample}.`,
        facts.normalOutcome === "reported"
          ? `On the normal screen each of ${facts.normalCount} ${noun} brought reports too, such as ${facts.normalSample}.`
          : facts.normalOutcome === "press-release-only"
            ? `On the normal screen ${facts.normalCount} drags brought the press and the release only, such as ${facts.normalSample}.`
            : `On the normal screen ${facts.normalCount} moves brought nothing; the key we pressed after each one arrived.`,
      ]
    }
    if (facts.read === "outer-reverse") {
      const first =
        "Read the log of the terminal around the multiplexer to see which commands it got, and the colours of eight blank cells."
      if (facts.route === "none" && !facts.reversed) {
        return [
          first,
          "The multiplexer neither passed the command on nor redrew the screen reversed; the blank cells kept their colors.",
        ]
      }
      const route = {
        both: "The multiplexer passed ESC[?5h on to it and redrew the screen reversed",
        held: "The multiplexer passed ESC[?5h on to it",
        redrawn: "The multiplexer redrew the screen reversed itself",
        "drawn-only": "The multiplexer reversed drawn cells only",
        late: "The multiplexer passed ESC[?5h on only after the next control, so not while the screen was read",
        none: "The multiplexer neither passed the command on nor redrew the screen reversed",
      }[facts.route]
      return [
        first,
        `${route}; the blank cells read ${facts.reversed ? "reversed" : "unchanged"}, and ESC[?5l ${facts.restored ? "restored the original colours" : "did not restore them"}.`,
      ]
    }
    if (facts.read === "mux-outer-title") {
      const setting = facts.titleSetting ? `, with the multiplexer's ${facts.titleSetting} setting on` : ""
      const first = `Read the log of the terminal around the multiplexer to see which titles and icon names it got${setting}.`
      if (facts.asks === "title-and-icon") {
        return [
          first,
          facts.icon
            ? "Both the window title and the icon name reached it, while a made-up command did not."
            : "The window title reached it, but the icon name did not, while the closing text and title did.",
        ]
      }
      if (facts.asks === "icon") {
        return [
          first,
          facts.icon && !facts.title
            ? "The icon name reached it without changing the window title, while a made-up command did not."
            : facts.title && facts.icon
              ? "The name we sent arrived as the window title and as the icon name."
              : facts.title
                ? "The name we sent arrived as the window title, not as the icon name."
                : "The icon name did not reach it, while earlier titles and the closing text did.",
        ]
      }
      if (facts.asks === "title") {
        return [first, "The window title reached it, while a made-up command did not."]
      }
      return [
        first,
        facts.restored
          ? "After the push and pop, the saved window title reached it again."
          : "After the push and pop, the saved window title did not come back, while the closing text and title did.",
      ]
    }
    if (facts.read === "herdr-progress") {
      const setting = facts.titleSetting ? `, with the multiplexer's ${facts.titleSetting} setting on` : ""
      return [
        "Read the log of the terminal around the multiplexer to see which commands it got.",
        `The OSC 9;4 command did not reach the terminal around it, but the window title and the text sent after it did${setting}. Nothing changed in the window.`,
      ]
    }
    if (facts.read === "outer-decsclm") {
      const times = facts.pairs.map((p) => `${p.on} ms on, ${p.off} ms off`).join("; ")
      return [
        `Read the log of the terminal around the multiplexer to see which commands it got: the command that turns mode 4 on did not reach it, while ${facts.control} did${facts.titleSetting ? `, with the multiplexer's ${facts.titleSetting} setting on` : ""}.`,
        `Scrolling 400 lines took about as long with mode 4 on as off (${times}).`,
      ]
    }
    if (facts.read === "outer-log") {
      if (facts.singleScreen) {
        return [
          `Read the log of the terminal around the multiplexer to see which commands it got: ${facts.command.toLowerCase()} did not reach it, while ${facts.control} did.`,
          "Screen has no second screen as delivered, so the wheel was tried on the one it has; it sent arrow keys whether mode 1007 was on or off.",
        ]
      }
      if (facts.schemeSilent) {
        return [
          `Read the log of the terminal around the multiplexer to see which commands it got: ${facts.command.toLowerCase()} did not reach it, while ${facts.control} did${facts.titleSetting ? `, with the multiplexer's ${facts.titleSetting} setting on` : ""}.`,
          "The multiplexer did not answer the light-or-dark question and sent no color-scheme report.",
        ]
      }
      return [
        facts.fromBytes
          ? "Read every byte the outer terminal got."
          : "Read the log of the terminal around the multiplexer to see which commands it got.",
        `${facts.command} ${facts.sent ? "reached it" : "did not reach it"}${
          facts.controlArrived
            ? `${facts.sent ? ", and" : ", but"} ${facts.control} did${facts.titleSetting ? `, with the multiplexer's ${facts.titleSetting} setting on` : ""}.`
            : "."
        }`,
      ]
    }
    if (facts.read === "link-clicks") {
      const how = facts.gesture === "click" ? "with no key held" : "with Ctrl held"
      return [
        `Clicked ${facts.clicks} places ${how}; our test noted the address instead of opening a browser.`,
        facts.opened
          ? "The word with the link opened the link's hidden address; the same word without a link, or inside a made-up command, opened nothing."
          : "The word with the link opened nothing, while an address in plain sight was opened.",
      ]
    }
    if (facts.read === "mac-links") {
      return [
        `${facts.double ? "Double-clicked" : "Clicked"} ${facts.clicks} places with Cmd held; a small page of our test noted each address that was opened.`,
        facts.opened
          ? "The word with the link opened the link's address; a plain word beside it, and one inside a made-up command, opened nothing."
          : "The word with the link opened nothing, while an address in plain sight was opened.",
      ]
    }
    if (facts.read === "mac-title") {
      const title = facts.editor ? "terminal's title" : "window title"
      return [
        `Read the ${title} after each command: OSC 2 set it twice, and a made-up command left it alone.`,
        facts.set ? "This command then set it to the test text." : "This command left it alone too.",
      ]
    }
    if (facts.read === "mac-icon-title") {
      return [
        `Set a title with OSC 2, sent this command with another text, and read ${listed(facts.places)}.`,
        MAC_ICON_SEEN[facts.shown],
      ]
    }
    if (facts.read === "held-view") {
      return [
        "Scrolled up to older lines, printed new ones, and compared pictures of the view.",
        "The older lines stayed in place, also when the new ones came inside a synchronized update; back at the bottom, the new ones were there.",
      ]
    }
    if (facts.read === "warp-wheel-hold") {
      return [
        `Scrolled up with the mouse wheel, printed ${facts.held ? "new lines" : "a new line"}, and compared pictures of the view.`,
        facts.held
          ? "The older lines stayed in place, also when the new ones came inside a synchronized update; back at the bottom, the new ones were there."
          : facts.snapped
            ? `As soon as the new line arrived${facts.inSync ? " inside a synchronized update" : ""}, the view jumped back to the bottom.`
            : `The view moved down one line with the new output${facts.inSync ? " inside a synchronized update" : ""} instead of holding the older lines in place.`,
      ]
    }
    if (facts.read === "warp-wheel-history") {
      const unit = facts.lines === 1 ? "line" : "lines"
      return [
        "Wrote lines past the bottom of the screen and scrolled up with the mouse wheel, matching the pictures against the same lines drawn fresh.",
        `We read back ${facts.lines} ${unit} of history; we didn't reach the end of the history.`,
      ]
    }
    if (facts.read === "warp-wheel-alt-screen") {
      const unit = facts.lines === 1 ? "line" : "lines"
      return [
        "Scrolled up with the mouse wheel to read the first screen's history, switched to the alternate screen and filled it past one screen, then switched back and scrolled up again.",
        facts.keptSeparate
          ? `The first screen came back unchanged, and we read back the same ${facts.lines} ${unit} of its history with none from the alternate screen; we didn't reach the end of the history.`
          : `Scrolling up after leaving the alternate screen showed ${facts.lines} ${unit} including lines written on the alternate screen, so it wasn't kept separate.`,
      ]
    }
    if (facts.read === "warp-wheel-erase") {
      const unit = facts.lines === 1 ? "line" : "lines"
      return [
        `Read back ${facts.lines} ${unit} of history with the mouse wheel, sent ESC [ 3 J, and tried the mouse wheel again.`,
        facts.erased
          ? "The visible screen stayed unchanged and the mouse wheel showed no older lines, so the history was erased."
          : `The mouse wheel still showed the same ${facts.lines} older ${unit}, so the history wasn't erased.`,
      ]
    }
    if (facts.read === "warp-wheel-erase-painted") {
      const unit = facts.lines === 1 ? "line" : "lines"
      return [
        `Read back ${facts.lines} ${unit} of history with the mouse wheel, sent ESC [ 3 J, and tried the mouse wheel again.`,
        "The older lines are gone, and the screen stays as it was. In the picture, lines above that are not from our test are painted over.",
      ]
    }
    if (facts.read === "animation-source-refusal") {
      return [
        "The still image showed, nothing moved across several turns, and asking for the second picture changed nothing either.",
        "This version's own code refuses the animation commands without sending an answer back.",
      ]
    }
    if (facts.read === "mux-animation-first-frame") {
      return [
        "Sent a two-frame animation and checked both timed playback and manual frame selection.",
        "The first image showed, and neither timed playback nor selecting the second frame changed it.",
      ]
    }
    if (facts.read === "osc9-progress-window") {
      return [
        "Compared pictures of the whole window at 37% and 73% progress, after clearing, and after a made-up command and a plain OSC 9 notice.",
        "At 37% and 73% the window looked different, 37% repeated the same way, clearing restored the window every time, and neither the made-up command nor the plain notice changed it.",
      ]
    }
    if (facts.read === "xtgetxres-not-set") {
      const countWord =
        ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight"][facts.names.length] ??
        String(facts.names.length)
      const list = facts.names.join(", ")
      const asked = facts.madeUp
        ? `Asked for ${countWord} xterm settings (${list}) and one made-up name (${facts.madeUp}).`
        : `Asked for ${countWord} xterm settings (${list}).`
      return [asked, "The terminal answered “not set” to every one."]
    }
    if (facts.read === "da3-replied-da1") {
      return [
        "Asked for the terminal's unit ID (ESC [ = c) ahead of a status check (ESC [ 5 n).",
        `It answered with its general ID (${formatControlBytes(facts.reply)}) instead of a unit ID.`,
      ]
    }
    if (facts.read === "cursor-hide") {
      return [
        `Compared the cell under the cursor (row ${facts.row}, column ${facts.col}) with the cursor shown, hidden with ESC [ ? 25 l, and shown again.`,
        "The cell changed while the cursor was hidden and matched the shown picture again once restored.",
      ]
    }
    if (facts.read === "silent-osc-screen") {
      const unit = facts.reports === 1 ? "report" : "reports"
      return [
        `Sent ${facts.reports} ${unit} and checked the cursor and the screen after each one.`,
        "Every report left the screen and the cursor unchanged, while a letter drawn to compare did change the screen.",
      ]
    }
    if (facts.read === "reflow-ok") {
      return [
        facts.sameLine
          ? `Made the window ${facts.toCols} columns wide and ${facts.fromCols} again, twice, and read the same long line each time.`
          : `Changed the window from ${facts.fromCols} to ${facts.toCols} columns and back, and compared the screen with the layout we expect.`,
        facts.sameLine
          ? "The line wrapped in the narrow window and was whole again in the wide one, both times."
          : "The lines rewrapped both when the window got narrower and when it got wider.",
      ]
    }
    if (facts.read === "held-accumulate") {
      return [
        "Wrote lines past the bottom of the screen and scrolled up, matching the picture against the same lines drawn fresh.",
        `Scrolling up showed ${facts.lines} written lines above the bottom.`,
      ]
    }
    if (facts.read === "held-total-lines") {
      const unit = facts.growth === 1 ? "line" : "lines"
      return [
        `Cleared the history, wrote ${facts.growth} ${unit} past the bottom of the screen, and scrolled to the top.`,
        `Scrolling to the top showed all ${facts.growth} extra ${unit} retained in the history.`,
      ]
    }
    if (facts.read === "held-alt-screen") {
      const unit = facts.lines === 1 ? "line" : "lines"
      return [
        "Wrote lines into the first screen's history, filled the second screen until lines left it, went back, and scrolled up.",
        facts.keptSeparate
          ? `The first screen came back unchanged and the history held only its own ${facts.lines} ${unit}.`
          : `Scrolling up showed ${facts.lines} ${unit}, and some of them were written on the second screen.`,
      ]
    }
    if (facts.read === "held-erase") {
      return [
        "Scrolled up to see the older lines, sent ESC [ 3 J, wrote one more line, and scrolled up again.",
        facts.erased
          ? "Only the line written after ESC [ 3 J was there, so the older lines were erased."
          : "Scrolling up still showed the older lines from before ESC [ 3 J.",
      ]
    }
    if (facts.read === "color-reset-pictures") {
      return [
        facts.madeUp
          ? "Compared pictures of the same cells before the color was set, with it set, after a made-up command, and after the reset."
          : "Compared pictures of the same cells before the color was set, with it set, and after the reset.",
        facts.back
          ? `The reset brought the first picture back${facts.madeUp ? "; the made-up command changed nothing" : ""}.`
          : "The new color was still there after the reset.",
      ]
    }
    if (facts.read === "wheel-erase") {
      return [
        "Turned the mouse wheel up before and after ESC [ 3 J.",
        "Before it the older lines came into view; after it the screen didn't move.",
      ]
    }
    if (facts.read === "counted-alt-screen") {
      return [
        "Counted the lines in the history, filled the second screen until lines left it, went back, and counted again.",
        facts.after === facts.before
          ? `The history held ${facts.before} lines before and after, so nothing from the second screen got in.`
          : `The history grew from ${facts.before} to ${facts.after} lines, so the second screen's lines are in it too.`,
      ]
    }
    if (facts.read === "held-osc720") {
      if (!facts.scrolled) {
        return [
          "Wrote lines past the bottom of the screen, sent OSC 720, and compared the view with scrolling up using the app's own scroll key.",
          "The view stayed at the bottom after OSC 720, while scrolling up with the key did show older lines.",
        ]
      }
      const unit = facts.lines === 1 ? "line" : "lines"
      return [
        "Wrote lines past the bottom of the screen, sent OSC 720, and matched the screen against the same lines drawn fresh.",
        `OSC 720 scrolled the view ${facts.lines} ${unit} up into the history.`,
      ]
    }
    if (facts.read === "mux-viewport-hold") {
      return [
        `Scrolled back with ${facts.scrollAction}, printed new lines, and compared the first visible line before and after.`,
        facts.held
          ? "The first visible line stayed in place for both ordinary and synchronized output."
          : facts.snapped
            ? `As soon as the new line arrived${facts.inSync ? " inside a synchronized update" : ""}, the view jumped to the bottom.`
            : `The view moved down one line with the new output${facts.inSync ? " inside a synchronized update" : ""} instead of staying in place.`,
      ]
    }
    if (facts.read === "basic-sync-output") {
      return [
        "Drew a colored cell without synchronized output and again with synchronized output turned on.",
        facts.held
          ? "The cell stayed hidden while the mode was on and appeared once it was turned off."
          : "The cell appeared while the mode was still on, just as without it.",
      ]
    }
    if (facts.read === "decsace-extents") {
      return [
        "Applied the same color change twice to two rows of text, once in rectangle mode (DECSACE 2) and once in normal mode (DECSACE 0).",
        "The two modes produced different pictures, and both changed the text from the plain starting screen.",
      ]
    }
    if (facts.read === "osc112-cursor-reset") {
      return [
        "Compared the cursor cell before changing its color, after a made-up command, after setting it with OSC 12, and after resetting it with OSC 112.",
        facts.restored
          ? "OSC 12 changed the cursor cell, OSC 112 restored the original picture, and the made-up command changed nothing."
          : "OSC 12 changed the cursor cell, but OSC 112 left the new color in place.",
      ]
    }
    if (facts.read === "osc22-pointer-pixels") {
      return [
        facts.away === "outside"
          ? "Took pictures with the mouse pointer over the window, outside it, after a made-up shape name, and after asking for “crosshair”."
          : "Took pictures with the mouse pointer over the window, hidden by a key press, after a made-up shape name, and after asking for “crosshair”.",
        "The pointer changed its shape for “crosshair”, and the made-up name changed nothing.",
      ]
    }
    if (facts.read === "decsclm-pace") {
      const times = facts.pairs.map((p) => `${p.on} ms on, ${p.off} ms off`).join("; ")
      return [
        "Scrolled 400 lines three times with mode 4 off and three times with it on, and timed each scroll.",
        `With the mode on, each scroll took at least twice as long and at least 20 ms longer (${times}).`,
      ]
    }
    if (facts.read === "decsclm-samples") {
      return [
        "Scrolled nine lines with mode 4 off and with mode 4 on, comparing where the marker landed against a paced scroll.",
        facts.smooth
          ? "With the mode on, the text moves one line at a time; with it off, the marker jumped straight to the end."
          : facts.answeredZero
            ? "With mode 4 on, the marker jumped straight to the end just as with it off. Asked about mode 4, the terminal answers 0: it doesn't know it."
            : "With mode 4 on, the marker jumped straight to the end just as with it off.",
      ]
    }
    if (facts.read === "mac-progress") {
      return [
        "Compared the whole window, side bar included, after each command, and asked cmux itself whether it had a progress.",
        "Nothing changed and it had none; cmux's own command for it, sent afterwards, did draw a bar in the side bar.",
      ]
    }
    if (facts.read === "mac-folder") {
      return [
        "Sent two folders, one after the other, and read which folder the app keeps for the window.",
        facts.followed
          ? "It was the folder we had just sent, both times; a made-up command changed nothing."
          : "It changed for neither, though the same reading showed another change in this run.",
      ]
    }
    if (facts.read === "mac-folder-tab") {
      return [
        "Opened a new tab before sending anything, after a made-up command, and after sending two folders with OSC 7, while our own program stayed in its start folder.",
        facts.followed
          ? "The new tabs opened in the two folders we sent; before and after the made-up command, they stayed in the start folder."
          : "Every new tab stayed in the start folder, even though new tabs otherwise open in the active tab's folder.",
      ]
    }
    if (facts.read === "editor-osc9") {
      return [
        "Sent one message with OSC 99, two with OSC 9 and one more with OSC 99, and compared pictures of the whole window.",
        "Only the two OSC 99 messages appeared.",
      ]
    }
    if (facts.read === "conhost-osc52-read") {
      return [
        "Put a made-up text on the clipboard and asked for it twice.",
        "Only the cursor question sent after each was answered, and the clipboard still held the text.",
      ]
    }
    if (facts.read === "win-osc8-link") {
      return [
        "Compared pictures of the same word underlined, plain, and as a link, with the pointer over it, and clicked the link with Ctrl held.",
        facts.opened
          ? "The link opened the hidden address."
          : "The link looked like plain text even on hover and nothing opened, while a link opened directly afterwards reached our test.",
      ]
    }
    if (facts.read === "mac-flash") {
      return [
        "Watched the whole window across three rounds of our own brief flash, a made-up command, and OSC 555.",
        facts.flashed
          ? "The window flashed and returned by itself after OSC 555 in all three rounds; the made-up command changed nothing."
          : "The window stayed unchanged after OSC 555 in all three rounds, while our own brief flash showed before and after every round.",
      ]
    }
    if (facts.read === "mac-smooth-scroll") {
      return [
        "Scrolled nine lines three times with mode 4 on and three times with it off, changing the order once, and watched where the lines were in between.",
        facts.smooth
          ? "With mode 4 on, the lines were caught moving in between every time; with it off, they jumped straight there."
          : facts.namedMode
            ? "The lines jumped straight to the new place every time, with mode 4 on just as with it off; the app names the mode when asked, but does nothing with it."
            : "The lines jumped straight to the new place every time, with mode 4 on just as with it off.",
      ]
    }
    if (facts.read === "mac-sync-output") {
      return [
        "Drew a colored block three times with synchronized output on and three times with it off, changing the order once, and checked when it appeared.",
        facts.held
          ? facts.selfReleaseMs !== undefined
            ? `The block stayed hidden while the mode was on and appeared once it was turned off, all three times; left open, the app lets go by itself after about ${facts.selfReleaseMs} ms.`
            : "The block stayed hidden while the mode was on and appeared once it was turned off, all three times."
          : "The block appeared right away while the mode was still on, all three times, just as without it.",
      ]
    }
    if (facts.read === "win-sync-output") {
      return [
        "Drew a colored block three times with synchronized output on and three times with it off, changing the order once, and took pictures of the window each time.",
        facts.held
          ? facts.selfReleaseMs !== undefined
            ? `The block stayed hidden while the mode was on and appeared once it was turned off, all three times; left open, the app lets go by itself after about ${facts.selfReleaseMs} ms.`
            : "The block stayed hidden while the mode was on and appeared once it was turned off, all three times."
          : "The output appears at once, although the program asked the terminal to hold it back.",
      ]
    }
    if (facts.read === "mac-sound") {
      return [
        "Asked macOS whether anything was playing after the app's bell, a made-up command, OSC 440 with two sound files, and the bell again.",
        facts.played
          ? "A sound played after OSC 440, as after both bells; the made-up command stayed silent."
          : "Both bells played, but OSC 440 stayed silent both times.",
      ]
    }
    if (facts.read === "selected-text") {
      const one = facts.marks === 1
      const known = facts.protocol === "633" ? `the same ${one ? "mark" : "marks"} as OSC 133` : "a mark it knows"
      return [
        `Put ${one ? "the mark" : `each of the ${facts.marks === 4 ? "four" : "three"} marks`} into two lines, triple-clicked the text after it, and copied the selection.`,
        facts.cut
          ? "Only the text after the mark was selected; with a made-up command, the text before it was too."
          : `The text before the mark was selected too; with ${known}, it wasn't.`,
      ]
    }
    if (facts.read === "herdr-resize-mark") {
      if (facts.mark === "A" || facts.mark === "P") {
        return [
          "Narrowed the window with the mark on two different lines and read the pane back.",
          facts.worked
            ? "When the window changes size, Herdr clears the prompt from the marked line down, so the shell can draw it again."
            : "When the window changes size, the prompt stays in place, though OSC 133;A clears it from the marked line down.",
        ]
      }
      if (facts.mark === "B") {
        return [
          "Put the mark after output and narrowed the window, twice.",
          facts.worked
            ? "B starts the input, so the text after it no longer counts as output, and the resize cleared it."
            : "The text after B still counted as output and stayed on resize, though OSC 133;B cleared it.",
        ]
      }
      if (facts.mark === "D") {
        return [
          "Put the mark after input and narrowed the window, twice.",
          facts.worked
            ? "D ends the input, so the text after it counts as output, and the resize kept it."
            : "The text after D still counted as input and was cleared on resize, though OSC 133;D kept it.",
        ]
      }
      if (facts.mark === "set-133") {
        const joinMarks = (marks: readonly string[]) =>
          marks.length <= 1 ? (marks[0] ?? "") : `${marks.slice(0, -1).join(", ")} and ${marks.at(-1)}`
        const byOutcome = (kind: HerdrResizeOutcome) =>
          (facts.setOutcomes ?? []).filter((entry) => entry.outcome === kind).map((entry) => entry.mark)
        const clauses: string[] = []
        const fromMark = byOutcome("cleared-from-mark")
        if (fromMark.length) clauses.push(`${joinMarks(fromMark)} cleared the prompt from the marked line down`)
        const clearedIn = byOutcome("cleared-input")
        if (clearedIn.length) {
          clauses.push(`${joinMarks(clearedIn)} cleared the text after ${clearedIn.length === 1 ? "it" : "them"}`)
        }
        const keptOut = byOutcome("kept-output")
        if (keptOut.length) {
          clauses.push(`${joinMarks(keptOut)} kept the text after ${keptOut.length === 1 ? "it" : "them"}`)
        }
        const summary =
          clauses.length <= 1 ? (clauses[0] ?? "") : `${clauses.slice(0, -1).join(", ")}, and ${clauses.at(-1)}`
        return [
          "Tested each of the four marks (A, B, C and D) by narrowing the window and reading the pane back.",
          `On resize, ${summary}.`,
        ]
      }
      return [
        "Tested three marks (A, C and D) by narrowing the window and reading the pane back.",
        "None of the three changed what stayed when the window changed size, though each OSC 133 counterpart did.",
      ]
    }
    if (facts.read === "prompt-set-needs-a") {
      return [
        `Tested the command that marks the start of a prompt (OSC ${facts.protocol};A) first, since the set cannot work without it.`,
        "The terminal doesn't take the command that marks the start of a prompt (A), and the set needs it.",
      ]
    }
    if (facts.read === "clipboard-kept") {
      return ["Read the clipboard after the command.", "It still held the text our test had put there before."]
    }
    if (facts.read === "console-trace" && facts.editor && facts.alacritty) {
      return [
        "Read Alacritty's own debug log, which we switched on for this run.",
        `It lists ${oscList(facts.editor)} as unhandled by its parser, just like a made-up command; the title command isn't listed.`,
      ]
    }
    if (facts.read === "console-trace" && facts.editor && facts.warp) {
      return [
        "Read Warp's own debug log, which we switched on for this run.",
        facts.csi
          ? `It lists ${oscList(facts.editor)} as unhandled, just like a made-up command; a known command isn't listed.`
          : `It lists ${oscList(facts.editor)} as unhandled, just like a made-up command; it does handle the mark that starts a prompt.`,
      ]
    }
    if (facts.read === "console-trace" && facts.editor) {
      return [
        facts.iterm2 ? "Read iTerm2's own debug log." : "Read the editor's own log of the commands it doesn't know.",
        `It lists ${oscList(facts.editor)} as ${facts.iterm2 ? "not supported" : "unknown"}, just like a made-up command; a command the app knows isn't listed.`,
      ]
    }
    if (facts.read === "mac-pointer") {
      return [
        `Asked macOS for the shape of the mouse pointer over the window after a made-up name, ${facts.both || !facts.changed ? "“crosshair” and “pointer”" : "“crosshair”"}, and the reset.`,
        facts.changed
          ? `${facts.both ? "Both names gave a new shape" : "The name “crosshair” gave a new shape"}, and ${facts.resetName ? `the name “${facts.resetName}”` : "the reset"} brought the first one back; the made-up name changed nothing.`
          : "It stayed the same each time, though it did change where the app itself uses another shape.",
      ]
    }
    if (facts.read === "own-trace" && facts.parser) {
      return [
        "Asked Ghostty's own parser, built from the same source, because the app drops unknown commands without a word.",
        `It doesn't recognize ${oscList(facts.bodies)}, just like a made-up command; it does recognize the title command.`,
      ]
    }
    if (facts.read === "own-trace") {
      return [
        "Built xterm from the same source with its trace option on, and read the log it writes then.",
        facts.noText
          ? `It drops ${oscList(facts.bodies)} for having no text, and calls its number an unrecognized code when it has some, just like a made-up command; it does recognize the title command.`
          : `It calls ${oscList(facts.bodies)} an unrecognized code, just like a made-up command; it does recognize the title command.`,
      ]
    }
    if (facts.read === "console-trace") {
      return [
        "Read the console's own report on each command it got.",
        `It reported ${facts.commands === 1 ? "this command" : `all ${facts.commands} commands of this test`} as not handled, like a made-up one, and a known command as handled.`,
      ]
    }
    if (facts.read === "cursor") {
      return [
        `Printed two letters, which moved the cursor to ${facts.control}; then sent each ${facts.command} form, ${plural(facts.reports, "report")} in all.`,
        facts.unchanged === facts.reports
          ? "Cursor-position replies showed all reports left the cursor in place."
          : `The cursor moved after ${facts.reports - facts.unchanged} of ${facts.reports} reports.`,
      ]
    }
    if (facts.read === "state" && facts.zones) {
      const missing = ["A", "B", "C", "D"].filter((mark) => !facts.zones!.includes(mark))
      return [
        "Read WezTerm's own record of which text is prompt, input or output, at two places on the screen.",
        facts.zones.length > 0 && missing.length > 0
          ? `It changed at the ${facts.zones.length === 1 ? "mark" : "marks"} ${facts.zones.length === 1 ? facts.zones[0] : listed(facts.zones)}, but not at ${missing.length === 1 ? missing[0] : listed(missing)}.`
          : facts.target === "expected"
            ? "It changed at the mark both times; a made-up mark changed nothing."
            : "The mark changed nothing either time; the mark for the output did.",
      ]
    }
    if (facts.read === "state") {
      return [
        `Read the ${facts.mux ? "multiplexer's" : "app's"} own record of the command before and after it.`,
        facts.target === "expected"
          ? "It changed to what the command sets."
          : `${facts.target === "unchanged" ? "It did not change" : "It changed, but not to what the command sets"}${
              facts.control === "worked" ? ", though a known command did change it." : "."
            }`,
      ]
    }
    return [
      "Read the app's own log of commands it does not handle.",
      `It ${facts.listed ? "listed" : "did not list"} OSC ${facts.code}${
        facts.controlListed ? ", and it also listed a made-up command we sent to compare." : "."
      }`,
    ]
  },
  notification: ({ text, delivered, deadlineMs, listed, forms }) => [
    forms
      ? `Sent a desktop notification in ${forms} forms, twice each, the first with the text ${quoted(text)}.`
      : `Sent a desktop notification with the text ${quoted(text)}.`,
    listed
      ? delivered
        ? `The app added it to its own list of notifications within ${deadlineMs} ms.`
        : `The app's own list of notifications didn't show ${forms ? "any of them" : "it"} within ${deadlineMs} ms.`
      : delivered
        ? `It reached the desktop within ${deadlineMs} ms.`
        : `No notification with that text reached the desktop within ${deadlineMs} ms.`,
  ],
  untestable: ({ sent, answered: replies, reasonCode, warpPromptLogged }, probeId) => {
    // The log shows the arrival alone; what Warp does with it is read in its source, and the card says so (@dev/43, a20f3793).
    if (warpPromptLogged)
      return [
        `Warp's own debug log shows that OSC 133;${probeId.slice(-1).toUpperCase()} arrived.`,
        "What Warp does with it we read in its newest public source code, which may not match this version exactly.",
      ]
    const why = reasonCode === undefined ? undefined : UNTESTABLE_REASON[reasonCode]
    if (reasonCode !== undefined && why === undefined) throw new Error(`no wording for reason code ${reasonCode}`)
    if (why) return [`Not run: ${why}.`]
    if (sent === 0) return ["We have no way to test this feature here, so nothing was sent."]
    return [
      `The test sent ${plural(sent, "sequence")} and got ${plural(replies, "reply", "replies")}.`,
      "That can't show whether the feature works here.",
    ]
  },
  "library-state": ({ state, clipboardHeld }) => [
    "block" in state ? "The library's state after the test is shown below." : `The library sent back ${words(state)}.`,
    ...(clipboardHeld
      ? ["Its clipboard then held the text we wrote with OSC 5522, and after a second write the new text."]
      : []),
  ],
  "reply-failure": ({ producer, attempts }) => {
    if (attempts.length === 0) {
      return [
        producer === "TTY"
          ? "No reply trace was recorded for this query."
          : "No library reply capture was recorded for this query.",
      ]
    }
    const clauses = attempts.map((attempt) => {
      const sent = words(attempt.sent)
      if (attempt.matchState === "matched") {
        return `sent ${sent} and got ${words(attempt.received)} (matched)`
      }
      if (attempt.matchState === "timeout") {
        const within = attempt.timeoutMs === null ? "before the timeout" : `within ${attempt.timeoutMs} ms`
        return "absent" in attempt.received
          ? `sent ${sent} and got no reply ${within}`
          : `sent ${sent} and got ${words(attempt.received)} before the ${attempt.timeoutMs ?? 0} ms timeout`
      }
      return "absent" in attempt.received
        ? `sent ${sent} and got no reply`
        : `sent ${sent} and got ${words(attempt.received)} (no match)`
    })
    return [`${producer === "headless" ? "The library test" : "The test"} ${clauses.join("; ")}.`]
  },
}

/** Word structured reply-failure fields through the evidence-message module (#37342). */
export function replyFailureSentence(featureId: string, replyFailure: ReplyFailureEvidence, runId = "live"): string {
  const stored: StoredEvidence = {
    runId,
    featureId,
    subjectKind: replyFailure.producer === "headless" ? "lib" : "term",
    os: null,
    status: "probe-invalid",
    frameKinds: [],
    writes: [],
    queries: [],
    exchangeExtra: {},
    assertions: [],
    replyFailure,
  }
  return evidenceSentences(featureId, evidenceFacts(stored)).join(" ")
}

/** "ESC ]633;A BEL, ESC ]633;C BEL and ESC ]633;D;0 BEL", or "ESC [2 * x" for CSI bodies ("CSI 2 * x"). */
function oscList(bodies: readonly string[]): string {
  const commands = bodies.map((body) => (body.startsWith("CSI ") ? `ESC [${body.slice(4)}` : `ESC ]${body} BEL`))
  return commands.length < 2 ? commands.join("") : listed(commands)
}

/** Word one result's evidence: one or two sentences, or a build error naming the probe and the kind. */
export function evidenceSentences(probeId: string, facts: EvidenceFacts): string[] {
  if (!(EVIDENCE_KINDS as readonly string[]).includes(facts.kind)) {
    throw new Error(`evidence for ${probeId} (kind ${String(facts.kind)}): unknown evidence kind`)
  }
  let sentences: string[]
  try {
    sentences = (TEMPLATES[facts.kind] as Template<EvidenceKind>)(facts as never, probeId)
  } catch (error) {
    throw new Error(`evidence for ${probeId} (kind ${facts.kind}): ${(error as Error).message}`)
  }
  if (sentences.length < 1 || sentences.length > 2 || sentences.some((s) => !/^[A-Z].*[.]$/s.test(s))) {
    throw new Error(`evidence for ${probeId} (kind ${facts.kind}): template returned ${JSON.stringify(sentences)}`)
  }
  return sentences
}
