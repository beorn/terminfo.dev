/**
 * Context supplements (issue 33119, @cto f7b7afb2): a second launch of a context's own terminal that may answer only
 * the feature ids it declares. A supplement is never a context. The collection keeps it on the default row, and the
 * one selection (selected-results.ts) reads it only for its declared ids: into the default context's open cell, or as
 * a note beside a decided one (notesDecided and notesOnly below). Every context key and every other cell stay as
 * they are.
 *
 * A placed run names its supplement by exactly one recorded field (#33151, @cto 4a546051): `subject.permissions` for
 * a permission (clipboard read allowed), or `subject.config` for a documented user option of a multiplexer (Screen's
 * `truecolor on`). A configuration is never recorded as a permission.
 */

import { MUX_OUTER_LOG_ROWS, MUX_OUTER_ROWS, type ProbeSubject } from "@terminfo/probe-defs"
import type { LoadedRun } from "@terminfo/run-parser"
import {
  CLIPBOARD_READ_ALLOWED_KEY,
  READ_ALLOWED_NOT_IN_FORCE,
  parseAlacrittyReadAllowedConfig,
  parseXtermReadAllowedReply,
  verifyReadAllowedInForce,
  type AlacrittyReadAllowedReadback,
  type ClipboardReadAllowedReadback,
  type XtermReadAllowedReadback,
} from "../../packages/terminfo.dev/src/clipboard-config.ts"
import {
  SCREEN_ALTSCREEN_TRUECOLOR_CONFIG,
  SCREEN_TRUECOLOR_CONFIG,
  TMUX_SET_TITLES_CONFIG,
  ZELLIJ_CLIPBOARD_READ_CONFIG,
} from "../../packages/terminfo.dev/src/disposable-receipt.ts"

export {
  CLIPBOARD_READ_ALLOWED_KEY,
  parseAlacrittyReadAllowedConfig,
  parseXtermReadAllowedReply,
  verifyReadAllowedInForce,
  type AlacrittyReadAllowedReadback,
  type ClipboardReadAllowedReadback,
  type XtermReadAllowedReadback,
}

/**
 * The config a default mux run records: the launcher's `--arg muxConfig` (scripts/linux-container-run.sh). The
 * launcher test keeps the two equal. A mux run with any other config is a declared supplement or is refused.
 */
export const MUX_DEFAULT_CONFIG = "/out/mux-empty.conf"
/** The config a Screen `--mux-profile truecolor` run records; its one home is the receipt check that verifies it. */
export { SCREEN_TRUECOLOR_CONFIG }
/** The config a Screen `--mux-profile altscreen-truecolor` run records; same home. */
export { SCREEN_ALTSCREEN_TRUECOLOR_CONFIG }
/** The config a tmux `--mux-profile set-titles` run records; its one home is the receipt check that verifies it. */
export { TMUX_SET_TITLES_CONFIG }
/** The config a Zellij `--mux-profile clipboard-read` run records; same home. */
export { ZELLIJ_CLIPBOARD_READ_CONFIG }

export interface ContextSupplement {
  /** The supplement's name in the pass, its output directory and its cell marker. */
  readonly name: string
  /** Launcher flags that replace the default row's `--clipboard-profile default` pair. */
  readonly launcherArgs: readonly string[]
  /** The only feature ids this supplement may answer; the run measures exactly these. */
  readonly featureIds: readonly string[]
  /**
   * The words of this supplement's line beside a default result it noted: "Supported <qualifier>"
   * (secondProfileNote in non-default-setting.ts). A cell it filled carries the marker too: its pill reads plain, and
   * where the result is not Supported its card says "Tested <qualifier>." (testedWithSentence). The words name the
   * setting and never the program, whose page they stand on.
   */
  readonly qualifier: string
  /**
   * Per row, the one setting that turns this very feature on, where the launch switches on several (@cto 068cd4a9 point
   * 3): Screen's 24-bit color doesn't need altscreen, and "with altscreen on and truecolor on" read as if it did (#45888).
   */
  readonly rowQualifiers?: Readonly<Record<string, string>>
  /**
   * Per App id, the qualifier in that terminal's own words, where the general one would mislead (#44175 row 8):
   * xterm's allow launch turns writing on as well as reading, and Alacritty's line names its one setting.
   */
  readonly qualifiers?: Readonly<Record<string, string>>
  /** Per App id, the subject.permissions the launcher records for this supplement; it identifies a placed run. */
  readonly permissions?: Readonly<Record<string, string>>
  /** Per mux id, the subject.config the launcher records for this supplement; it identifies a placed run. */
  readonly config?: Readonly<Record<string, string>>
  /**
   * May add a note-only marker to a decided default cell (#33151, @cto a2cb755c): the cell's status, reason and tests
   * are never touched, and an open default cell it fills. Without it, and without notesOnly for the id, a decided
   * default cell is never touched. A list notes only the ids it names.
   */
  readonly notesDecided?: true | readonly string[]
  /**
   * Declared ids this supplement only ever notes (#44175 row 8): beside a decided default cell it adds its line, and
   * an open default cell stays open, with no line (@cpo/term 3b5afe1a). For an answer the launch's own setting
   * produces, which says nothing about the terminal as shipped: filling would publish it as the default's.
   */
  readonly notesOnly?: readonly string[]
  /**
   * Per declared id, the only context ids this supplement speaks for (#44175 row 8). An id absent here is answered on
   * every context the supplement runs on. For an id the launch's setting changes on some terminals only: where it
   * changes nothing, the launch's answer is a second reading of the default's and gets no line.
   */
  readonly onlyOn?: Readonly<Record<string, readonly string[]>>
  /**
   * May replace a default cell that reads Untestable (#32593, @cto 2026-11-12 (a)): the default config could not
   * decide the row at all, and this one can. With the id in notesOnly the cell gets neither the fill nor the note.
   * Without it an Untestable default is treated like any decided cell.
   */
  readonly replacesUntestable?: true
  /**
   * App ids whose pinned version ignores an unknown setting without a word (@cto f7b7afb2). For these, a reply proves
   * the setting in force; no reply leaves the default cell open with `notInForce` as its reason.
   */
  readonly silentIgnore: readonly string[]
  readonly notInForce: string
  /**
   * Per App id, what the terminal does by default, as declared from its pinned version. Declared, never measured.
   * An App without one has no setting this supplement changes (WezTerm has none for clipboard reading), so a card
   * there never says "Tested <qualifier>.".
   */
  readonly declaredDefaults: Readonly<Record<string, string>>
  /**
   * Per App id, the app's own setting that turns the feature on where it is off by default, in the words of its
   * configuration file, and the version it was read from. Declared, never measured: a context measured only at
   * defaults shows it beside its refusal, and only at that version.
   */
  readonly turnsOn?: Readonly<Record<string, { readonly version: string; readonly setting: string }>>
}

const allowed = "clipboard: read=allow,write=allow"
// With the quotes its configuration file needs; without them Alacritty refuses the file.
const ALACRITTY_READ_SETTING = 'terminal.osc52 = "CopyPaste"'

/**
 * The allow launch also answers the write row, as a note only and for xterm alone (#44175 row 8, @cpo/term 825a7fff):
 * xterm's allow resource takes SetSelection off the disallowed list together with GetSelection, so under it copy
 * works too, while the default launch's "no" stays the result a reader gets as shipped. On the other four the write
 * this test sends (OSC 52 to the clipboard) is allowed as shipped under either launch: their allow setting is about
 * reading (WezTerm's passes none at all; Kitty's also drops writing to the primary selection, which the test never
 * uses). A line there would put a difference between two readings of one write setting down to a read setting.
 */
export const READ_ALLOWED: ContextSupplement = {
  name: "read-allowed",
  launcherArgs: ["--clipboard-profile", "allow"],
  featureIds: [
    "extensions.osc52-read",
    "extensions.osc52-clipboard",
    "extensions.osc52-write",
    "extensions.osc5522-clipboard",
  ],
  // Where the default launch was refused the read, this launch's yes stands beside that no (#44175). The sum row
  // is graded from its parts and takes its line from them too: profileNoteOf in off-by-default.ts (#45888). That one
  // reads "noted" only: a second clipboard profile here has to teach it a half that is Supported through a setting.
  notesDecided: ["extensions.osc52-read", "extensions.osc5522-clipboard"],
  notesOnly: ["extensions.osc52-write"],
  onlyOn: { "extensions.osc52-write": ["xterm"] },
  qualifier: "with clipboard read allowed",
  qualifiers: {
    alacritty: `with clipboard read allowed (${ALACRITTY_READ_SETTING})`,
    xterm: "with clipboard access allowed (GetSelection and SetSelection taken out of XTerm*disallowedWindowOps)",
  },
  permissions: {
    kitty: allowed,
    ghostty: allowed,
    alacritty: allowed,
    xterm: allowed,
    wezterm: "clipboard: read=no-setting,write=allow",
  },
  silentIgnore: ["alacritty", "xterm"],
  notInForce: READ_ALLOWED_NOT_IN_FORCE,
  declaredDefaults: {
    kitty: "by default: asks first (kitty clipboard_control default, 0.49.2)",
    ghostty: "by default: asks first (ghostty clipboard-read = ask, 1.4.0)",
    alacritty: "by default: read off (alacritty terminal.osc52 = OnlyCopy, 0.17.0)",
    xterm: "by default: read off and write off (xterm disallowedWindowOps has GetSelection and SetSelection, 414)",
  },
  // The allow launch applies this same setting (CLIPBOARD_ALLOW_ARGS); derived-cells.test.ts keeps the two equal.
  turnsOn: { alacritty: { version: "0.17.0", setting: ALACRITTY_READ_SETTING } },
}

/** The three 24-bit colour rows, and with them the five alternate-screen rows: what Screen's two profiles answer. */
const TRUECOLOR_IDS = ["sgr.fg.truecolor", "sgr.bg.truecolor", "extensions.truecolor"] as const
const ALTSCREEN_TRUECOLOR_IDS = [
  ...TRUECOLOR_IDS,
  "modes.alt-screen.enter",
  "modes.alt-screen.exit",
  "modes.altscreen-1047",
  "modes.altscreen-47",
  "scrollback.alt-screen",
] as const

/**
 * Screen with its documented `truecolor on` option (#33151, @cto 918fccd1 rule 2): GNU Screen 5.0.2 emits 24-bit colour
 * only with it on (display.c:1349, :1386; screen.c:144; doc/screen.1:3572-3582). The base run stays the default
 * configuration; this run only notes the decided truecolour rows. Until #44175 row 8 it could fill an open one, and
 * Screen's 24-bit colour then read plain Supported whenever the paired default run could not decide.
 * The colour-stack rows are not here: they decide from OSC 10 replies, not 38;2 output.
 *
 * No longer collected (#44175 row 8): ALTSCREEN_TRUECOLOR_ON answers these three rows too. It stays declared so the
 * runs stored under it keep their name and their words.
 */
export const TRUECOLOR_ON: ContextSupplement = {
  name: "truecolor-on",
  launcherArgs: ["--clipboard-profile", "default", "--mux-profile", "truecolor"],
  featureIds: TRUECOLOR_IDS,
  qualifier: "with truecolor on",
  config: { screen: SCREEN_TRUECOLOR_CONFIG },
  notesOnly: TRUECOLOR_IDS,
  silentIgnore: [],
  notInForce: "truecolor on by config, not proved in force",
  declaredDefaults: { screen: "by default: truecolor off (screen truecolor default off, 5.0.2)" },
}

/**
 * Screen with both documented options it ships off (#44175 row 8, @cpo/term fff8c662, @cto ef86f327): `truecolor on`
 * as above, and `altscreen on`, without which Screen ignores the alternate-screen modes (manual, altscreen: "If set to
 * on, "alternate screen" support is enabled in virtual terminals, just like in xterm. Initial setting is `off'.").
 * One launch answers the three colour rows and the five alternate-screen rows. Every one of them keeps the default
 * launch's result as its main result: this run only adds its line beside a decided one, the Untestable exit row
 * included, and never fills one the default launch left open.
 * modes.reverse-video and modes.deccolm are not here: they need termcapinfo lines, a different thing to measure.
 */
export const ALTSCREEN_TRUECOLOR_ON: ContextSupplement = {
  name: "altscreen-truecolor-on",
  launcherArgs: ["--clipboard-profile", "default", "--mux-profile", "altscreen-truecolor"],
  featureIds: ALTSCREEN_TRUECOLOR_IDS,
  qualifier: "with altscreen on and truecolor on",
  rowQualifiers: Object.fromEntries(
    ALTSCREEN_TRUECOLOR_IDS.map((id) => [
      id,
      (TRUECOLOR_IDS as readonly string[]).includes(id) ? "with truecolor on" : "with altscreen on",
    ]),
  ),
  config: { screen: SCREEN_ALTSCREEN_TRUECOLOR_CONFIG },
  notesOnly: ALTSCREEN_TRUECOLOR_IDS,
  silentIgnore: [],
  notInForce: "altscreen on and truecolor on by config, not proved in force",
  declaredDefaults: { screen: "by default: altscreen off and truecolor off (screen defaults, 5.0.3)" },
}

/**
 * tmux with its documented `set-titles on` option (#32593, @cto 33919). tmux forwards a pane's title to the outer
 * terminal only with it on (off by default in 3.8), and the OSC 22 mux arm needs that forwarding control to decide
 * whether tmux forwarded the target. The default tmux context keeps its empty config and reads the row as untestable
 * there; this run is the one that can decide it, and a decided row belongs to "tmux with set-titles on", never plain
 * tmux. Set-titles and its title string only: no passthrough option, which would measure a different thing.
 *
 * The rows read from the outer terminal's command record (MUX_OUTER_ROWS: the Kitty graphics query, OSC 701, 702, 776
 * and 7770) wait for the same title control, so this run decides them too (#44175 row 15, @cpo/term 25fbddeb). Under
 * the default config they stay open for want of a printed control, or read Untestable. The checksum request (DECRQCRA)
 * is read from the bytes the outer terminal received, behind the same title (#34529, runs 256 and 257).
 */
export const SET_TITLES_ON: ContextSupplement = {
  name: "set-titles-on",
  launcherArgs: ["--clipboard-profile", "default", "--mux-profile", "set-titles"],
  featureIds: [
    "extensions.osc22-pointer",
    "editing.decrqcra",
    "extensions.osc633-e",
    "modes.decsclm",
    "extensions.osc1-icon",
    "extensions.osc117-reset-highlight-bg",
    "extensions.osc119-reset-highlight-fg",
    "extensions.kitty-graphics.transmit",
    ...Object.keys(MUX_OUTER_ROWS),
    ...Object.keys(MUX_OUTER_LOG_ROWS),
  ],
  qualifier: "with set-titles on",
  config: { tmux: TMUX_SET_TITLES_CONFIG },
  notesDecided: true,
  replacesUntestable: true,
  silentIgnore: [],
  notInForce: "set-titles on by config, not proved in force",
  declaredDefaults: { tmux: "by default: set-titles off (tmux 3.8 default)" },
}

/**
 * Zellij and Herdr as delivered, running inside an outer Kitty launched with `--clipboard-profile allow` (#34529).
 * Neither multiplexer changes any setting of its own (`declaredDefaults: {}`): the outer terminal allows reading so
 * Kitty's ask-first prompt doesn't block the probe, and Piece 91's card wording states that the terminal around it
 * has to allow reading.
 */
export const MUX_OUTER_READ_ALLOWED: ContextSupplement = {
  name: "outer-read-allowed",
  launcherArgs: ["--clipboard-profile", "allow"],
  featureIds: ["extensions.osc52-read", "extensions.osc52-clipboard"],
  qualifier: "with the outer terminal allowing clipboard reads",
  permissions: {
    zellij: allowed,
    herdr: allowed,
  },
  silentIgnore: [],
  notInForce: READ_ALLOWED_NOT_IN_FORCE,
  declaredDefaults: {},
}

/**
 * Zellij with its documented `dangerously_enable_paste_buffer_read true` option (#34529): off by default in 0.46.1.
 * Note only beside a decided default cell; never fills an open row. Runs under Kitty allow record both this config
 * and outer permissions, and `supplementOf` lets the mux's own config win over permissions.
 */
export const ZELLIJ_CLIPBOARD_READ_ON: ContextSupplement = {
  name: "clipboard-read-on",
  launcherArgs: ["--clipboard-profile", "allow", "--mux-profile", "clipboard-read"],
  featureIds: ["extensions.osc52-read"],
  qualifier: "with dangerously_enable_paste_buffer_read true",
  config: { zellij: ZELLIJ_CLIPBOARD_READ_CONFIG },
  notesOnly: ["extensions.osc52-read"],
  silentIgnore: [],
  notInForce: "dangerously_enable_paste_buffer_read true by config, not proved in force",
  declaredDefaults: { zellij: "by default: dangerously_enable_paste_buffer_read false (zellij default, 0.46.1)" },
}

/**
 * Declared supplements the collection no longer runs, by context id: a stored run under one keeps its name and its
 * words. Per id, the newest paired run that attempted it speaks (applySupplements), so a newer run of the collected
 * profile takes the line over, also when its own answer is undecided and the line then goes.
 */
const RETAINED_SUPPLEMENTS: Readonly<Record<string, readonly ContextSupplement[]>> = { screen: [TRUECOLOR_ON] }

/** The supplements each Linux row runs after its default launch, by context id: Apps and mux rows. */
export const LINUX_SUPPLEMENTS: Readonly<Record<string, readonly ContextSupplement[]>> = {
  kitty: [READ_ALLOWED],
  ghostty: [READ_ALLOWED],
  alacritty: [READ_ALLOWED],
  xterm: [READ_ALLOWED],
  wezterm: [READ_ALLOWED],
  screen: [ALTSCREEN_TRUECOLOR_ON],
  tmux: [SET_TITLES_ON],
  zellij: [ZELLIJ_CLIPBOARD_READ_ON, MUX_OUTER_READ_ALLOWED],
  herdr: [MUX_OUTER_READ_ALLOWED],
}

/** Each supplement is named by exactly one recorded field; both or neither is refused when this module loads. */
export function checkSupplement(supplement: ContextSupplement): void {
  if ((supplement.permissions === undefined) === (supplement.config === undefined)) {
    throw new Error(
      `Context supplement ${supplement.name} must declare exactly one of permissions or config; it declares ${
        supplement.permissions === undefined ? "neither" : "both"
      }`,
    )
  }
  if (supplement.replacesUntestable && !supplement.notesDecided) {
    throw new Error(`Context supplement ${supplement.name}: replacesUntestable needs notesDecided`)
  }
}
for (const supplement of new Set(
  [LINUX_SUPPLEMENTS, RETAINED_SUPPLEMENTS].flatMap((byId) => Object.values(byId).flat()),
)) {
  checkSupplement(supplement)
}

/**
 * The declared supplement a placed run belongs to, from its id and the one field its supplement declares: an App's
 * recorded permissions, or a mux's recorded config. Undefined otherwise.
 */
export function supplementOf(subject: {
  kind: string
  id: string
  os: string | null
  config: string | null
  permissions: string | null
}): ContextSupplement | undefined {
  if ((subject.kind !== "term" && subject.kind !== "mux") || subject.os !== "linux") return undefined
  const declared = [...(LINUX_SUPPLEMENTS[subject.id] ?? []), ...(RETAINED_SUPPLEMENTS[subject.id] ?? [])]
  if (subject.kind === "term") {
    return declared.find(
      (supplement) => subject.permissions !== null && supplement.permissions?.[subject.id] === subject.permissions,
    )
  }
  // A mux's own non-default config wins over outer-terminal permissions when a run records both (e.g. Zellij
  // clipboard-read under Kitty allow).
  const byConfig = declared.find(
    (supplement) =>
      subject.config !== null &&
      (supplement.config?.[subject.id] === subject.config ||
        // Retained set-titles runs predate focus qualification; their original label still identifies
        // the same OSC22 supplement. This does not claim focus-events was enabled in those runs.
        (subject.id === "tmux" &&
          supplement === SET_TITLES_ON &&
          subject.config === 'tmux: set-titles on; set-titles-string "#T"')),
  )
  if (byConfig) return byConfig
  if (subject.config === MUX_DEFAULT_CONFIG && subject.permissions !== null) {
    return declared.find((supplement) => supplement.permissions?.[subject.id] === subject.permissions)
  }
  return undefined
}

/**
 * A default context run of the same physical terminal: same kind, id, os, host and mux, with no permissions, not a
 * declared supplement, and for a mux the default config of its recorded regime (#33151, @cto 4a546051). The one matcher: the
 * selection joins a supplement to its default with it, and placement refuses a supplement without one (33550).
 */
export function isDefaultOf(candidate: ProbeSubject, supplement: ProbeSubject): boolean {
  // Historical and focus-enabled runs are different contexts. A supplement keeps its recorded regime.
  const defaultConfig =
    supplement.id === "tmux" &&
    (supplement.config === "tmux: focus-events on" || supplement.config === TMUX_SET_TITLES_CONFIG)
      ? "tmux: focus-events on"
      : MUX_DEFAULT_CONFIG
  return (
    candidate.permissions === null &&
    supplementOf(candidate) === undefined &&
    (candidate.kind !== "mux" || candidate.config === defaultConfig) &&
    candidate.kind === supplement.kind &&
    candidate.id === supplement.id &&
    candidate.version === supplement.version &&
    candidate.os === supplement.os &&
    candidate.osVersion === supplement.osVersion &&
    candidate.outerTerminal === supplement.outerTerminal &&
    candidate.mux === supplement.mux
  )
}

type PlacedFacts = Pick<LoadedRun, "subject" | "sourceRevision" | "probeHash">

/**
 * True when a default run and supplement belong to the same collection pass (same source revision and suite;
 * #33550, @cto 2c2f2394, @cto 336112d9). One predicate feeds both placement refusal and projection pairing.
 */
export function isSameSupplementPass(
  candidate: Pick<LoadedRun, "sourceRevision" | "probeHash">,
  supplement: Pick<LoadedRun, "sourceRevision" | "probeHash">,
): boolean {
  return candidate.sourceRevision === supplement.sourceRevision && candidate.probeHash === supplement.probeHash
}

/**
 * Why a supplement run may not be placed yet (33550, @cto 2c2f2394). The selection joins a supplement only to a default
 * run already in the corpus, and with none it fills nothing and only logs, so the default is placed first: with or
 * after it, never before, from the same source revision and suite (the same pass). Undefined when the run is no
 * supplement or its default is stored.
 */
export function supplementPlacementRefusal(
  run: PlacedFacts & Pick<LoadedRun, "runId">,
  stored: readonly PlacedFacts[],
): string | undefined {
  const supplement = supplementOf(run.subject)
  if (supplement === undefined) return undefined
  const defaults = stored.filter((candidate) => isDefaultOf(candidate.subject, run.subject))
  if (defaults.some((candidate) => isSameSupplementPass(candidate, run))) return undefined
  const { kind, id, os, osVersion } = run.subject
  return (
    `supplement-default-missing: ${supplement.name} supplement run ${run.runId} needs its default ` +
    `${kind}:${id} ${os ?? "unknown"} ${osVersion ?? "unknown"} run from source ${run.sourceRevision ?? "none"} and ` +
    `suite ${run.probeHash ?? "none"} placed first; the corpus holds ${defaults.length} default run(s) of this ` +
    `terminal, none from that source and suite. Place the default run of the same pass, then this one.`
  )
}
