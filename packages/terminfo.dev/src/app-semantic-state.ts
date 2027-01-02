import {
  existsSync,
  mkdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs"
import { basename, dirname, isAbsolute, join } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { execFileSync } from "node:child_process"
import { createHash, randomUUID } from "node:crypto"
import { readCallLog } from "viprobe"
import { ANSI_REGEX } from "@silvery/ansi"
import {
  MUX_ALT_SCROLL_ROW,
  MUX_BACKGROUND_ROW,
  MUX_CHECKSUM_MADE_UP,
  MUX_CHECKSUM_ROW,
  MUX_CLIPBOARD_READ_ROW,
  MUX_COLOR_STACK_ROWS,
  MUX_CURSOR_COLOR_ROW,
  MUX_FOCUS_ROW,
  MUX_OSC633E_ROW,
  SCREEN_KITTY_LOG_ROWS,
  MUX_CONTROLLED_KITTY_LOG_ROWS,
  MUX_OSC720_ROW,
  MUX_OUTER_LOG_ROWS,
  MUX_SMOOTH_SCROLL_ROW,
  MUX_SCREEN_SYNC_OUTPUT_ROW,
  MUX_SCREEN_COLOR_SCHEME_ROW,
  MUX_OUTER_UNDERLINE_COLOUR_ROWS,
  MUX_PRINTED_CONTROL_WRITE,
  MUX_TITLE_CONTROL_WRITE,
  MUX_TITLE_ROWS,
  MUX_TITLE_STEPS,
  REVIEWED_TERMINAL_APP_VERSIONS,
  muxTitleStepName,
  settledTitle,
  sgrProbes,
  type AppSemanticReading,
  type LinuxMuxAttachmentProof,
  type MuxOuterRow,
  type MuxTitleStep,
  type ProbeSubject,
  type TermProbeSource,
} from "@terminfo/probe-defs"
import { kittyAncestor, type LiveExecutable } from "./linux-capture.ts"
import type { ClipboardAdapter } from "./linux-clipboard.ts"
import { MUX_PROFILE_CONFIG_FILES } from "./disposable-receipt.ts"
import { readWindowsWezTermRows } from "./windows-wezterm-text.ts"
import type { ITermPromptRead, ITermPromptSession } from "./iterm2-protocol.ts"
import { retain as retainCaptureArtifact } from "./capture-core.ts"
import { CMUX_SHELL_MARK_FEATURES } from "./ghostty-shell-marks.ts"
import { WEZTERM_LINUX_SEMANTIC_BUILDS } from "./wezterm-linux-reviewed.ts"
import {
  WEZTERM_ZONES_FEATURES,
  WEZTERM_ZONES_VERSION,
  createFileWezTermZonesClient,
  readWezTermZones,
  verifyWezTermZonesConfig,
  type WezTermZonesFeature,
} from "./wezterm-zones.ts"

// A row matches one exact App/mux version. Its `reason` decides a place only with `reviewed`.
// This is also the collector-side home for the owned semantic reader's App selection.
const promptFeatures = [
  "extensions.osc133-a",
  "extensions.osc133-b",
  "extensions.osc133-c",
  "extensions.osc133-d",
  "extensions.osc133-p",
  "extensions.semantic-prompts",
  "extensions.osc633-a",
  "extensions.osc633-b",
  "extensions.osc633-c",
  "extensions.osc633-d",
  "extensions.osc633-e",
  "extensions.osc633-p",
  "extensions.osc-633-vscode",
] as const

const OSC3008_CONTEXT_ID = "terminfo-probe"

type AppSemanticCapability = {
  kind: string
  id: string
  version: string
  os: string
  featureId: string
  reason?: string
  /** The review behind `reason`: its date and the exact build it examined. Reading the source alone is none. */
  reviewed?: { on: string; build: string }
  pending?: string
  requiresMissingSessionBus?: true
  outerCommands?: true
  reader?: "grid" | "cycle" | "cwd" | "report" | "osc8" | "kitty-prompt" | "kitty-cwd" | "wezterm-zones"
  command?: { code: string; body: string }
  reportControls?: {
    sentinel: { code: string; body: string; line: string }
    handled: { code: string; body: string; line: string }
    targetLine: string
  }
}

/**
 * Two Apps log every OSC they have no handler for. This is that line for a command, and the words it starts with.
 * WezTerm: term/src/terminalstate/performer.rs:776-785, the parameters joined by spaces. Alacritty 0.17.0: its parser,
 * vte 0.15.0 ansi.rs:1332-1341, each parameter in brackets and each character quoted. Both launches turn the log on.
 */
const unhandledOscLog: Readonly<Record<string, { start: string; line: (body: string) => string }>> = {
  wezterm: { start: "Unhandled OSC  ", line: (body) => `Unhandled OSC  ${body.replaceAll(";", " ")}` },
  alacritty: {
    start: "[unhandled osc_dispatch]: ",
    line: (body) => {
      const parameters = body.split(";").map((part) => `[${[...part].map((letter) => `'${letter}'`).join("")}],`)
      return `[unhandled osc_dispatch]: [${parameters.join("")}] at line 1341`
    },
  },
}

/** How each App with a reader on Linux says its version. */
const linuxVersionLine: Readonly<Record<string, RegExp>> = {
  kitty: /^kitty (\S+) created by /m,
  ghostty: /^Ghostty (\S+)/m,
  wezterm: /^wezterm (\S+)/m,
  alacritty: /^alacritty (\S+)/m,
}

// 34841: the reachable reads of Terminal.app 2.15 on macOS 26.6.2, each exercised on an owned Mac on 2026-11-18.
const TERMINAL_APP_215_INVENTORY =
  "Exercised on Terminal.app 2.15 (bundle CDHash arm64 113489a0, x86_64 df446fa4) on macOS 26.6.2 build 25G83 at shipped settings, owned Mac, 2026-11-18: screen text through the scripting dictionary's contents and history; window pixels with View > Show Marks; Terminal's own line marks and Edit > Navigate > Select to Previous Mark, whose control (a keyboard prompt auto-mark) stops the selection, while after the emitted sequences the selection ran to the first line, so none left a navigable mark (this says nothing about hidden protocol state) - and the mark store is set by keyboard prompt marking with no protocol-created control, so it cannot decide this row; the accessibility tree of the window, walked completely (elements_complete true, 11 elements, every attribute, parameterized attribute and action listed), whose text area offers only AXValue screen text, selection ranges, line geometry and AXStringForRange plain text, with no attributed-string, style or mark attribute, and whose window AXDocument carries the working directory as a full file URL that follows OSC 7; the scripting dictionary (Terminal.sdef SHA256 efc515ec), whose tab properties are contents, history, processes, busy, tty and titles; and the window title and proxy icon, which show the AXDocument folder name."

/**
 * The exact Linux builds of tmux and xterm whose source was read at every place the rows below cite (WezTerm's are in
 * wezterm-linux-reviewed.ts). A new version has no rule until the same places are read in its own source, and a test
 * whose behaviour changed stays out for it (#44173).
 */
const TMUX_LINUX_BUILDS = [
  { version: "3.8", sha256: "e79c699c7e949dccd0a4a125e17b8d1261e311b16979dbc8eb34542f3966d82e" },
  // 3.8 to 3.8a: input.c, cmd-capture-pane.c and format.c are byte-identical. What tmux sends to the outer terminal
  // changes only where that terminal's terminfo entry has `ncv` (tty.c:2651-2675); Kitty's, read here, has none.
  { version: "3.8a", sha256: "fabf29af2d69e2760f3d07aed912f281907290a25ec4459e31e4b8cff154d0c9" },
] as const

/**
 * Lines in each version's own source: the OSC list in ctlseqs.txt, and in misc.c the OSC codes, all of do_osc and its
 * unnamed default arm; `colours` is the colour codes in ptyx.h.
 */
export const XTERM_LINUX_BUILDS = [
  {
    version: "412",
    sha256: "b48bc780",
    ctlseqs: 2008,
    codes: "3480-3502",
    dispatch: "3988-4360",
    unknown: 4353,
    colours: 1017,
  },
  // 412 to 414: do_osc only treats bytes outside printable ASCII differently; its codes and its default arm are the
  // same. The code that draws the OSC 22 pointer is unchanged (misc.c:836-1060).
  {
    version: "414",
    sha256: "1c51b31f",
    ctlseqs: 2029,
    codes: "3496-3518",
    dispatch: "4016-4392",
    unknown: 4387,
    colours: 1019,
  },
] as const

/**
 * #34529 Piece 54: xterm 414 measures these 22 OSC rows via its `--enable-trace` control build instead of declaring
 * them "Untestable (no way)". xterm 412 keeps its reviewed declarations intact.
 */
const XTERM_LINUX_412_ONLY = XTERM_LINUX_BUILDS.filter(({ version }) => version === "412")

export const declarations: readonly AppSemanticCapability[] = [
  // CTO316a2912: this Mac apparatus cannot observe these rows; no capability verdict.
  ...[
    ...promptFeatures,
    "extensions.osc1-icon",
    "extensions.osc176-app-id",
    "extensions.osc3008-context",
    "extensions.osc440-audio",
    "extensions.osc666-termprop",
    "extensions.osc710-font-normal",
    "extensions.osc8",
  ].map((featureId) => ({
    kind: "term",
    id: "alacritty",
    version: "0.17.0",
    os: "macos",
    featureId,
    reason:
      "Untestable (no way): The selected Alacritty IPC surface reads configuration, not the terminal's parsed feature state. It provides no App-owned readback for this probe's unknown, independently handled, and target controls. This observation route cannot grade the feature; declare it untestable through this apparatus.",
  })),
  ...[
    ...TMUX_LINUX_BUILDS.map(({ version }) => ({ kind: "mux", id: "tmux", version, os: "linux" })),
    { kind: "mux", id: "screen", version: "5.0.2", os: "linux" },
    { kind: "mux", id: "screen", version: "5.0.3", os: "linux" },
  ].flatMap((subject) =>
    [...sgrProbes.map(({ id }) => id), "extensions.osc22-pointer"].map((featureId) => ({
      ...subject,
      featureId,
      outerCommands: true as const,
    })),
  ),
  // 33630: these five rows read the outer terminal's own command record, on tmux and (@cto 54b531b4) Screen 5.0.3.
  ...[...TMUX_LINUX_BUILDS.map(({ version }) => ({ id: "tmux", version })), { id: "screen", version: "5.0.3" }].flatMap(
    (mux) =>
      [
        "extensions.kitty-graphics",
        "extensions.osc701-locale",
        "extensions.osc702-version",
        "extensions.osc776-cell-size",
        "extensions.osc7770-font-size",
      ].map((featureId) => ({
        kind: "mux",
        ...mux,
        os: "linux",
        featureId,
        outerCommands: true as const,
      })),
  ),
  // #34529: what each multiplexer passes on, read from Kitty's log. Herdr has no 9;4 here: it keeps the text of OSC 9
  // to recognize an agent's state (src/pane/osc.rs), so a missing line wouldn't say that it ignores the command.
  ...[
    ...TMUX_LINUX_BUILDS.map(({ version }) => ({
      id: "tmux",
      version,
      more: [
        "editing.decrqcra",
        "extensions.osc633-e",
        "modes.decsclm",
        "extensions.osc117-reset-highlight-bg",
        "extensions.osc119-reset-highlight-fg",
        "extensions.kitty-graphics.transmit",
      ],
    })),
    {
      id: "screen",
      version: "5.0.3",
      // Screen passes every title on without a setting, so its titles are read there too. Its own query stays unasked.
      more: [
        "extensions.osc9-progress",
        "extensions.osc2-title",
        "device.xtwinops-22",
        "device.xtwinops-23",
        "editing.decrqcra",
        "extensions.osc11-bg-color",
        "extensions.osc12-cursor-color",
        "extensions.osc720-scroll-up",
        "modes.alt-scroll-1007",
        "modes.color-scheme-reporting",
        "modes.decsclm",
        "modes.focus-tracking",
        "modes.synchronized-output",
        "modes.xtpushcolors",
        "modes.xtpopcolors",
        ...Object.keys(SCREEN_KITTY_LOG_ROWS),
        ...Object.keys(MUX_CONTROLLED_KITTY_LOG_ROWS),
      ],
    },
    {
      id: "zellij",
      version: "0.46.1",
      more: [
        "extensions.osc22-pointer",
        "extensions.osc9-progress",
        "extensions.osc12-cursor-color",
        "extensions.osc112-reset-cursor",
        "extensions.osc117-reset-highlight-bg",
        "extensions.osc119-reset-highlight-fg",
        "extensions.osc5522-clipboard",
        "extensions.osc720-scroll-up",
        "modes.alt-scroll-1007",
        "modes.decsclm",
        "modes.reverse-video",
        "sgr.hidden",
        "sgr.overline",
        "sgr.underline.double",
      ],
    },
    {
      id: "herdr",
      version: "0.9.5",
      more: [
        "extensions.osc9-progress",
        "extensions.osc22-pointer",
        "extensions.osc633-e",
        "extensions.osc117-reset-highlight-bg",
        "extensions.osc119-reset-highlight-fg",
        "modes.decsclm",
        "sgr.hidden",
        "sgr.overline",
        "sgr.underline.color",
        "sgr.underline-color-indexed",
        "sgr.underline-color-rgb",
        "sgr.underline-color-reset",
      ],
    },
  ].flatMap(({ id, version, more }) =>
    [
      ...Object.keys(MUX_OUTER_LOG_ROWS).filter((featureId) => featureId !== "extensions.osc9-progress"),
      "extensions.osc52-read",
      "extensions.osc0-icon-title",
      "extensions.osc1-icon",
      ...more,
    ].map((featureId) => ({ kind: "mux", id, version, os: "linux", featureId, outerCommands: true as const })),
  ),
  // 33630 (@cto 7cacdfb5): reverse video reads the outer record on Screen 5.0.3 only; tmux keeps its pixel branch.
  {
    kind: "mux",
    id: "screen",
    version: "5.0.3",
    os: "linux",
    featureId: "modes.reverse-video",
    outerCommands: true as const,
  },
  ...TMUX_LINUX_BUILDS.flatMap(({ version }) => [
    {
      kind: "mux",
      id: "tmux",
      version,
      os: "linux",
      featureId: "extensions.osc7-cwd",
      reader: "cwd" as const,
    },
    {
      kind: "mux",
      id: "tmux",
      version,
      os: "linux",
      featureId: "extensions.osc8",
      reader: "osc8" as const,
    },
    ...promptFeatures
      .filter((featureId) => featureId !== "extensions.osc633-e")
      .map((featureId) => ({
        kind: "mux",
        id: "tmux",
        version,
        os: "linux",
        featureId,
        reader: (featureId === "extensions.osc633-p"
          ? "cwd"
          : featureId === "extensions.semantic-prompts" || featureId === "extensions.osc-633-vscode"
            ? "cycle"
            : "grid") as AppSemanticCapability["reader"],
      })),
  ]),
  ...["0.49.2", "0.51.1"].flatMap((version) =>
    promptFeatures
      .filter((featureId) => featureId.includes("633"))
      .map((featureId) => ({
        kind: "term" as const,
        id: "kitty",
        version,
        os: "linux",
        featureId,
        reader: "report" as const,
      })),
  ),
  ...["0.49.2", "0.51.1"].flatMap((version) =>
    (
      [
        ["extensions.osc176-app-id", "176", "176;terminfo-test"],
        ["extensions.osc440-audio", "440", "440;bell.wav"],
        ["extensions.osc666-termprop", "666", "666;test-prop=value"],
        ["extensions.osc555-flash", "555", "555"],
        ["extensions.osc710-font-normal", "710", "710;monospace"],
        ["extensions.osc113-reset-pointer-fg", "113", "113"],
        ["extensions.osc114-reset-pointer-bg", "114", "114"],
      ] as const
    ).map(([featureId, code, body]) => ({
      kind: "term" as const,
      id: "kitty",
      version,
      os: "linux",
      featureId,
      reader: "report" as const,
      command: { code, body },
    })),
  ),
  // Ghostty v1.4.0 stream_handler.zig:383-390 drops unknown OSC; :1680-1690
  // handles OSC110, while :1713 logs exact reset refusals. OSC113 after the
  // target qualifies this log path and bounds the appended bytes (CTO ef675012).
  // OSC113 uses OSC116 instead so its target cannot qualify its own control (CTO face495c).
  ...(
    [
      ["extensions.osc117-reset-highlight-bg", "117", "highlight_background"],
      ["extensions.osc119-reset-highlight-fg", "119", "highlight_foreground"],
      ["extensions.osc113-reset-pointer-fg", "113", "pointer_foreground"],
      ["extensions.osc114-reset-pointer-bg", "114", "pointer_background"],
    ] as const
  ).map(([featureId, code, colour]) => ({
    kind: "term",
    id: "ghostty",
    version: "1.4.0",
    os: "linux",
    featureId,
    reader: "report" as const,
    command: { code, body: code },
    reportControls: {
      sentinel:
        code === "113"
          ? { code: "116", body: "116", line: "resetting dynamic color tektronix_background not implemented" }
          : { code: "113", body: "113", line: "resetting dynamic color pointer_foreground not implemented" },
      handled: { code: "110", body: "110", line: "resetting dynamic color foreground not implemented" },
      targetLine: `resetting dynamic color ${colour} not implemented`,
    },
  })),
  // WezTerm Linux audited builds (wezterm-linux-reviewed.ts), read through unhandledOscLog.
  ...WEZTERM_LINUX_SEMANTIC_BUILDS.flatMap(({ version }) =>
    (
      [
        ["extensions.osc555-flash", "555", "555"],
        ["extensions.osc710-font-normal", "710", "710;fixed"],
        // #32889 step 1: the same performer warning already measured for 555 and 710 covers the four
        // host-effect commands. Retained lines, run 2026-11-09T21-33-38-598Z (suite 76c756c56745):
        // "Unhandled OSC  666 test-prop=value",
        // "Unhandled OSC  176 terminfo-test", "Unhandled OSC  440 bell.wav".
        ["extensions.osc176-app-id", "176", "176;terminfo-test"],
        ["extensions.osc3008-context", "3008", `3008;start=${OSC3008_CONTEXT_ID};type=command`],
        ["extensions.osc440-audio", "440", "440;bell.wav"],
        ["extensions.osc666-termprop", "666", "666;test-prop=value"],
        ["extensions.osc633-a", "633", "633;A"],
        ["extensions.osc633-b", "633", "633;B"],
        ["extensions.osc633-c", "633", "633;C"],
        ["extensions.osc633-d", "633", "633;D;0"],
        ["extensions.osc633-e", "633", "633;E;ls -la;nonce123"],
        ["extensions.osc633-p", "633", "633;P;Cwd=/tmp"],
        ["extensions.osc-633-vscode", "633", "633;A"],
      ] as const
    ).map(([featureId, code, body]) => ({
      kind: "term",
      id: "wezterm",
      version,
      os: "linux",
      featureId,
      reader: "report" as const,
      command: { code, body },
    })),
  ),
  // #34529: Alacritty's own log names each of these as unhandled, so a run measures them (unhandledOscLog).
  ...(
    [
      ["extensions.osc7-cwd", "7", "7;file://localhost/terminfo-cwd"],
      ["extensions.osc9-progress", "9", "9;4;1;50"],
      ["extensions.osc113-reset-pointer-fg", "113", "113"],
      ["extensions.osc114-reset-pointer-bg", "114", "114"],
      ["extensions.osc117-reset-highlight-bg", "117", "117"],
      ["extensions.osc119-reset-highlight-fg", "119", "119"],
      ["extensions.osc133-a", "133", "133;A"],
      ["extensions.osc133-b", "133", "133;B"],
      ["extensions.osc133-c", "133", "133;C"],
      ["extensions.osc133-d", "133", "133;D;0"],
      ["extensions.osc133-p", "133", "133;P"],
      ["extensions.semantic-prompts", "133", "133;A"],
      ["extensions.osc176-app-id", "176", "176;terminfo-test"],
      ["extensions.osc440-audio", "440", "440;bell.wav"],
      ["extensions.osc555-flash", "555", "555"],
      ["extensions.osc633-a", "633", "633;A"],
      ["extensions.osc633-b", "633", "633;B"],
      ["extensions.osc633-c", "633", "633;C"],
      ["extensions.osc633-d", "633", "633;D;0"],
      ["extensions.osc633-e", "633", "633;E;ls -la;nonce123"],
      ["extensions.osc633-p", "633", "633;P;Cwd=/tmp"],
      ["extensions.osc-633-vscode", "633", "633;A"],
      ["extensions.osc666-termprop", "666", "666;test-prop=value"],
      ["extensions.osc710-font-normal", "710", "710;monospace"],
      ["extensions.osc720-scroll-up", "720", "720;3"],
      ["extensions.osc3008-context", "3008", `3008;start=${OSC3008_CONTEXT_ID};type=command`],
    ] as const
  ).map(([featureId, code, body]) => ({
    kind: "term",
    id: "alacritty",
    version: "0.17.0",
    os: "linux",
    featureId,
    reader: "report" as const,
    command: { code, body },
  })),
  // CTO third-table Ask4: preserve the separately delivered bus-dependent rows.
  ...[
    { kind: "term", id: "kitty", version: "0.49.2" },
    { kind: "term", id: "kitty", version: "0.51.1" },
    { kind: "term", id: "ghostty", version: "1.4.0" },
    ...WEZTERM_LINUX_SEMANTIC_BUILDS.map(({ version }) => ({ kind: "term" as const, id: "wezterm", version })),
    { kind: "term", id: "alacritty", version: "0.17.0" },
    ...XTERM_LINUX_BUILDS.map(({ version }) => ({ kind: "term", id: "xterm", version })),
    { kind: "mux", id: "screen", version: "5.0.2" },
    { kind: "mux", id: "screen", version: "5.0.3" },
    ...TMUX_LINUX_BUILDS.map(({ version }) => ({ kind: "mux", id: "tmux", version })),
  ].flatMap((subject) =>
    ["extensions.notifications", "extensions.osc777-notify"].map((featureId) => ({
      ...subject,
      os: "linux",
      featureId,
      requiresMissingSessionBus: true as const,
      reason: `Untestable (no setup): ${subject.id} ${subject.version} desktop notification delivery requires a session bus.`,
    })),
  ),
  ...XTERM_LINUX_412_ONLY.flatMap(({ version, sha256, ctlseqs, unknown }) =>
    promptFeatures.map((featureId) => ({
      kind: "term",
      id: "xterm",
      version,
      os: "linux",
      featureId,
      reason: `Untestable (no way): xterm ${version} has no prompt-mark store or public prompt action for OSC 133/633. Read ctlseqs.txt:${ctlseqs} onward, misc.c:${unknown}-${unknown + 1} (TRACE-only unknown-OSC arm), and xterm.man in xterm-${version}.tgz (SHA256 ${sha256}).`,
    })),
  ),
  ...promptFeatures.map((featureId) => ({
    kind: "mux",
    id: "screen",
    version: "5.0.2",
    os: "linux",
    featureId,
    reason:
      "Untestable (no way): GNU Screen 5.0.2 drops OSC 133/633 without storing, reporting or forwarding a prompt mark. Read ansi.c:1267-1289, mark.c, comm.c, doc/screen.texinfo and doc/screen.1 in screen-5.0.2.tar.gz (SHA256 ca9a2c7e); its character search does not read prompt marks.",
  })),
  {
    kind: "term",
    id: "kitty",
    version: "0.49.2",
    os: "linux",
    featureId: "extensions.osc133-b",
    reason:
      "Untestable (no way): Kitty 0.49.2 has no OSC 133 B arm or input-mark reader. Read tag v0.49.2 kitty/screen.c:3590-3610 (A/C/D only) and docs/shell-integration.rst:434-452; no command-specific log reports this handled OSC's unknown letter.",
  },
  {
    kind: "term",
    id: "kitty",
    version: "0.51.1",
    os: "linux",
    featureId: "extensions.osc133-b",
    reason:
      "Untestable (no way): Kitty 0.51.1 has no OSC 133 B arm or input-mark reader. Read tag v0.51.1 kitty/screen.c:3911-3944 (shell_prompt_marking switches on A/C/D only); no command-specific log reports this handled OSC's unknown letter.",
    reviewed: {
      on: "2026-12-31",
      build:
        "kitty 0.51.1 (official kitty-0.51.1-x86_64.txz, SHA-256 d309be978f017dbd); source tag v0.51.1: kitty/screen.c (SHA-256 aacde9e9a601fdb2) :3911-3944 has arms for A, C and D only, and B reaches no other code: nothing is stored that a display, key, mouse action, remote command or report could show",
    },
  },
  ...WEZTERM_LINUX_SEMANTIC_BUILDS.filter(({ version }) => version !== WEZTERM_ZONES_VERSION).flatMap(
    ({ version, rev }) =>
      ["extensions.osc133-d", "extensions.semantic-prompts"].map((featureId) => ({
        kind: "term",
        id: "wezterm",
        version,
        os: "linux",
        featureId,
        reason: `Untestable (no way): WezTerm ${version} exposes semantic zones but no command-exit status, so it cannot observe OSC 133 D or the complete A/C/D cycle. Read e2a98e1b8af1..${rev} term/src/terminalstate/performer.rs:904-906 (empty CommandStatus arm, byte-identical through rev ${rev}), term/src/lib.rs:117-123 and public pane semantic-zone documentation.`,
      })),
  ),
  // #33529 (@chief 2026-11-11T15:18Z): the notice that carries D's exit code needs settings that Ghostty doesn't ship
  // with, so it never grades these rows. What D does as delivered is read from a line selection (#34529,
  // ghostty-shell-marks.ts).
  ...["extensions.osc133-d", "extensions.semantic-prompts"].map((featureId) => ({
    kind: "term",
    id: "ghostty",
    version: "1.4.0",
    os: "linux",
    featureId,
    pending:
      "This run could not select text around Ghostty's prompt marks, so neither the end mark nor the full prompt cycle was read.",
  })),
  {
    kind: "mux",
    id: "screen",
    version: "5.0.2",
    os: "linux",
    featureId: "extensions.osc666-termprop",
    reason:
      "Untestable (no way): GNU Screen 5.0.2 drops OSC 666 without storing, reporting or forwarding a terminal property. Read ansi.c:1267-1289 in screen-5.0.2.tar.gz (SHA256 ca9a2c7e); the OSC allowlist and non-title exit expose no property reading.",
  },
  {
    kind: "mux",
    id: "screen",
    version: "5.0.3",
    os: "linux",
    featureId: "extensions.osc666-termprop",
    reason:
      "Untestable (no way): GNU Screen 5.0.3 drops OSC 666 without storing, reporting or forwarding a terminal property. Read ansi.c:1272-1294 in screen-5.0.3.tar.gz (SHA256 941c98ff); the OSC allowlist and non-title exit expose no property reading.",
  },
  ...XTERM_LINUX_412_ONLY.map(({ version, sha256, codes, unknown }) => ({
    kind: "term",
    id: "xterm",
    version,
    os: "linux",
    featureId: "extensions.osc666-termprop",
    reason: `Untestable (no way): xterm ${version} has no OSC 666 terminal-property handler or public property readback. Read misc.c:${codes},${unknown}-${unknown + 2} in xterm-${version}.tgz (SHA256 ${sha256}); the unknown-OSC arm only traces an unnamed rejection and stores no property.`,
  })),
  {
    kind: "mux",
    id: "screen",
    version: "5.0.2",
    os: "linux",
    featureId: "extensions.osc176-app-id",
    reason:
      "Untestable (no way): GNU Screen 5.0.2 drops OSC 176 without an application-id state, forward or report. Read the complete StringEnd OSC dispatch in ansi.c:1236-1289 in screen-5.0.2.tar.gz (SHA256 ca9a2c7e); the target reaches the non-title break before the status write at 1303-1305. No public target-state reading or command-specific rejection is exposed.",
  },
  {
    kind: "mux",
    id: "screen",
    version: "5.0.3",
    os: "linux",
    featureId: "extensions.osc176-app-id",
    reason:
      "Untestable (no way): GNU Screen 5.0.3 drops OSC 176 without an application-id state, forward or report. Read the complete StringEnd OSC dispatch in ansi.c:1242-1294 in screen-5.0.3.tar.gz (SHA256 941c98ff); the target reaches the non-title break at :1293-1294. No public target-state reading or command-specific rejection is exposed.",
  },
  {
    kind: "mux",
    id: "screen",
    version: "5.0.2",
    os: "linux",
    featureId: "extensions.osc440-audio",
    reason:
      "Untestable (no way): GNU Screen 5.0.2 drops OSC 440 without an audio action, forward or report. Read the complete StringEnd OSC dispatch in ansi.c:1236-1289 in screen-5.0.2.tar.gz (SHA256 ca9a2c7e); the target reaches the non-title break before the status write at 1303-1305. No playback reading or command-specific rejection is exposed.",
  },
  {
    kind: "mux",
    id: "screen",
    version: "5.0.3",
    os: "linux",
    featureId: "extensions.osc440-audio",
    reason:
      "Untestable (no way): GNU Screen 5.0.3 drops OSC 440 without an audio action, forward or report. Read the complete StringEnd OSC dispatch in ansi.c:1242-1294 in screen-5.0.3.tar.gz (SHA256 941c98ff); the target reaches the non-title break at :1293-1294. No playback reading or command-specific rejection is exposed.",
  },
  {
    kind: "mux",
    id: "screen",
    version: "5.0.2",
    os: "linux",
    featureId: "extensions.osc3008-context",
    reason:
      "Untestable (no way): GNU Screen 5.0.2 drops OSC 3008 without storing, forwarding or reporting context tags. Read the complete StringEnd OSC dispatch in ansi.c:1236-1289 in screen-5.0.2.tar.gz (SHA256 ca9a2c7e); the target reaches the non-title break before the status write at 1303-1305. No public context reading or command-specific rejection is exposed.",
  },
  {
    kind: "mux",
    id: "screen",
    version: "5.0.3",
    os: "linux",
    featureId: "extensions.osc3008-context",
    reason:
      "Untestable (no way): GNU Screen 5.0.3 drops OSC 3008 without storing, forwarding or reporting context tags. Read the complete StringEnd OSC dispatch in ansi.c:1242-1294 in screen-5.0.3.tar.gz (SHA256 941c98ff); the target reaches the non-title break at :1293-1294. No public context reading or command-specific rejection is exposed.",
  },
  ...XTERM_LINUX_412_ONLY.flatMap(({ version, sha256, unknown }) => [
    {
      kind: "term",
      id: "xterm",
      version,
      os: "linux",
      featureId: "extensions.osc176-app-id",
      reason: `Untestable (no way): xterm ${version} has no OSC 176 application-id handler or target-state readback. Read misc.c do_osc and its default at ${unknown}-${unknown + 5} in xterm-${version}.tgz (SHA256 ${sha256}); the target stores no application-id and returns no response. The conditional rejection trace names no command, so it supplies no target report.`,
    },
    {
      kind: "term",
      id: "xterm",
      version,
      os: "linux",
      featureId: "extensions.osc440-audio",
      reason: `Untestable (no way): xterm ${version} has no OSC 440 audio handler or playback readback. Read misc.c do_osc and its default at ${unknown}-${unknown + 5} in xterm-${version}.tgz (SHA256 ${sha256}); the target starts no audio action and returns no response. The conditional rejection trace names no command, so it supplies no target report.`,
    },
    {
      kind: "term",
      id: "xterm",
      version,
      os: "linux",
      featureId: "extensions.osc3008-context",
      reason: `Untestable (no way): xterm ${version} has no OSC 3008 context handler or public context readback. Read misc.c do_osc and its default at ${unknown}-${unknown + 5} in xterm-${version}.tgz (SHA256 ${sha256}); the target stores no context tag and returns no response. The conditional rejection trace names no command, so it supplies no target report.`,
    },
  ]),
  {
    kind: "term",
    id: "kitty",
    version: "0.49.2",
    os: "linux",
    featureId: "extensions.osc3008-context",
    reason:
      "Untestable (no way): Kitty 0.49.2 recognizes OSC 3008 but its context callback stores no state and exposes no readback. Read tag v0.49.2 kitty/vt-parser.c:645-677, kitty/screen.c:3523-3524 and kitty/window.py:1582-1583: dispatch reaches the empty Window.osc_context callback. Generic OSC consumption tracing is not a command-specific rejection or context reading.",
  },
  {
    kind: "term",
    id: "kitty",
    version: "0.51.1",
    os: "linux",
    featureId: "extensions.osc3008-context",
    reason:
      "Untestable (no way): Kitty 0.51.1 recognizes OSC 3008 but its context callback stores no state and exposes no readback. Read tag v0.51.1 kitty/vt-parser.c (unchanged from v0.49.2), kitty/screen.c:3834-3837 and kitty/window.py:1714-1715: dispatch reaches the empty Window.osc_context callback. Generic OSC consumption tracing is not a command-specific rejection or context reading.",
    reviewed: {
      on: "2026-12-31",
      build:
        "kitty 0.51.1 (official kitty-0.51.1-x86_64.txz, SHA-256 d309be978f017dbd); source tag v0.51.1: kitty/screen.c (SHA-256 aacde9e9a601fdb2) :3834-3837 only calls kitty/window.py (SHA-256 91f5bbabcb55e048) :1714-1715, whose body is empty: nothing is stored, shown, run or reported",
    },
  },
  ...XTERM_LINUX_412_ONLY.flatMap(({ version, sha256, codes, dispatch, unknown, colours }) => [
    {
      kind: "term",
      id: "xterm",
      version,
      os: "linux",
      featureId: "extensions.osc7-cwd",
      reason: `Untestable (no way): xterm ${version} has no OSC 7 working-directory state or public readback. Read the complete do_osc dispatch in misc.c:${dispatch} and numeric OSC aliases at ${codes} in xterm-${version}.tgz (SHA256 ${sha256}); OSC 7 reaches the unnamed default trace at ${unknown}-${unknown + 5}. That generic trace is not a command-specific rejection or directory reading.`,
    },
    {
      kind: "term",
      id: "xterm",
      version,
      os: "linux",
      featureId: "extensions.osc555-flash",
      reason: `Untestable (no way): xterm ${version} has no OSC 555 flash handler or public flash readback. Read the complete do_osc dispatch in misc.c:${dispatch}, numeric OSC aliases at ${codes} and colour codes at ptyx.h:${colours + 1}-${colours + 17} in xterm-${version}.tgz (SHA256 ${sha256}); OSC 555 reaches the unnamed default trace at ${unknown}-${unknown + 2}. That generic trace is not a command-specific rejection or flash reading.`,
    },
    {
      kind: "term",
      id: "xterm",
      version,
      os: "linux",
      featureId: "extensions.osc710-font-normal",
      reason: `Untestable (no way): xterm ${version} has no OSC 710 font-selection handler or public font readback. Read the complete do_osc dispatch in misc.c:${dispatch}, numeric OSC aliases at ${codes} and colour codes at ptyx.h:${colours + 1}-${colours + 17} in xterm-${version}.tgz (SHA256 ${sha256}); OSC 710 reaches the unnamed default trace at ${unknown}-${unknown + 2}. That generic trace is not a command-specific rejection or font reading.`,
    },
  ]),
  {
    kind: "mux",
    id: "screen",
    version: "5.0.2",
    os: "linux",
    featureId: "extensions.osc7-cwd",
    reason:
      "Untestable (no way): GNU Screen 5.0.2 drops OSC 7 without storing, forwarding or reporting a working directory. Read the complete StringEnd OSC dispatch in ansi.c:1233-1307 in screen-5.0.2.tar.gz (SHA256 ca9a2c7e); OSC 7 is outside the accepted title/colour list and reaches the non-title break. The outer terminal cannot supply Screen's missing own directory reading.",
  },
  {
    kind: "mux",
    id: "screen",
    version: "5.0.2",
    os: "linux",
    featureId: "modes.decsclm",
    reason:
      "Untestable (no way): GNU Screen 5.0.2 exposes no smooth-scrolling state or public readback for DECSCLM. Read SetMode in ansi.c:1090-1122 in screen-5.0.2.tar.gz (SHA256 ca9a2c7e): case 4 SCLM is commented out between cases 3 and 5. A static capture cannot read scroll timing, and the outer terminal cannot supply Screen's missing own mode reading.",
  },
  {
    kind: "term",
    id: "ghostty",
    version: "1.4.0",
    os: "linux",
    featureId: "extensions.osc3008-context",
    reason:
      "Untestable (no way): Ghostty 1.4.0 parses OSC 3008 but keeps no context state and exposes no readback. In ghostty-xpli4r8n1mqrzhbgxmkj4jfbpsjsqm3m-derived-source-tar (SHA256 d692bb9b), osc.zig:1170 sends 3008 to parsers.hierarchical_context.parse, which validates the uapi start=<id>/end=<id> form and warns at hierarchical_context.zig:274; the parsed command then reaches stream.zig:2968, which lists .hierarchical_context among unimplemented OSC callbacks and only runs log.debug at :2970 (absent from the shipped binary: strings finds 0), a level main_ghostty.zig:203-211 pins off in every non-debug build. No context stack, environment, reply or public readback exists in src. A spec-valid payload leaves no observable trace, and the parser warning a malformed payload produces is payload validation, not a command-specific refusal.",
    reviewed: {
      on: "2027-01-01",
      build:
        "Ghostty 1.4.0 (delivered binary SHA-256 4e3f3865fed594a9, derived source archive ghostty-xpli4r8n1mqrzhbgxmkj4jfbpsjsqm3m-derived-source-tar SHA-256 d692bb9b9fd9f056); source tag v1.4.0: src/terminal/osc.zig (SHA-256 87044bfbde4738eb) :1170 -> src/terminal/osc/parsers/hierarchical_context.zig (SHA-256 69256b43eade8086) :253-321 -> src/terminal/stream.zig (SHA-256 084e0d3f5d10bd84) :2968-2971 calls only log.debug('unimplemented OSC callback'), compiled out of release builds by src/main_ghostty.zig (SHA-256 ed9cdca065500d45) :208-211 (strings on delivered binary finds 0 occurrences of 'unimplemented OSC'); nothing is stored, shown, run or reported",
    },
  },
  {
    kind: "mux",
    id: "screen",
    version: "5.0.2",
    os: "linux",
    featureId: "modes.color-scheme-reporting",
    reason:
      "Untestable (no way): GNU Screen 5.0.2 has no private-mode 2031 handler. Read the complete private SetMode dispatch in ansi.c:1071-1191 in screen-5.0.2.tar.gz (SHA256 ca9a2c7e): CSI ?2031h has no dispatch case, so this version exposes no color-scheme-reporting test path. A silent query is not an observed negative.",
  },
  {
    kind: "mux",
    id: "screen",
    version: "5.0.2",
    os: "linux",
    featureId: "extensions.osc710-font-normal",
    reason:
      "Untestable (no way): GNU Screen 5.0.2 drops OSC 710 without storing, forwarding or reporting a font selection. Read the complete StringEnd OSC dispatch in ansi.c:1223-1312 in screen-5.0.2.tar.gz (SHA256 ca9a2c7e): OSC 710 parses typ 710 and misses the accepted title/colour list (0, 1, 2, 11, 20, 39, 49, and 83 for commands) at 1267, so it reaches the non-title break at 1288. Screen has no font state, log or readback, and the outer terminal cannot supply Screen's missing own font reading.",
  },
  {
    kind: "mux",
    id: "screen",
    version: "5.0.3",
    os: "linux",
    featureId: "extensions.osc710-font-normal",
    reason:
      "Untestable (no way): GNU Screen 5.0.3 drops OSC 710 without storing, forwarding or reporting a font selection. Read the complete StringEnd OSC dispatch in ansi.c:1228-1311 in screen-5.0.3.tar.gz (SHA256 941c98ff): OSC 710 parses typ 710 and misses the accepted title/colour list (0, 1, 2, 11, 20, 39, 49, and 83 for commands) at :1272, so it reaches the non-title break at :1293-1294. Screen has no font state, log or readback, and the outer terminal cannot supply Screen's missing own font reading.",
  },
  {
    kind: "mux",
    id: "screen",
    version: "5.0.2",
    os: "linux",
    featureId: "extensions.osc0-icon-title",
    reason:
      "Untestable (no way): a multiplexer has no icon name; the outer terminal's row applies. GNU Screen 5.0.2. Read the StringEnd OSC dispatch in ansi.c:1223-1312 in screen-5.0.2.tar.gz (SHA256 ca9a2c7e): OSC 0 is in the title/colour list at ansi.c:1267. That title is not an icon name.",
  },
  {
    kind: "mux",
    id: "screen",
    version: "5.0.2",
    os: "linux",
    featureId: "extensions.osc1-icon",
    reason:
      "Untestable (no way): a multiplexer has no icon name; the outer terminal's row applies. GNU Screen 5.0.2. Read the StringEnd OSC dispatch in ansi.c:1223-1312 in screen-5.0.2.tar.gz (SHA256 ca9a2c7e): OSC 1 is in the title/colour list at ansi.c:1267. That title is not an icon name.",
  },
  // #32889 step 1: tmux 3.8 and 3.8a carry no handler for any of these five codes, and the drop is the
  // unknown-OSC default in its own input parser. Read in tmux-3.8.tar.gz
  // (SHA256 e79c699c7e949dccd0a4a125e17b8d1261e311b16979dbc8eb34542f3966d82e), whose input.c is 3.8a's too:
  // input_exit_osc at input.c:2699 parses the numeric option and dispatches only 0, 2, 4, 7, 8, 9,
  // 10, 11, 12, 52, 104, 110, 111, 112 and 133; every other option reaches the default at
  // input.c:2775-2777, which logs at debug level and returns. The file's only pass-through is DCS
  // (input_exit_dcs, the allow-passthrough option) and it does not carry OSC. The run image's tmux
  // 3.8 also keeps no verbose log at all (measured 2026-11-10: no log file, no open log fd, empty
  // server stderr), so that debug line cannot be read either.
  ...TMUX_LINUX_BUILDS.flatMap(({ version, sha256 }) =>
    (
      [
        ["extensions.osc176-app-id", "176"],
        ["extensions.osc3008-context", "3008"],
        ["extensions.osc440-audio", "440"],
        ["extensions.osc666-termprop", "666"],
        ["extensions.osc710-font-normal", "710"],
      ] as const
    ).map(([featureId, code]) => ({
      kind: "mux" as const,
      id: "tmux",
      version,
      os: "linux",
      featureId,
      reason: `Untestable (no way): tmux ${version} has no OSC ${code} handler and drops it in the unknown-OSC default of its input parser. Read from source, not measured. Read in tmux-${version}.tar.gz (SHA256 ${sha256}): input_exit_osc at input.c:2699 dispatches only 0, 2, 4, 7, 8, 9, 10, 11, 12, 52, 104, 110, 111, 112 and 133, and every other option reaches the default at input.c:2775-2777, which only logs at debug level and returns. The file's only pass-through is DCS (input_exit_dcs, the allow-passthrough option), which does not carry OSC. A debug-only drop with no state, reply or readback is not a command-specific refusal, and the run image's tmux ${version} keeps no verbose log to read it from.`,
    })),
  ),
  // #32947 (@cto 8ca3f1d9): remaining Linux App semantic-prompt rows at their exact pinned versions.
  // #34529 Piece 55 step 2: Ghostty 1.4.0 Linux OSC 633 A/B/C/D and osc-633-vscode now measure via Ghostty's own parser.
  ...["extensions.osc133-a", "extensions.osc133-b", "extensions.osc133-c", "extensions.osc133-p"].map((featureId) => ({
    kind: "term" as const,
    id: "ghostty",
    version: "1.4.0",
    os: "linux",
    featureId,
    pending:
      "This run has no owned observer for Ghostty prompt marks. A controlled viewport jump, selection or inspector reading could expose the mark.",
  })),
  // 34574 (@cto 386684bc option A): the same nine ids on macOS, as their own exact os rows. Each cites the Mac app's
  // own path and surfaces in the v1.4.0 tag the hosted macOS run's bundle version (34562) names.
  ...[
    "extensions.osc633-a",
    "extensions.osc633-b",
    "extensions.osc633-c",
    "extensions.osc633-d",
    "extensions.osc-633-vscode",
  ].map((featureId) => ({
    kind: "term" as const,
    id: "ghostty",
    version: "1.4.0",
    os: "macos",
    featureId,
    reason:
      'Untestable (no way): Ghostty 1.4.0 on macOS has no OSC 633 parser and drops the sequence silently without a target-state reading or log. The Mac app parses OSC in the shared core, not in its own frontend. Read tag v1.4.0 (ghostty-xpli4r8n1mqrzhbgxmkj4jfbpsjsqm3m-derived-source-tar, SHA256 d692bb9b), the source of the bundle version 1.4.0 the hosted run records: macos/Sources/Ghostty/Surface View/SurfaceView_AppKit.swift:389 creates each Mac surface through ghostty_surface_new (src/apprt/embedded.zig:617,1842), whose core Surface drives terminal.Stream in src/termio/Termio.zig:14,66 with the one StreamHandler every app runtime uses, and the shared core parser (src/terminal/osc.zig and src/terminal/stream.zig) carries no OS branch. In that shared core parser, src/terminal/osc.zig:455-505 lists 133 and no 633; state .@"6" at :972-975 sends 3 to unknownOrInvalid at :748-753 (unknown_max_bytes=0 at :496), so end() at :1092-1103 returns null and logs nothing. The embedded runtime behind the Swift app (src/apprt/embedded.zig) has no OSC 633 path, and macos/Sources names OSC only for the OSC 8 and OSC 52 actions the core raises (macos/Sources/Ghostty/Ghostty.App.swift:527-536,813-888, macos/Sources/Features/Terminal/BaseTerminalController.swift:1622).',
  })),
  ...["extensions.osc133-a", "extensions.osc133-b", "extensions.osc133-c", "extensions.osc133-p"].map((featureId) => ({
    kind: "term" as const,
    id: "ghostty",
    version: "1.4.0",
    os: "macos",
    featureId,
    pending:
      "This run has no owned observer for Ghostty prompt marks. A controlled viewport jump, selection or inspector reading could expose the mark.",
  })),
  // 34591: WezTerm's six macOS prompt rows. The version names its own commit, so nothing rebinds from the Linux
  // nightly; this tag's empty CommandStatus arm is performer.rs:882-884 (the Linux rows cite :904-906 at e2a98e1b8af1).
  // No macOS reader exists for these ids (owned-terminal's darwin reader set), so a run cannot decide them; only
  // osc633-p stays undeclared, for the darwin WezTerm reader (@dev/11 spec REVISION 2, @chief 608886bd).
  ...["extensions.osc133-a", "extensions.osc133-b", "extensions.osc133-c", "extensions.osc133-p"].map((featureId) => ({
    kind: "term" as const,
    id: "wezterm",
    version: "20240203-110809-5046fc22",
    os: "macos",
    featureId,
    reason:
      'Untestable (no way): WezTerm 20240203-110809-5046fc22 on macOS parses OSC 133 A/B/C/P into in-process SemanticZone state that no default-launch surface reads back. Read tag 20240203-110809-5046fc22 (5046fc225992db6ba2ef8812743fadfdfe4b184a): termwiz/src/escape/osc.rs:439 defines FinalTermSemanticPrompt = "133" with dispatch at :326-327 and the action parser at :627-696; term/src/terminalstate/performer.rs:845-880 sets the pen semantic type for each mark; term/src/terminalstate/mod.rs:2704 is get_semantic_zones and mux/src/pane.rs:283 is its trait method. No client can ask: mux/src/lib.rs (1441 lines) has zero "semantic", the CLI\'s 19 verbs (CliSubCommand, wezterm/src/cli/mod.rs:77-166) at this tag read no zones, and wezterm/src/cli/get_text.rs:34,86-87 prints text or colour/style escapes only. The macOS frontend names no semantic state (window/src/os/macos, all eight .rs files, zero "semantic") and the app ships no AppleScript dictionary. The one reader is user Lua through docs/config/lua/pane/get_semantic_zones.md, and injecting a config script is not a default-launch reader.',
  })),
  ...["extensions.osc133-d", "extensions.semantic-prompts"].map((featureId) => ({
    kind: "term" as const,
    id: "wezterm",
    version: "20240203-110809-5046fc22",
    os: "macos",
    featureId,
    reason:
      'Untestable (no way): WezTerm 20240203-110809-5046fc22 on macOS records each OSC 133 mark but exposes neither it nor a command-exit status, so it cannot observe 133 D or the complete A/C/D cycle. Read tag 20240203-110809-5046fc22 (5046fc225992db6ba2ef8812743fadfdfe4b184a): term/src/terminalstate/performer.rs:882-884 is FinalTermSemanticPrompt::CommandStatus { .. } => {} (an empty arm, no status stored), the other mark arms at :845-880 store only a pen semantic type, and term/src/terminalstate/mod.rs:2704 get_semantic_zones returns SemanticZone spans with no status field. No surface reads them back on default launch: mux/src/lib.rs has zero "semantic", the CLI\'s 19 verbs (CliSubCommand, wezterm/src/cli/mod.rs:77-166) read no zones, wezterm/src/cli/get_text.rs:34,86-87 prints text or escapes only, and the macOS frontend (window/src/os/macos, eight .rs files) names no semantic state. The upstream Linux row records the same empty arm at performer.rs:904-906 (e2a98e1b8af1); this arm is shared core term code, not a frontend path.',
  })),
  // 34591: the 633 family has no parser at this tag, so the sequence is dropped rather than unreadable.
  ...[
    "extensions.osc633-a",
    "extensions.osc633-b",
    "extensions.osc633-c",
    "extensions.osc633-d",
    "extensions.osc633-e",
    "extensions.osc-633-vscode",
  ].map((featureId) => ({
    kind: "term" as const,
    id: "wezterm",
    version: "20240203-110809-5046fc22",
    os: "macos",
    featureId,
    reason:
      'Untestable (no way): WezTerm 20240203-110809-5046fc22 has no OSC 633 parser, so the sequence is dropped without a target-state reading, a report or a non-debug log. Read tag 20240203-110809-5046fc22 (5046fc225992db6ba2ef8812743fadfdfe4b184a): termwiz/src/escape/osc.rs:409 is the OSC command table and carries SetHyperlink = "8" and FinalTermSemanticPrompt = "133" (:439) with no 633 entry — the file has zero occurrences of 633 — dispatched at :312,326-327 and parsed at :627-696. The macOS build runs this same termwiz parser (window/src/os/macos, all eight .rs files, carries no OSC handling of its own and names no semantic state), the mux protocol (mux/src/lib.rs, 1441 lines) has zero "semantic" and no unhandled-OSC verb, and the CLI at this tag reads no prompt state (wezterm/src/cli/get_text.rs:34,86-87 prints text or colour/style escapes only). macOS additionally offers no default-launch log surface for dropped OSCs.',
  })),
  // 34586 + 38274: cmux's six macOS prompt rows. compare/v0.65.2...v0.65.2.2 has 3 commits touching only
  // cmux-remote/src/provider/iroh.rs (relay TLS root trust store), zero changes to Ghostty VT, OSC 133/633/8,
  // or the control-socket read plane.
  ...["0.65.2", "0.65.2.2"].flatMap((version) => [
    ...["extensions.osc133-a", "extensions.osc133-b", "extensions.osc133-c", "extensions.osc133-p"].map(
      (featureId) => ({
        kind: "term" as const,
        id: "cmux",
        version,
        os: "macos",
        featureId,
        reason:
          'Untestable (no way): cmux 0.65.2 on macOS parses OSC 133 A/B/C/P into core prompt state and no public surface reads a mark back. Read tag v0.65.2 (9d01f956c51cd895e10e7d56b6dd7b5f6fcce625) and the vendored ghostty fork cb1ef7091cdef0b581ee2cbd83742b653253523e: src/terminal/osc.zig:371 lists 133 in the command table and :862 dispatches it to parsers.semantic_prompt.parse, whose action set is L,A,N,P,B,I,C,D (src/terminal/osc/parsers/semantic_prompt.zig:22-31). All three complete read surfaces at that commit were enumerated and carry no mark: the control-socket read plane (Packages/macOS/CmuxControlSocket/Sources/CmuxControlSocket/Wire/ControlCommandExecutionPolicy+ReadPlane.swift enumerates every read-only method as surface.list/current/read_text/read_selection, workspace.list/current, window.list/current/displays, pane.list/surfaces and system.identify/tree/top/memory), cmux-tui/spec/sdk-schema.json (protocol 12, 118 commands, 50 events, zero case-insensitive "prompt"), and docs/cli-contract.md (read-screen returns {text} only, vt-state returns the PTY byte stream, and jump-to-last-prompt only moves focus, answering {"opened": false} when there is no prompt: ControlCommandCoordinator+SurfaceJumpToLastPrompt.swift).',
      }),
    ),
    ...["extensions.osc133-d", "extensions.semantic-prompts"].map((featureId) => ({
      kind: "term" as const,
      id: "cmux",
      version,
      os: "macos",
      featureId,
      reason:
        'Untestable (no way): cmux 0.65.2 on macOS parses OSC 133 D with its exit-code option and reports it nowhere, so neither the mark nor a command-exit status is observable. Read tag v0.65.2 (9d01f956c51cd895e10e7d56b6dd7b5f6fcce625) and the vendored ghostty fork cb1ef7091cdef0b581ee2cbd83742b653253523e: src/terminal/osc/parsers/semantic_prompt.zig:30 defines end_command for D, :105,118 carries exit_code as a typed option and :359 parses it, so the sequence is understood rather than dropped. No surface reads it back: the control-socket read plane (ControlCommandExecutionPolicy+ReadPlane.swift) exposes only surface/workspace/window/pane/system list-and-text methods, cmux-tui/spec/sdk-schema.json (protocol 12, 118 commands, 50 events) has zero case-insensitive "prompt", and docs/cli-contract.md has no verb returning a prompt mark or an exit status (read-screen returns {text}, vt-state returns the PTY byte stream, jump-to-last-prompt only focuses).',
    })),
    ...[
      "extensions.osc633-a",
      "extensions.osc633-b",
      "extensions.osc633-c",
      "extensions.osc633-d",
      "extensions.osc-633-vscode",
    ].map((featureId) => ({
      kind: "term" as const,
      id: "cmux",
      version,
      os: "macos",
      featureId,
      reason:
        'Untestable (no way): cmux 0.65.2 has no OSC 633 parser — the fork OSC command table lists 133 and no 633 — so the sequence is dropped without a target-state reading or a report. Read tag v0.65.2 (9d01f956c51cd895e10e7d56b6dd7b5f6fcce625) and the vendored ghostty fork cb1ef7091cdef0b581ee2cbd83742b653253523e: src/terminal/osc.zig:371 lists @"133" in the command table (with @"8" at :335) and the file has zero occurrences of 633. No read surface carries a mark: the control-socket read plane (ControlCommandExecutionPolicy+ReadPlane.swift) enumerates only surface/workspace/window/pane/system list-and-text methods, cmux-tui/spec/sdk-schema.json (protocol 12, 118 commands, 50 events) has zero case-insensitive "prompt", and docs/cli-contract.md has no mark verb (read-screen returns {text}, vt-state returns the PTY byte stream, jump-to-last-prompt only focuses).',
    })),
    // #34529 Piece 45 point 4 & Piece 80 point 3 (@cpo/term Dec 31): cmux 0.65.2 (build 113, cmux.dmg SHA-256
    // 18e8848e19d4e08ff0aefb30f180fdb3eafb3f32f0b361394351a58e505d397f, executable SHA-256
    // 5976e09cd8d5af3f3f165728bd2b67118b4935f2395fbd8e71cf2d2988cfe667, tag v0.65.2 9d01f956c51c) embeds
    // manaflow-ai/ghostty@cb1ef7091cdef0b581ee2cbd83742b653253523e. Its OSC parser drops 176 (src/terminal/osc.zig:578,
    // 619,656,670-672), 440 (:320-365,576-588,651-673), 666 (:583,695-696,701-705), and 633 (:583,695-698) into state
    // .invalid (:555 ignores remaining bytes; :797 returns null with zero log.* calls) so Parser.zig:270-273 emits
    // null and never reaches stream.zig:2410's log.debug("unimplemented OSC callback: {}", .{cmd}) (unlike OSC 3008).
    ...(
      [
        ["extensions.osc176-app-id", "an application id (OSC 176)"],
        ["extensions.osc666-termprop", "a terminal property (OSC 666)"],
        ["extensions.osc633-e", "a recorded command line (OSC 633 E)"],
      ] as const
    ).map(([featureId, what]) => ({
      kind: "term" as const,
      id: "cmux",
      version,
      os: "macos",
      featureId,
      reason: `Untestable (no way): cmux ${version} on macOS drops ${what} silently inside its embedded parser with no reply, screen change, log line, or control-socket read. Unlike OSC 3008, this sequence never reaches the parser's unimplemented-OSC log call.`,
      reviewed: {
        on: "2026-12-31",
        build:
          "cmux 0.65.2 (build 113, v0.65.2 9d01f956c51c, vendored ghostty@cb1ef7091, executable SHA-256 5976e09cd8d5af3f3f165728bd2b67118b4935f2395fbd8e71cf2d2988cfe667, cmux.dmg SHA-256 18e8848e19d4e08ff0aefb30f180fdb3eafb3f32f0b361394351a58e505d397f)",
      },
    })),
    // #34529 Piece 80 point 3 (@cpo/term Dec 31): cmux 0.65.2 embeds ghostty@cb1ef7091cdef0b581ee2cbd83742b653253523e,
    // whose OSC parser drops OSC 440 silently into .invalid (src/terminal/osc.zig:320-365,576-588,651-673) while
    // bell-features defaults to system=false, audio=false (src/config/Config.zig:3148,9176-9181; cmux
    // Sources/GhosttyTerminalView.swift:2833-2888 & TerminalBellService.swift:37-51), so CoreAudio BEL stays silent.
    // The "bell silent = open" rule in mac-osc440-audio.ts stays unchanged for apps whose exact source does not show
    // OSC 440 as unknown.
    {
      kind: "term" as const,
      id: "cmux",
      version,
      os: "macos",
      featureId: "extensions.osc440-audio",
      reason: `Untestable (no way): cmux ${version} on macOS drops OSC 440 silently inside its embedded Ghostty parser (manaflow-ai/ghostty@cb1ef7091cdef0b581ee2cbd83742b653253523e src/terminal/osc.zig:320-365 lists no 44/440 state, :576-588 enters .@"4", and :651-673 accepts only ';' before transitioning to .invalid, returning null with zero log calls), while bell-features defaults to system: false, audio: false (src/config/Config.zig:3148,9176-9181; Sources/GhosttyTerminalView.swift:2833-2888, TerminalBellService.swift:37-51) so BEL makes no CoreAudio sound as delivered.`,
      reviewed: {
        on: "2026-12-31",
        build:
          "cmux 0.65.2 (build 113, v0.65.2 9d01f956c51c, vendored ghostty@cb1ef7091cdef0b581ee2cbd83742b653253523e: src/terminal/osc.zig:320-365,576-588,651-673, src/config/Config.zig:3148,9176-9181, Sources/GhosttyTerminalView.swift:2833-2888, TerminalBellService.swift:37-51; executable SHA-256 5976e09cd8d5af3f3f165728bd2b67118b4935f2395fbd8e71cf2d2988cfe667, cmux.dmg SHA-256 18e8848e19d4e08ff0aefb30f180fdb3eafb3f32f0b361394351a58e505d397f)",
      },
    },
    // #34529 Piece 66 point 1 (@cpo/term Dec 31): cmux 0.65.2's embedded ghostty@cb1ef7091 parses OSC 3008 into
    // .context_signal and hits src/terminal/stream.zig:2408-2410 log.debug("unimplemented OSC callback: {}", .{cmd}).
    // src/main_c.zig:32 sets pub const std_options = main.std_options, and src/main_ghostty.zig:179-182 fixes
    // .log_level = switch (builtin.mode) { .Debug => .debug, else => .info }, compiling .debug out in release builds.
    {
      kind: "term" as const,
      id: "cmux",
      version,
      os: "macos",
      featureId: "extensions.osc3008-context",
      reason: `Untestable (no way): cmux ${version} on macOS parses OSC 3008 into an unimplemented callback that logs only at .debug (src/terminal/stream.zig:2408-2410), while libghostty inherits main.std_options (src/main_c.zig:32) which fixes .log_level to .info in every non-debug build (src/main_ghostty.zig:179-182). The delivered release build leaves no reply, screen change, macOS log line, or control-socket read.`,
      reviewed: {
        on: "2026-12-31",
        build:
          "cmux 0.65.2 (build 113, v0.65.2 9d01f956c51c, vendored ghostty@cb1ef7091cdef0b581ee2cbd83742b653253523e: src/terminal/stream.zig:2408-2410 .debug call, src/main_c.zig:32 std_options, src/main_ghostty.zig:179-182 .log_level fixed to .info in release builds; executable SHA-256 5976e09cd8d5af3f3f165728bd2b67118b4935f2395fbd8e71cf2d2988cfe667, cmux.dmg SHA-256 18e8848e19d4e08ff0aefb30f180fdb3eafb3f32f0b361394351a58e505d397f)",
      },
    },
    {
      kind: "term" as const,
      id: "cmux",
      version,
      os: "macos",
      featureId: "extensions.osc8",
      reason:
        "Untestable (no way): cmux 0.65.2 parses OSC 8 hyperlinks into core state and no read surface returns a cell's link. Read tag v0.65.2 (9d01f956c51cd895e10e7d56b6dd7b5f6fcce625) and the vendored ghostty fork cb1ef7091cdef0b581ee2cbd83742b653253523e: src/terminal/osc.zig:335 lists @\"8\" in the command table, :832 dispatches it, and :101-108 define the hyperlink_start/hyperlink_end commands. The text read returns text only (read-screen returns {text}: ReadScreenResult.java:13-23). The vt-state bytes cannot carry a cell's link: cmux-tui replays through the fork's VT formatter (cmux-tui server.rs:9959-9985, crates/ghostty-vt terminal.rs:4037-4065), which emits cell hyperlinks only for HTML (src/terminal/formatter.zig:1361-1366, \"We currently only emit hyperlinks for HTML\"); in VT output only an OSC 8 still open at the cursor is written (:524-526, :670-686), which is cursor state, not a cell's link. vt-state is also not a route to the app: cmux-tui serves its own PTY sessions over $TMPDIR/cmux-tui-<uid>/<session>.sock (cmux-tui/README.md:48, server.rs:1-14), while the native app's surfaces are in-process libghostty (Sources/TerminalSurface+RuntimeSurfaceCreation.swift:370). cmux-tui/spec/sdk-schema.json has no hyperlink verb.",
    },
  ]),
  // 34596 (REVISION 3): 633;E has no parser and no Mac surface carries a command line.
  {
    kind: "term" as const,
    id: "ghostty",
    version: "1.4.0",
    os: "macos",
    featureId: "extensions.osc633-e",
    reason:
      "Untestable (no way): Ghostty 1.4.0 on macOS has no OSC 633 parser and no Mac surface that carries a command line. Read tag v1.4.0 (SHA256 d692bb9b, the source of the bundle version 1.4.0 the hosted run records): the accepted-number table at src/terminal/osc.zig:447-490 lists 133 and no 633, and src/termio/Termio.zig:14,66 drives the same terminal.Stream with the one StreamHandler every app runtime uses, with no OS branch in src/terminal/osc.zig or stream.zig; src/apprt/embedded.zig and macos/Sources contain zero 633. Nothing on the Mac reads a command line back either: the AppleScript dictionary exposes id, name, name override, working directory, pid and tty only (macos/Ghostty.sdef:89-100), Get Terminal Details returns the title, the working directory and plain screen text (macos/Sources/Features/App Intents/GetTerminalDetailsIntent.swift:35-47), and the C API text read returns plain characters (src/apprt/embedded.zig:1929-1960 into src/Surface.zig:2042-2051 selectionString).",
  },
  // 34596 (REVISION 3.1, @dev/fixer 08:20): osc8 is a readback cell with no click arm, so the row is honest.
  {
    kind: "term" as const,
    id: "ghostty",
    version: "1.4.0",
    os: "macos",
    featureId: "extensions.osc8",
    reason:
      "Untestable (no way): Ghostty 1.4.0 on macOS stores OSC 8 hyperlinks in core page state and no Mac surface reads a URI back. Read tag v1.4.0 (SHA256 d692bb9b, the source of the bundle version the hosted run records): src/terminal/osc.zig:447,1160 and src/terminal/osc/parsers/hyperlink.zig parse and store the link in page.hyperlink_set (src/terminal/Screen.zig:2199,2222), read internally only by Surface.osc8URI (src/Surface.zig:4603-4613) for the hover and open-url paths. The one Mac consumer is the click action, macos/Sources/Ghostty/Ghostty.App.swift:808 openURL routing the osc8 kind to openUntrustedURL (:860-883), and hover only sets dirty.hyperlink_hover (src/Surface.zig:1717). There is no readback: src/apprt/embedded.zig and macos/Sources contain zero occurrences of hyperlink, so no C API, Swift API, AppleScript property (macos/Ghostty.sdef:89-100) or Shortcuts intent (macos/Sources/Features/App Intents/GetTerminalDetailsIntent.swift:35-47) returns a URI, and hyperlink-emitting serialization is reached only from the snapshot serializers (src/terminal/snapshot/grid.zig:405,412, src/terminal/snapshot/screen.zig:2526, src/terminal/snapshot/page.zig:1140,1145,1242) which have no CLI state-dump verb. The instrument's link-metadata read has no macOS provider, and its plain term fallback cannot stand in: it writes the link, reads the cursor, and always returns probe-todo because cursor movement cannot verify OSC 8 link metadata or click behaviour (packages/probe-defs/src/extensions.ts:7395-7402).",
  },
  // #34529 Piece 45 point 1 & Piece 76 (@cpo/term Dec 31): Terminal.app reviewed versions live in one place
  // (REVIEWED_TERMINAL_APP_VERSIONS in packages/probe-defs/src/terminal-app-prompt-marks.ts), shared with
  // terminalAppCommandEndObservation. OSC 133 D and 633 D are deliberately NOT in `declarations` so every run
  // still takes pictures and decides Untestable only when the same-run evidence holds. OSC 133 P moved out to
  // Point 2 alongside 133 A and 633 A (View > Show Marks / Select Between Marks).
  ...REVIEWED_TERMINAL_APP_VERSIONS.flatMap((reviewedVersion) =>
    (
      [
        ["extensions.osc133-b", "an OSC 133 B prompt-end boundary"],
        ["extensions.osc633-b", "an OSC 633 B prompt-end boundary"],
        ["extensions.osc133-c", "an OSC 133 C output-start region"],
        ["extensions.osc633-c", "an OSC 633 C output-start region"],
        ["extensions.osc633-e", "an OSC 633 E recorded command line"],
        ["extensions.osc176-app-id", "an application id (OSC 176)"],
        ["extensions.osc3008-context", "a systemd context (OSC 3008)"],
        ["extensions.osc666-termprop", "a terminal property (OSC 666)"],
      ] as const
    ).map(([featureId, effect]) => ({
      kind: "term" as const,
      id: "terminal-app",
      version: reviewedVersion.version,
      os: "macos",
      featureId,
      reason: `Untestable (no way): Terminal.app ${reviewedVersion.label} on macOS exposes no reply, menu, scripting property, or accessibility attribute that reads back ${effect}. ${reviewedVersion.surfaceSummary}`,
      reviewed: reviewedVersion.reviewed,
    })),
  ),
  // #34882 (from #34867 OSC 8 reader inventory):
  // A per-cell link read decides it and replaces the row (WezTerm 20240203, 34646; iTerm2 3.7.9 now via readITermLinks).
  ...(
    [
      [
        "iterm2",
        "3.6.11",
        "iTerm2 3.6.11 on macOS declares a per-cell link in its API but never sends it. GetBufferRequest.include_styles returns CellStyle, whose optional URL url = 21 is declared (iterm2-api.proto:1383-1425, identical to upstream proto/api.proto at tag v3.6.11), and the owned cell read already asks for styles (iterm2-protocol.ts readITermCells, include_styles true). At tag v3.6.11, sources/PTYSession.m protoStyleForCharacter:externalAttributes: (:18681-18776) builds an ITMURL from the cell's external attribute (:18771-18775) and returns the style without assigning style.url, so every cell arrives with no link. The Python API and it2api wrap the same message and inherit the omission; a copy-with-control-sequences action needs a pointer the owned-host no-input rule forbids.",
      ],
      [
        "com.microsoft.VSCode",
        "1.142.0",
        "VS Code 1.142.0 on macOS offers no read of a terminal cell or its link. The extension API's Terminal interface (src/vscode-dts/vscode.d.ts:7672-7683 at tag 1.142.0) carries name, processId, creationOptions, exitStatus, state, shellIntegration and send/show/hide/dispose; TerminalShellExecution.read() (:7770-7780) is command output as plain text. The proposed terminalSelection API returns plain text and terminalDataWriteEvent echoes the data written to the terminal, which is the probe's own input and cannot show what the app stored. The renderer's link layer needs a --remote-debugging-port launch, which is not a default-launch reader, and its hover tooltip needs a pointer the owned-host no-input rule forbids.",
      ],
      [
        "com.microsoft.VSCode",
        "1.147.0",
        "VS Code 1.147.0 on macOS offers no read of a terminal cell or its link. Verified src/vscode-dts/vscode.d.ts at tag 1.147.0: export interface Terminal still carries only name, processId, creationOptions, exitStatus, state, shellIntegration, sendText, show, hide and dispose; TerminalShellExecution.read() streams the raw data, escape sequences included, that is written to the terminal, so it returns the bytes a command handed the emulator rather than the cells or links the emulator stored. The renderer's link layer needs a --remote-debugging-port launch, which is not a default-launch reader, and its hover tooltip needs a pointer the owned-host no-input rule forbids.",
      ],
      [
        "com.microsoft.VSCode",
        "1.151.0",
        "VS Code 1.151.0 on macOS offers no read of a cell's link, and of a cell only the line's text. Verified src/vscode-dts/vscode.d.ts at tag 1.151.0: export interface Terminal (:7672) still carries only name, processId, creationOptions, exitStatus, state, shellIntegration, sendText, show, hide and dispose. The file does declare a link surface — TerminalLinkProvider, TerminalLinkContext, TerminalLink and registerTerminalLinkProvider — and it is no reader: the context hands the extension the unwrapped line's text and takes start, length and tooltip back, so a URL the program set never comes through. TerminalShellExecution.read() (:7996) streams the raw data, escape sequences included, that is written to the terminal, so it returns the bytes a command handed the emulator rather than the cells or links the emulator stored; the proposed terminalSelection API (vscode.proposed.terminalSelection.d.ts at the same tag) returns the selected text alone. The renderer's link layer needs a --remote-debugging-port launch, which is not a default-launch reader, and its hover tooltip needs a pointer the owned-host no-input rule forbids.",
      ],
      [
        "cursor",
        "3.25.9",
        "Cursor 3.25.9 on macOS runs the same generated extension and reports the VS Code 1.128.0 extension API (the run's editor-activation record), whose Terminal interface (src/vscode-dts/vscode.d.ts:7661-7673 at tag 1.128.0) has no buffer, cell or link read; command output is plain text. Cursor is closed source, so its internals are unprobed; through the API it ships, no cell's link can be read. Its renderer link layer needs a non-default debug launch and its hover tooltip a pointer the owned-host no-input rule forbids.",
      ],
      [
        "cursor",
        "3.32.4",
        "Cursor 3.32.4 on macOS runs the same generated extension and reports the VS Code 1.147.0 extension API (editor-activation.json in hosted run 45529254438), whose Terminal interface (src/vscode-dts/vscode.d.ts at tag 1.147.0) has no buffer, cell or link read; command output is plain text. Cursor is closed source, so its internals are unprobed; through the API it ships, no cell's link can be read. Its renderer link layer needs a non-default debug launch and its hover tooltip a pointer the owned-host no-input rule forbids.",
      ],
      [
        "cursor",
        "3.35.4",
        "Cursor 3.35.4 on macOS reports the VS Code 1.150.0 extension API (editor-activation.json in hosted run 50128137615), whose Terminal interface (src/vscode-dts/vscode.d.ts at tag 1.150.0:7677-7745) carries name, processId, creationOptions, exitStatus, state, shellIntegration and send/show/hide/dispose; TerminalShellExecution.read() (:7996) returns command output as plain text. Cursor is closed source, so its internals are unprobed; through the API it ships, no cell's link can be read. Its renderer link layer needs a non-default debug launch and its hover tooltip a pointer the owned-host no-input rule forbids.",
      ],
      [
        "terminal-app",
        "2.15",
        `Terminal.app 2.15 on macOS has no read that returns a cell's link. ${TERMINAL_APP_215_INVENTORY} Across the walked accessibility tree the attribute census is 49 names, none link- or URL-shaped (AXDocument is the window's working directory, not a cell's link), and the scripting dictionary has no attribute store.`,
      ],
      [
        "warp",
        "v0.2026.10.14.08.27.stable_01",
        "Warp v0.2026.10.14.08.27.stable_01 on macOS has no programmatic read surface: its only input is the write-only launch configuration YAML, and the owned run decides Warp rows by screenshot and query reply alone. Warp is closed source, so its internals are unprobed; its hover tooltip needs a pointer the owned-host no-input rule forbids, and its logs and telemetry are not a default-launch reader.",
      ],
      [
        "warp",
        "v0.2026.11.18.08.17.stable_05",
        "Warp v0.2026.11.18.08.17.stable_05 on macOS has no programmatic read surface: its only input is the write-only launch configuration YAML, and hosted run 45526885127 (a975f203999d956a66e1cd54eaaf0ecd) decides Warp rows by screenshot and query reply alone. Warp is closed source, so its internals are unprobed; its hover tooltip needs a pointer the owned-host no-input rule forbids, and its logs and telemetry are not a default-launch reader.",
      ],
      [
        "warp",
        "v0.2026.12.09.08.19.stable_01",
        "Warp v0.2026.12.09.08.19.stable_01 on macOS has no read of a cell or its link. Its one candidate control surface is warpctrl, the local-control CLI merged 2026-06-13 (warpdotdev/warp #12327, specs/warp-control-cli/PRODUCT.md) and disabled by default on the Stable, Preview, OSS and Integration channels alike, so a default launch has no such read: its catalogue is exactly 84 default-authorized actions, of which input.insert and input.replace only stage text, input.get and every block and history read are excluded by name, and the surface family only opens panels, so nothing it offers returns the grid text or a cell's link. Run af5975fa997f2c1fffcfcc2bd6d6d60f (2026-12-23T17:19:25Z, Warp.dmg sha256 727a732973121f3d23c1c766b73418e5290ac00672eb95201cfbf087799d0c94) decides Warp rows by screenshot and query reply alone. Only that spec was read, not the rest of Warp's client, so this row rests on the spec and the run's own screenshots rather than on any claim about its source; its hover tooltip needs a pointer the owned-host no-input rule forbids, and its logs and telemetry are not a default-launch reader.",
      ],
    ] as const
  ).map(([id, version, surface]) => ({
    kind: "term" as const,
    id,
    version,
    os: "macos",
    featureId: "extensions.osc8",
    reason: `Untestable (no way): ${surface} OSC 8 has no query form, and the plain probe only reads the cursor, which cannot verify link metadata. This records the observation surface, not whether the app stores the link.`,
  })),
  // #34529: iTerm2 3.7.10 asks before it hands the clipboard to a program. Seen as shipped in hosted run 52852495780
  // (picture 061b5f44ef14: "Share clipboard contents with app in terminal?"); the read got no answer.
  // Source at tag v3.7.10: sources/Pasting/PasteboardReporter.swift:32-39 picks never, always or ask. "Always" is
  // SecureUserDefaults.allowPaste (sources/Settings/SecureUserDefaults.swift:92), a file that counts only when root owns
  // it (:622-626); iTerm2 writes it "with administrator privileges" (:697-701), which asks for the password. So a run's
  // settings can only choose "never" (PasteboardReporter.swift:20). Ruled out: pressing the button, and writing that
  // file as root. OSC 52 write needs no permission and keeps its own result.
  ...["extensions.osc52-read", "extensions.osc52-clipboard"].map((featureId) => ({
    kind: "term" as const,
    id: "iterm2",
    version: "3.7.10",
    os: "macos",
    featureId,
    reason:
      "Untestable (no setup): iTerm2 asks before a program may read the clipboard. Allowing it for good needs an administrator’s password, so our test can’t get past the question.",
    reviewed: {
      on: "2026-12-30",
      build: "iTerm2 3.7.10, executable SHA-256 cd9f91eb8c5322a37f2a5f72d19f4aeffa7ef263175a2d126ef1a27ffa29f883",
    },
  })),
  // #34529 Piece 45 point 8 (@cpo/term Dec 31): Warp v0.2026.12.09.08.19.stable_01 on macOS (closed-source;
  // executable SHA-256 db9dd4b5349d8befcde377de0141c800b1b786b5fb0d18a59e5b05d083276941, Warp.dmg SHA-256
  // 727a732973121f3d23c1c766b73418e5290ac00672eb95201cfbf087799d0c94) has no observable surface for OSC 176,
  // 3008 or 666: no terminal reply, no window change, no default-launch parser log, write-only launch YAML,
  // and warpctrl (warpdotdev/warp #12327, specs/warp-control-cli/PRODUCT.md) is off by default on Stable with
  // no app-id, context or termprop read among its 84 default-authorized actions.
  ...(
    [
      ["extensions.osc176-app-id", "an application id (OSC 176)"],
      ["extensions.osc3008-context", "a systemd context (OSC 3008)"],
      ["extensions.osc666-termprop", "a terminal property (OSC 666)"],
    ] as const
  ).map(([featureId, what]) => ({
    kind: "term" as const,
    id: "warp",
    version: "v0.2026.12.09.08.19.stable_01",
    os: "macos",
    featureId,
    reason: `Untestable (no way): Warp v0.2026.12.09.08.19.stable_01 on macOS (Warp.dmg SHA-256 727a73297312) offers no way to read back ${what}. It gives no reply, changes nothing on screen, writes no default parser log, and its launch config is write-only while warpctrl is off by default with no read for this state.`,
    reviewed: {
      on: "2026-12-31",
      build:
        "Warp v0.2026.12.09.08.19.stable_01, executable SHA-256 db9dd4b5349d8befcde377de0141c800b1b786b5fb0d18a59e5b05d083276941, Warp.dmg SHA-256 727a732973121f3d23c1c766b73418e5290ac00672eb95201cfbf087799d0c94",
    },
  })),
  // #34529 Piece 97 Part B (@cpo/term Dec 31): Warp v0.2026.12.09.08.19.stable_01 on macOS (executable SHA-256
  // db9dd4b5349d8befcde377de0141c800b1b786b5fb0d18a59e5b05d083276941, Warp.dmg SHA-256
  // 727a732973121f3d23c1c766b73418e5290ac00672eb95201cfbf087799d0c94; no release tag in warpdotdev/warp — checked
  // newest commit before build date 7c3f1f9e7850e430c13d478f3bd73f0826c24829, 2026-12-09T04:05:34Z):
  // - Running program guard: app/src/terminal/model/blocks.rs:4037-4044 returns immediately when
  //   active_block().state() != BlockState::BeforeExecution, so every running program (including our test) has
  //   OSC 133 A, B and P ignored.
  // - Between commands (BeforeExecution) as delivered (terminal.input.honor_ps1 default false,
  //   app/src/terminal/session_settings.rs:299-308):
  //   * Action: none externally (app/src/terminal/model/block.rs:3373-3395 updates only internal prompt grids).
  //   * Display: app/src/terminal/block_list_element.rs:3345,2554-2565 paints Warp's own label_element and skips
  //     rprompt_grid; app/src/terminal/model/header_grid.rs:30-69 routes Initial prompt text only into hidden
  //     prompt_grid (used for the PS1 preview modal, never drawn in the pane).
  //   * Report: no PTY reply, no warpctrl prompt-grid read, and default LevelFilter::Info
  //     (crates/warp_logging/src/native.rs:600-620) logs nothing (opt-in RUST_LOG=warp_terminal::model::ansi=debug
  //     logs parse-time Received prompt marker at crates/warp_terminal/src/model/ansi/mod.rs:1020-1026, which does
  //     not show an effect).
  // - Honest caveat: between commands, text between 133;P/A and 133;B goes to a hidden prompt grid that Warp does
  //   not draw (header_grid.rs:30-69), which only the shell's own prompt could bring about.
  // extensions.semantic-prompts is NOT listed here: it stays Unsupported (No) by 133 C and D unhandled beside A/B.
  ...(
    [
      ["extensions.osc133-a", "OSC 133;A"],
      ["extensions.osc133-b", "OSC 133;B"],
      ["extensions.osc133-p", "OSC 133;P"],
    ] as const
  ).map(([featureId, mark]) => ({
    kind: "term" as const,
    id: "warp",
    version: "v0.2026.12.09.08.19.stable_01",
    os: "macos",
    featureId,
    reason: `Untestable (no way): Warp reads this mark only in the shell's own prompt, not from a running program. Warp v0.2026.12.09.08.19.stable_01 on macOS (Warp.dmg SHA-256 727a73297312; warpdotdev/warp commit 7c3f1f9e7850) ignores ${mark} while a command runs (blocks.rs:4037-4044), and between commands with default honor_ps1=false (session_settings.rs:299-308) draws its own prompt instead (block_list_element.rs:2554-2565,3345) with no external action, PTY reply, or default log (block.rs:3373-3395, native.rs:600-620); text between P/A and B goes only to a hidden prompt grid Warp doesn't draw (header_grid.rs:30-69), which only the shell's own prompt could bring about. Warp publishes no source tag for this build; that commit is the newest public one before it, and we assume the build matches it.`,
    reviewed: {
      on: "2026-12-31",
      build:
        "Warp v0.2026.12.09.08.19.stable_01, executable SHA-256 db9dd4b5349d8befcde377de0141c800b1b786b5fb0d18a59e5b05d083276941, Warp.dmg SHA-256 727a732973121f3d23c1c766b73418e5290ac00672eb95201cfbf087799d0c94",
    },
  })),
  // #34529 Piece 45 point 9b (@cpo/term 7b5e5958, 2026-12-31): five macOS notification rows where the app
  // cannot post a system notification until a person presses Allow at macOS's prompt.
  // iTerm2 3.7.10 OSC 777 is measured instead via iTerm2's debug log (ITERM2_DEBUG_LOG_PROBES: VT100XtermParser.m:301-355
  // has no 777 branch -> VT100_NOTSUPPORT). VS Code and Cursor OSC 9 stay open per Piece 38 C.
  ...(
    [
      [
        "iterm2",
        "3.7.10",
        ["extensions.notifications"] as const,
        "iTerm2 3.7.10, executable SHA-256 cd9f91eb8c5322a37f2a5f72d19f4aeffa7ef263175a2d126ef1a27ffa29f883",
      ],
      [
        "terminal-app",
        "2.15",
        ["extensions.notifications", "extensions.osc777-notify"] as const,
        "Terminal.app 2.15 (470.2): exercised on macOS 26.6.2 build 25G83 (CDHash arm64 113489a0, x86_64 df446fa4, Terminal.sdef SHA-256 efc515ec); Terminal.sdef (efc515ecd1be) and MainMenu.nib compared unchanged on macOS 26.7.3 build 25G342 (executable SHA-256 dc8af3c42d67, CDHash arm64 7616c741d6e8 / x86_64 bfb1cab192a8) on 2026-12-31 by @cpo/term",
      ],
      [
        "warp",
        "v0.2026.12.09.08.19.stable_01",
        ["extensions.notifications", "extensions.osc777-notify"] as const,
        "Warp v0.2026.12.09.08.19.stable_01, executable SHA-256 db9dd4b5349d8befcde377de0141c800b1b786b5fb0d18a59e5b05d083276941, Warp.dmg SHA-256 727a732973121f3d23c1c766b73418e5290ac00672eb95201cfbf087799d0c94",
      ],
    ] as const
  ).flatMap(([id, version, featureIds, build]) =>
    featureIds.map((featureId) => ({
      kind: "term" as const,
      id,
      version,
      os: "macos",
      featureId,
      reason:
        "Untestable (no setup): macOS asks the person before an app may show notifications. Our test never presses Allow, so it can't see whether this command would show one.",
      reviewed: {
        on: "2026-12-31",
        build,
      },
    })),
  ),
  // 34596 (REVISION 3): a no-setup reason, not a no-way one.
  ...["extensions.osc133-d", "extensions.semantic-prompts"].map((featureId) => ({
    kind: "term" as const,
    id: "ghostty",
    version: "1.4.0",
    os: "macos",
    featureId,
    pending:
      "This run did not record Ghostty command-finish notifications with notify-on-command-finish enabled or read the marks needed to decide the full prompt cycle.",
  })),
  {
    kind: "term",
    id: "kitty",
    version: "0.49.2",
    os: "linux",
    featureId: "extensions.osc133-p",
    reason:
      "Untestable (no way): Kitty 0.49.2 has no OSC 133 P arm in its prompt-mark parser and logs no command-specific refusal for an unknown letter on handled OSC 133. Read tag v0.49.2 kitty/vt-parser.c:630-638, kitty/screen.c:3589-3612 (switches on A, C, D only) and docs/shell-integration.rst:438-440 (Kitty uses 133;A;k=s for secondary prompts).",
  },
  // #34529 Piece 56B: Kitty 0.51.1 OSC 133 P is measured directly through the same kitty-prompt reader as 133 A.
  {
    kind: "term",
    id: "kitty",
    version: "0.51.1",
    os: "linux",
    featureId: "extensions.osc133-p",
    reader: "kitty-prompt",
  },
  ...["0.49.2", "0.51.1"].flatMap((version) =>
    ["extensions.osc133-a", "extensions.osc133-c", "extensions.osc133-d", "extensions.semantic-prompts"].map(
      (featureId) => ({
        kind: "term" as const,
        id: "kitty",
        version,
        os: "linux",
        featureId,
        reader: "kitty-prompt" as const,
      }),
    ),
  ),
  // 33628 (@cto 1957): Kitty's OSC 7 report, read through a background launch with --cwd=last_reported.
  { kind: "term", id: "kitty", version: "0.49.2", os: "linux", featureId: "extensions.osc7-cwd", reader: "kitty-cwd" },
  { kind: "term", id: "kitty", version: "0.51.1", os: "linux", featureId: "extensions.osc7-cwd", reader: "kitty-cwd" },
  // #34529 Piece 56A: WezTerm 0-unstable-2026-12-10 reads all six OSC 133 rows through pane:get_semantic_zones().
  ...WEZTERM_ZONES_FEATURES.map((featureId) => ({
    kind: "term" as const,
    id: "wezterm",
    version: WEZTERM_ZONES_VERSION,
    os: "linux",
    featureId,
    reader: "wezterm-zones" as const,
  })),
  ...WEZTERM_LINUX_SEMANTIC_BUILDS.filter(({ version }) => version !== WEZTERM_ZONES_VERSION).flatMap(
    ({ version, rev }) =>
      ["extensions.osc133-a", "extensions.osc133-b", "extensions.osc133-c", "extensions.osc133-p"].map((featureId) => ({
        kind: "term" as const,
        id: "wezterm",
        version,
        os: "linux",
        featureId,
        reason: `Untestable (no way): WezTerm ${version} parses OSC 133 A/B/C/P into Rust SemanticZone state with no wezterm cli semantic-zone readback and no unknown-OSC log line. Read e2a98e1b8af1..${rev} wezterm-escape-parser/src/osc.rs:500,750-830, term/src/terminalstate/performer.rs:867-908, term/src/terminalstate/mod.rs:2831 (get_semantic_zones) and wezterm/src/cli/ (byte-identical through rev ${rev}; get-text outputs text/escapes without zones). Injecting a custom Lua user-var-changed script into target launch configuration to dump pane:get_semantic_zones() is not a default-launch reader.`,
      })),
  ),
  ...TMUX_LINUX_BUILDS.map(({ version, sha256 }) => ({
    kind: "mux",
    id: "tmux",
    version,
    os: "linux",
    featureId: "extensions.osc633-e",
    reason: `Untestable (no way): tmux ${version} has no OSC 633 handler, drops OSC 633 E in the debug-only unknown-OSC default of its input parser, and exposes no stored command-line string in capture-pane -R or formats. Read in tmux-${version}.tar.gz (SHA256 ${sha256}): input_exit_osc at input.c:2699-2777 dispatches 133 and not 633, cmd-capture-pane.c:132-160 reports row flags without an explicit E command-line field, and the run image keeps no -v server log.`,
  })),
  // #32948 (@cto f400853c): 6 Linux App and mux OSC 8 hyperlink declarations at their exact pinned versions.
  {
    kind: "mux",
    id: "screen",
    version: "5.0.2",
    os: "linux",
    featureId: "extensions.osc8",
    reason:
      "Untestable (no way): GNU Screen 5.0.2 drops OSC 8 without storing, forwarding or reporting a hyperlink. Read StringEnd in ansi.c:1237-1289 in screen-5.0.2.tar.gz (SHA256 ca9a2c7e): OSC 8 is outside Screen's accepted OSC 83 and title/colour list (0, 1, 2, 11, 20, 39, 49) and hits the non-title break at :1288-1289 without calling SetXtermOSC.",
  },
  ...XTERM_LINUX_412_ONLY.map(({ version, sha256, codes, dispatch, unknown, colours }) => ({
    kind: "term",
    id: "xterm",
    version,
    os: "linux",
    featureId: "extensions.osc8",
    reason: `Untestable (no way): xterm ${version} has no OSC 8 hyperlink handler, cell storage or public readback. Read the complete do_osc dispatch in misc.c:${dispatch}, numeric OSC aliases at ${codes} and colour codes at ptyx.h:${colours}-${colours + 20} in xterm-${version}.tgz (SHA256 ${sha256}); OSC 8 reaches the unnamed default TRACE at misc.c:${unknown}-${unknown + 2}.`,
  })),
  {
    kind: "term",
    id: "alacritty",
    version: "0.17.0",
    os: "linux",
    featureId: "extensions.osc8",
    reason:
      "Untestable (no way): Alacritty 0.17.0 parses OSC 8 hyperlinks via locked VTE 0.15.0 (ansi.rs:1329-1525, crate SHA256 a5924018406ce0063cd67f8e008104968b74b563ee1b85dde3ed1f7cb87d3dbd) into internal CellExtra.hyperlink state in alacritty_terminal 0.26.0 (alacritty/Cargo.toml:3,13-15 SHA256 ccbe547a224e9a13d3a08e6cd24f2c1fd1c92c28e02eda9324c14892244238ff; crate SHA256 bda177466b9524d59f1b12f0dd30b68696788e9992a7e959021c4a0ed96fcf59; src/term/mod.rs:1874-1877, src/term/cell.rs:40-98,128,202-221), with no public IPC, CLI, escape-query or non-trace log readback (alacritty/src/cli.rs:256-266 and polling/ipc.rs:62-88 expose only CreateWindow, Config and GetConfig).",
  },
  {
    kind: "term",
    id: "ghostty",
    version: "1.4.0",
    os: "linux",
    featureId: "extensions.osc8",
    reason:
      "Untestable (no way): Ghostty 1.4.0 parses OSC 8 hyperlinks into internal page state with no public CLI, IPC, escape-query or non-debug log readback on default launch. Read tag v1.4.0 (ghostty-xpli4r8n1mqrzhbgxmkj4jfbpsjsqm3m-derived-source-tar, SHA256 d692bb9b) src/terminal/osc.zig:103-110,1160, src/terminal/osc/parsers/hyperlink.zig:9-57 and src/terminal/Screen.zig:2848-2945 (page.hyperlink_set and page.hyperlink_map); ScreenFormatter VT/HTML hyperlink serialization (src/terminal/formatter.zig:1574-1693) is invoked only for interactive GUI selections (src/Surface.zig:2338-2430,5923-5941).",
  },
  {
    kind: "term",
    id: "kitty",
    version: "0.49.2",
    os: "linux",
    featureId: "extensions.osc8",
    pending:
      "This run saved no OSC 8 text export from Kitty 0.49.2: the bytes the reader was written against came from a 0.51.1 export only, so 0.49.2 waits for an export of its own before its row can claim one.",
  },
  {
    kind: "term",
    id: "kitty",
    version: "0.51.1",
    os: "linux",
    featureId: "extensions.osc8",
    reader: "osc8" as const,
  },
  ...WEZTERM_LINUX_SEMANTIC_BUILDS.map(({ version }) => ({
    kind: "term" as const,
    id: "wezterm",
    version,
    os: "linux",
    featureId: "extensions.osc8",
    reader: "osc8" as const,
  })),
] as const

/** A prerequisite read from this terminal child's current environment, with no address value retained. */
export function readSessionBus(env: NodeJS.ProcessEnv = process.env) {
  const address = env.DBUS_SESSION_BUS_ADDRESS ? ("present" as const) : ("absent" as const)
  const uid = process.getuid?.()
  const directory = env.XDG_RUNTIME_DIR ?? (uid === undefined ? undefined : `/run/user/${uid}`)
  const path = directory === undefined ? undefined : join(directory, "bus")
  let socket: { path: string | undefined; outcome: "present" | "absent" | "error"; code?: string }
  if (path === undefined) {
    socket = { path, outcome: "error", code: "UID_UNAVAILABLE" }
  } else {
    try {
      statSync(path)
      socket = { path, outcome: "present" }
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      socket = {
        path,
        outcome: code === "ENOENT" || code === "ENOTDIR" ? "absent" : "error",
        code: code ?? "UNKNOWN_STAT_ERROR",
      }
    }
  }
  return { observedAt: new Date().toISOString(), address, socket }
}

/**
 * A prepared reason decides a place only with its review. Without one a test that ends with no result, cut off or
 * without a reader, stays open with its own reason (#34529).
 */
const decides = (row: AppSemanticCapability): row is AppSemanticCapability & { reason: string } =>
  row.reason !== undefined && row.reviewed !== undefined

/** Only audited exact subjects select a declaration; another version has no answer. */
export function appSemanticDeclarations(
  subject: Pick<ProbeSubject, "kind" | "id" | "version" | "os">,
  sessionBus?: ReturnType<typeof readSessionBus>,
  rows: readonly AppSemanticCapability[] = declarations,
  options?: { readonly hasOsc8ClickReader?: boolean; readonly hasCmuxShellMarksReader?: boolean },
): Readonly<Record<string, string>> {
  return Object.fromEntries(
    rows
      .filter(
        (row): row is AppSemanticCapability & { reason: string } =>
          decides(row) &&
          row.kind === subject.kind &&
          row.id === subject.id &&
          row.version === subject.version &&
          row.os === subject.os &&
          !(options?.hasOsc8ClickReader === true && row.featureId === "extensions.osc8") &&
          !(
            options?.hasCmuxShellMarksReader === true &&
            row.id === "cmux" &&
            row.os === "macos" &&
            CMUX_SHELL_MARK_FEATURES.has(row.featureId)
          ) &&
          (!("requiresMissingSessionBus" in row) ||
            (sessionBus?.address === "absent" && sessionBus.socket.outcome === "absent")),
      )
      .map((row) => [
        row.featureId,
        "requiresMissingSessionBus" in row
          ? `${row.reason} This run has no DBUS_SESSION_BUS_ADDRESS and stat(${sessionBus?.socket.path}) returned ${sessionBus?.socket.code}; no session bus is available to read the notification.`
          : row.reason,
      ]),
  )
}

/**
 * The reviewed versions of this exact App and OS when the measured version has no reviewed row of its own (34555).
 * Without it a version bump reads as "No semantic reader for this App" on every cell (34534); undefined otherwise.
 */
export function declarationDrift(
  subject: Pick<ProbeSubject, "kind" | "id" | "version" | "os">,
): { measured: string; reviewed: string[] } | undefined {
  const sameApp = declarations.filter(
    (row) => decides(row) && row.kind === subject.kind && row.id === subject.id && row.os === subject.os,
  )
  if (subject.version === undefined || sameApp.some((row) => row.version === subject.version)) return undefined
  const reviewed = [...new Set(sameApp.map((row) => row.version))].sort()
  return reviewed.length === 0 ? undefined : { measured: subject.version, reviewed }
}

/** One file-custody owner for App reports, outer commands and a not-yet-created native reply. */
export function openAppCommandLog(capture: string, pendingReplyPath?: string) {
  const log = pendingReplyPath ?? join(dirname(capture), "daemon.log")
  // The ordinary daemon log is an expected existing resource: only a specifically selected reply
  // may still be absent before its extension answers. Once seen, that file's identity is pinned too.
  let identity = pendingReplyPath === undefined ? statSync(log) : undefined
  const inspect = () => {
    try {
      return statSync(log)
    } catch (error) {
      if (
        pendingReplyPath !== undefined &&
        identity === undefined &&
        (error as NodeJS.ErrnoException).code === "ENOENT"
      ) {
        return undefined
      }
      throw error
    }
  }
  const mark = () => {
    const now = inspect()
    if (now === undefined) return 0
    if (identity !== undefined && (now.dev !== identity.dev || now.ino !== identity.ino)) {
      throw new Error("Owned App log rotated")
    }
    identity ??= now
    return now.size
  }
  return {
    mark,
    async read(offset: number, artifact: string, complete: (text: string) => number | undefined) {
      const deadline = Date.now() + 5000
      let text = ""
      const retain = (end: number, completed: boolean) => {
        const bytes = Buffer.from(text.slice(0, end))
        const path = join(capture, artifact)
        writeFileSync(path, bytes)
        return { complete: completed, offset, endOffset: offset + bytes.length, path, text: bytes.toString("utf8") }
      }
      do {
        const now = inspect()
        if (now !== undefined) {
          identity ??= now
          if (now.dev !== identity.dev || now.ino !== identity.ino || now.size < offset) {
            throw new Error("Owned App log changed identity or truncated")
          }
          text = readFileSync(log).subarray(offset).toString("utf8")
          const end = complete(text)
          if (end !== undefined) return retain(end, true)
        }
        await Bun.sleep(25)
      } while (Date.now() < deadline)
      return retain(text.length, false)
    },
  }
}

// These are command reports, not a second terminal emulator. Only the qualified
// four invocation-bound paint-witness roundtrips bound this callback's command phases.
function muxSgrCommandPhases(text: string, nonce: string): OuterCommandScan<[string[], string[], string[], string[]]> {
  const commands: [string[], string[], string[], string[]] = [[], [], [], []]
  const unknown: string[] = []
  let phase: 0 | 1 | 2 | 3 = 0
  let witnesses = 0
  let cleared = false
  let start: number | undefined
  let row: number | undefined
  let column: number | undefined
  let error: string | undefined
  for (const match of text.matchAll(/([^\n]*)\n/g)) {
    const line = match[0].slice(0, -1)
    const position = /^screen_cursor_position (\d+) (\d+)$/.exec(line)
    // Screen 5.0.3 reaches the witness cell by relative motion (cursor up, then backspace), never an absolute
    // position (#33630); a move from an unknown position stays unknown, and the top row stops cursor up.
    const relative = /^screen_cursor_(up2|forward) (\d+)$/.exec(line)
    if (position) {
      row = Number(position[1])
      column = Number(position[2])
    } else if (relative) {
      const count = Number(relative[2])
      if (relative[1] === "up2") row = row === undefined ? undefined : Math.max(1, row - count)
      else column = column === undefined ? undefined : column + count
    } else if (line.startsWith("screen_cursor_")) {
      row = undefined
      column = undefined
    } else if (line === "screen_backspace") {
      column = column !== undefined && column > 1 ? column - 1 : undefined
    } else if (line === "screen_carriage_return") {
      column = 1
    } else if (line === "screen_linefeed") {
      row = row === undefined ? undefined : row + 1
    } else if (start !== undefined && line.startsWith("select_graphic_rendition")) {
      const parameters = /^select_graphic_rendition ([0-9;:]+)$/.exec(line)?.[1]
      if (!parameters || !/^(?:\d+(?::\d+)*)(?:;\d+(?::\d+)*)*$/.test(parameters)) {
        error = `Unrecognized outer SGR command report: ${line}`
      } else if (
        /^38:2:\d{1,3}:\d{1,3}:\d{1,3}$/.test(parameters) &&
        parameters
          .split(":")
          .slice(2)
          .every((channel) => Number(channel) <= 255)
      ) {
        // tmux repaints its foreground between witnesses. These three operands are colour channels, never attributes.
        continue
      } else if (parameters.split(";").some((value) => [38, 48, 58].includes(Number(value.split(":")[0])))) {
        error = `Extended-colour outer SGR command report cannot identify attribute forwarding: ${line}`
      } else {
        commands[phase].push(
          ...parameters.split(";").map((value) => (value === "21" ? "4:2" : value === "4:1" ? "4" : value)),
        )
      }
    } else if (line.startsWith("draw ")) {
      // Zellij draws the rest of the line with it, so its text ends in blanks, and clearing the first cell draws the
      // witness again with a blank in front (#34529, run c3745ce3).
      const drawn = line.slice(5)
      const value = drawn.trimEnd() || " "
      if (row === 1 && column === 1) {
        const full = /^([0-3])-([a-f0-9]{24})$/.exec(value)
        if (start === undefined && full?.[1] === "0" && full[2] === nonce) start = match.index
        if (start !== undefined) {
          if ((value === " " || value === ` -${nonce}`) && witnesses === 1) cleared = true
          const matches = full?.[1] === String(phase) && full[2] === nonce
          if (matches && witnesses === 0) {
            witnesses = 1
          } else if (witnesses === 1 && cleared && (matches || value === String(phase))) {
            witnesses = 0
            cleared = false
            if (phase === 3) {
              return { commands, error, start, end: match.index + match[0].length, unknown: named(unknown) }
            }
            phase = phase === 0 ? 1 : phase === 1 ? 2 : 3
          } else if (full && !matches) {
            error = `Outer SGR command read encountered a different invocation or phase witness: ${value}`
          }
        }
      }
      column = column === undefined ? undefined : column + Array.from(drawn).length
    } else if (start !== undefined) {
      unknown.push(line)
    }
  }
  return { commands, error, start, end: undefined, unknown: named(unknown) }
}

/** Record lines inside a probe's window that its matcher does not know: counted and named (@cto 1818f9ec). */
type UnknownRecordLines = { count: number; lines: string[] }
const named = (lines: string[]): UnknownRecordLines => ({ count: lines.length, lines })

type OuterCommandScan<Commands> = {
  commands: Commands
  error?: string
  start?: number
  /** End of this invocation's window in the record, once the matcher has seen it close. */
  end?: number
  unknown: UnknownRecordLines
}

/** One invocation's plan, read from the callback's own writes. */
type OuterCommandPlan = {
  nonce: string
  scan(text: string): OuterCommandScan<unknown>
  /** "deadline": the reader's deadline closes a window the matcher could not close early. */
  window: "matched" | "deadline"
  /** The measured target, or a named failure for an expected line that is missing. */
  decide(scan: OuterCommandScan<unknown>): {
    target: string
    targetSent: boolean
    /** A row whose grade needs more than target-sent (reverse video, #33630) reads these from the measured read. */
    findings?: Readonly<Record<string, boolean>>
    /** What came through beside the printed text (#34529). */
    passedOn?: "title" | "title-by-setting"
  }
}

/** A per-probe phase matcher over the outer terminal's command record. */
type OuterCommandMatcher = {
  label: string
  artifact: string
  /** Read the log from the start of the run, for a state the multiplexer set before this row. */
  fromStart?: true
  /** `mux`: tmux passes a title on only with set-titles, and Screen takes no mouse reports for itself. */
  plan(writes: readonly string[], mux: string | undefined): OuterCommandPlan
}

const sgrPaintMatcher: OuterCommandMatcher = {
  label: "SGR",
  artifact: "mux-sgr",
  plan(writes) {
    const paint = /^\x1b\[0m\x1b\[2J\x1b\[3;3H((?:\x1b\[[0-9;:]*m)*)([^\x1b]*)\x1b\[0m\x1b\[2;1H\x1b\[1;1H $/
    const phases = writes
      .flatMap((value) => {
        const match = paint.exec(value)
        return match ? [{ sequence: match[1], sample: match[2] }] : []
      })
      .slice(0, 4)
    const target = /^\x1b\[([0-9:]+)m$/.exec(phases[1]?.sequence ?? "")?.[1]
    const handled = /^\x1b\[([47])m$/.exec(phases[3]?.sequence ?? "")?.[1]
    if (
      phases.length !== 4 ||
      phases[0]?.sequence !== "" ||
      phases[2]?.sequence !== "\x1b[99m" ||
      !target ||
      !handled ||
      phases.some((phase) => phase.sample !== phases[0]?.sample)
    ) {
      throw new Error("Outer SGR command read cannot join the four controlled paint phases")
    }
    const witnesses = writes
      .flatMap((value) => {
        const match = /^\x1b\[1;1H([0-3])-([a-f0-9]{24})$/.exec(value)
        return match ? [{ phase: match[1], nonce: match[2] }] : []
      })
      .slice(0, 8)
    const nonce = witnesses[0]?.nonce
    if (
      !nonce ||
      witnesses.length !== 8 ||
      witnesses.some((entry, index) => entry.nonce !== nonce || entry.phase !== String(Math.floor(index / 2)))
    ) {
      throw new Error("Outer SGR command read has no unique same-run phase witnesses")
    }
    return {
      nonce,
      window: "matched",
      scan: (text) => muxSgrCommandPhases(text, nonce),
      decide(scan) {
        const commands = scan.commands as [string[], string[], string[], string[]]
        if (!commands[3].includes(handled)) throw new Error("Outer SGR handled control was not forwarded")
        const normalizedTarget = target === "21" ? "4:2" : target === "4:1" ? "4" : target
        return { target: normalizedTarget, targetSent: commands[1].includes(normalizedTarget) }
      },
    }
  },
}

/** The log can't show a gap: it lacks the printed text, any command passed on beside it, or a state the row needs. */
class NoPrintedControl extends Error {}

/** The run names its outer terminal, and this reader is not made for that terminal or its version. */
class NoOuterReader extends Error {}

/**
 * One target, then two controls that carry this invocation's name, as whole lines of the outer log (#34529): a printed
 * text and the window title. The callback writes the target FIRST (@cto 33919 condition 3), so once the text is drawn
 * everything passed on before it is in the log too. A No needs the text, plus one command passed on the same way: the
 * title. Herdr and tmux show it only because a setting of the run asks for it, and the reading says so; without that
 * setting the row stays open. A target line anywhere in the window means it was passed on, however late it came.
 */
function controlTargetMatcher(spec: {
  label: string
  /** An exact log line (OSC 22), or a pattern for a line whose form depends on the version. */
  target: { write: string; line?: string; match?: RegExp }
  otherForm?: RegExp
  artifact?: string
  /**
   * A gap counts only when the log shows who makes the wheel's arrow keys (mode 1007): the multiplexer, with mouse
   * reports switched on in the outer terminal, or in Screen that terminal itself, with the row's own mouse mode switched
   * on there and off again.
   */
  mouseReports?: true
  /** Other lines the grade needs, by name: whether each came before the printed text. */
  also?: Readonly<Record<string, RegExp>>
}): OuterCommandMatcher {
  const { line: targetLine, match: targetPattern } = spec.target
  if (targetLine === undefined && targetPattern === undefined) {
    throw new Error(`Outer ${spec.label} matcher has neither a target line nor a target pattern`)
  }
  const isTargetLine = (line: string): boolean =>
    targetLine === undefined ? targetPattern?.test(line) === true : line === targetLine
  // The command word an exact target line names, or the row's own name when the line is shape-dependent.
  const targetName = targetLine === undefined ? spec.label : targetLine.slice(0, targetLine.lastIndexOf(" "))
  const names = (writes: readonly string[], write: RegExp) => writes.flatMap((value) => write.exec(value)?.[1] ?? [])
  return {
    label: spec.label,
    artifact: spec.artifact ?? "mux-commands",
    ...(spec.mouseReports && { fromStart: true as const }),
    plan(writes, mux) {
      const titleBySetting = mux === "tmux"
      const [nonce, ...others] = names(writes, MUX_TITLE_CONTROL_WRITE)
      const [printed, ...otherTexts] = names(writes, MUX_PRINTED_CONTROL_WRITE)
      if (nonce === undefined || printed !== nonce || others.length + otherTexts.length > 0) {
        throw new Error(`Outer ${spec.label} trace needs one printed text and one title of the same name`)
      }
      const at = writes.findIndex((value) => MUX_PRINTED_CONTROL_WRITE.test(value))
      if (!writes.slice(0, at).includes(spec.target.write)) {
        throw new Error(`Outer ${spec.label} trace has no target write before its printed text`)
      }
      // Zellij puts its session's name in front of the title, Herdr its host and its workspace.
      const title = new RegExp(`^set_title (?:(\\S+: )?\\S+ \\| )?${nonce}$`)
      return {
        nonce,
        window: "deadline",
        scan(text) {
          const unknown: string[] = []
          const seen: {
            control?: number
            title?: number
            titleBySetting?: number
            target?: number
            mouse?: boolean
            also?: Record<string, boolean>
          } = {}
          const mouse = new Set<string>()
          let switched = false
          const also = new Set<string>()
          for (const match of text.matchAll(/([^\n]*)\n/g)) {
            const line = match[1] ?? ""
            const titled = title.exec(line)
            const [, off, mode] = /^screen_(re)?set_mode (1000|1002|1003) 1$/.exec(line) ?? []
            if (mode !== undefined && seen.control === undefined) {
              if (off) mouse.delete(mode)
              else {
                mouse.add(mode)
                switched = true
              }
            }
            if (seen.control === undefined) {
              for (const [name, pattern] of Object.entries(spec.also ?? {})) if (pattern.test(line)) also.add(name)
            }
            if (line.startsWith("draw ") && line.slice(5).trim() === nonce) seen.control ??= match.index
            else if (titled) {
              seen[titled[1] === undefined && !titleBySetting ? "title" : "titleBySetting"] ??= match.index
            } else if (isTargetLine(line)) seen.target ??= match.index
            else unknown.push(line)
          }
          if (spec.mouseReports) seen.mouse = mux === "screen" ? switched && mouse.size === 0 : mouse.size > 0
          if (spec.also) seen.also = Object.fromEntries(Object.keys(spec.also).map((name) => [name, also.has(name)]))
          return { commands: seen, start: seen.target ?? seen.control, unknown: named(unknown) }
        },
        decide(scan) {
          const seen = scan.commands as {
            control?: number
            title?: number
            titleBySetting?: number
            target?: number
            mouse?: boolean
            also?: Record<string, boolean>
          }
          // A target passed on in another form (terminator, parameter, name) is not "did not send"
          // (@cto 18d11184). For an exact line the command word is its tokens before the value; a pattern row
          // names its own other form.
          const other =
            targetLine === undefined
              ? scan.unknown.lines.find((line) => spec.otherForm?.test(line) ?? false)
              : scan.unknown.lines.find((line) => line.startsWith(`${targetName} `))
          if (seen.target === undefined && other !== undefined) {
            throw new Error(`Outer command record has ${targetName} in another form than the target line: ${other}`)
          }
          const passedOn =
            seen.title !== undefined ? "title" : seen.titleBySetting !== undefined ? "title-by-setting" : undefined
          if (seen.target === undefined && seen.control === undefined) {
            throw new NoPrintedControl(
              `The outer terminal's log doesn't show the text printed after ${spec.label}, so a missing ${spec.label} says nothing`,
            )
          }
          if (seen.target === undefined && passedOn === undefined) {
            throw new NoPrintedControl(
              `The outer terminal's log shows the text printed after ${spec.label}, but not the title sent with it, so a missing ${spec.label} says nothing`,
            )
          }
          if (seen.target === undefined && seen.mouse === false) {
            throw new NoPrintedControl(
              mux === "screen"
                ? "The outer terminal's log doesn't show the mouse mode switched on and off again before the wheel, so who made the arrow keys is open"
                : "The outer terminal's log doesn't show that the multiplexer had mouse reports switched on, so the arrow keys may come from the terminal around it",
            )
          }
          return {
            target: targetLine ?? spec.label,
            targetSent: seen.target !== undefined,
            ...(passedOn && { passedOn }),
            ...(seen.also && { findings: seen.also }),
          }
        },
      }
    },
  }
}

/**
 * #33630 (@cto 7cacdfb5, @cpo/term 2bbd1a0c): Screen's reverse video, read between the row's start, title control A and
 * title control B. The arm's expected frame writes A, ESC[?5l, B, after the target frame that set ESC[?5h. Before A: is
 * DEC mode 5 still held at the outer terminal (a set then reset, Screen's flash, is not), and did Screen redraw cells in
 * SGR 7 (blank cells, or drawn cells only)? From A to B: did a reset reach the outer terminal, or did Screen redraw the
 * blank cells unreversed? The grade joins this with the row's own pixels (muxReverseVideoGrade).
 */
const TITLE_CONTROL_IN_WRITE = /\x1b\]2;tdv-title-([0-9a-f]{24})\x1b\\/g
const reverseVideoMatcher: OuterCommandMatcher = {
  label: "DEC mode 5 (reverse video)",
  artifact: "mux-outer-row",
  plan(writes) {
    const nonces = writes.flatMap((value) => [...value.matchAll(TITLE_CONTROL_IN_WRITE)].map((match) => match[1] ?? ""))
    const [a, b] = nonces
    if (nonces.length !== 2 || a === undefined || b === undefined) {
      throw new Error(`Outer reverse-video trace has ${nonces.length} title controls; two (A and B) are required`)
    }
    const at = writes.findIndex((value) => value.includes(`tdv-title-${a}`))
    if (!writes.slice(0, at).some((value) => value.includes("\x1b[?5h"))) {
      throw new Error("Outer reverse-video trace has no ESC[?5h write before its control A")
    }
    // kitty logs the whole title; Zellij puts its session name in front, just like controlTargetMatcher.
    const controlA = new RegExp(`^set_title (?:(\\S+: )?\\S+ \\| )?tdv-title-${a}$`)
    const controlB = new RegExp(`^set_title (?:(\\S+: )?\\S+ \\| )?tdv-title-${b}$`)
    const controlALabel = `set_title tdv-title-${a}`
    const controlBLabel = `set_title tdv-title-${b}`
    return {
      nonce: `tdv-title-${a}`,
      window: "deadline",
      scan(text) {
        const unknown: string[] = []
        const seen = {
          a: undefined as number | undefined,
          b: undefined as number | undefined,
          heldAtA: false,
          blankReversed: false,
          drawnReversed: false,
          restored: false,
          lateSet: false,
        }
        let held = false
        let reverse = false
        for (const match of text.matchAll(/([^\n]*)\n/g)) {
          const line = match[1] ?? ""
          if (controlA.test(line) && seen.a === undefined) {
            seen.a = match.index
            seen.heldAtA = held
            continue
          }
          if (controlB.test(line) && seen.a !== undefined && seen.b === undefined) {
            seen.b = match.index
            continue
          }
          unknown.push(line)
          if (seen.b !== undefined) continue
          const beforeA = seen.a === undefined
          if (/^screen_set_mode 5 /.test(line)) {
            if (beforeA) held = true
            else seen.lateSet = true
          } else if (/^screen_reset_mode 5 /.test(line)) {
            if (beforeA) held = false
            else seen.restored = true
          } else if (line.startsWith("select_graphic_rendition")) {
            for (const parameter of line
              .slice("select_graphic_rendition".length)
              .trim()
              .split(/[;\s]+/)) {
              if (parameter === "" || parameter === "0" || parameter === "27") reverse = false
              else if (parameter === "7") reverse = true
            }
          } else if (line.startsWith("draw ")) {
            const blank = line.slice("draw ".length).trim() === ""
            if (beforeA && reverse) {
              if (blank) seen.blankReversed = true
              else seen.drawnReversed = true
            } else if (!beforeA && !reverse && blank) {
              seen.restored = true
            }
          }
        }
        return { commands: seen, start: seen.a, unknown: named(unknown) }
      },
      decide(scan) {
        const seen = scan.commands as {
          a?: number
          b?: number
          heldAtA: boolean
          blankReversed: boolean
          drawnReversed: boolean
          restored: boolean
          lateSet: boolean
        }
        if (seen.a === undefined) {
          throw new Error(`Outer command record has no forwarding control line: ${controlALabel}`)
        }
        if (seen.b === undefined) {
          throw new Error(`Outer command record has control A but not the restore control B: ${controlBLabel}`)
        }
        return {
          target: "screen_set_mode 5",
          targetSent: seen.heldAtA,
          findings: {
            held: seen.heldAtA,
            blankReversed: seen.blankReversed,
            drawnOnly: seen.drawnReversed && !seen.blankReversed,
            restored: seen.restored,
            lateSet: seen.lateSet,
          },
        }
      },
    }
  },
}

/**
 * #33630 Slice B: an SGR line carrying a 58 group (or 59), in any parameter form. No direct kitty record of an SGR 58
 * write is retained, so the target is a pattern; a generous one can only turn "not forwarded" into "forwarded", which
 * reads To do, never a published result.
 */
const sgrGroupLine = (code: 58 | 59): RegExp =>
  new RegExp(`^select_graphic_rendition (?:[^;\\s]*;)*${code}(?::[^;\\s]*)?(?:;\\S*)?$`)
const underlineColourMatcher = (row: MuxOuterRow, code: 58 | 59): OuterCommandMatcher =>
  controlTargetMatcher({
    label: row.label,
    target: { write: row.write, match: sgrGroupLine(code) },
    artifact: "mux-outer-row",
  })

/**
 * What bare Kitty 0.51.1 logs for each command. Any line that names the command counts as passed on, in whatever form,
 * so a No never rests on a changed wording. 113 to 710: run 9b85b93a; 9;4 and 3008: run 0b7017ee (3008 by the parser of the same build, since the bare run never sends it).
 */
const kittyNames = (code: string): RegExp => new RegExp(`(?:Ignoring OSC|OSC escape code:) ${code}(?!\\d)`)
const OUTER_LOG_LINES: Readonly<Record<string, RegExp>> = {
  "extensions.osc9-progress": /^desktop_notify 9 /,
  "extensions.osc113-reset-pointer-fg": kittyNames("113"),
  "extensions.osc114-reset-pointer-bg": kittyNames("114"),
  "extensions.osc176-app-id": kittyNames("176"),
  "extensions.osc440-audio": kittyNames("440"),
  "extensions.osc555-flash": kittyNames("555"),
  "extensions.osc666-termprop": kittyNames("666"),
  "extensions.osc710-font-normal": kittyNames("710"),
  "extensions.osc3008-context": /^osc_context /,
}

/**
 * Titles and icon names, by step (#34529). GNU Screen writes each title three times (the name, an empty one, the name),
 * so what came after the pop is what stands between the last line of the second title and the first of the last one.
 */
const titleStepsMatcher = (label: string): OuterCommandMatcher => ({
  label,
  artifact: "mux-outer-title",
  plan(writes, mux) {
    const titleBySetting = mux === "tmux"
    const texts = writes.flatMap((value) => MUX_PRINTED_CONTROL_WRITE.exec(value)?.[1] ?? [])
    const text = texts[0]
    if (text === undefined || texts.length !== 1) throw new Error(`Outer ${label} trace needs one printed text`)
    const nonce = text.slice(text.lastIndexOf("-") + 1)
    const stepOf = new Map<string, MuxTitleStep>(MUX_TITLE_STEPS.map((step) => [muxTitleStepName(step, nonce), step]))
    const second = muxTitleStepName("second", nonce)
    if (!writes.some((value) => value.includes(second))) throw new Error(`Outer ${label} trace has no second name`)
    type Event = { kind: "title" | "icon" | "stack" | "text"; step?: MuxTitleStep; bySetting?: boolean }
    return {
      nonce,
      window: "deadline",
      scan(log) {
        const events: Event[] = []
        const unknown: string[] = []
        let start: number | undefined
        for (const match of log.matchAll(/([^\n]*)\n/g)) {
          const line = match[1] ?? ""
          const set = /^set_(title|icon) (?:((?:\S+: )?\S+) \| )?(.*)$/.exec(line)
          let event: Event | undefined
          if (set) {
            const step = stepOf.get(set[3] ?? "")
            // Zellij puts its session's name in front, Herdr its host and its workspace (with a colon).
            const bySetting = titleBySetting || set[2]?.includes(": ") === true
            event = { kind: set[1] === "title" ? "title" : "icon", ...(step && { step }), bySetting }
          } else if (line.startsWith("screen_manipulate_title_stack ")) event = { kind: "stack" }
          else if (line.startsWith("draw ") && line.slice(5).trim() === text) event = { kind: "text" }
          if (event === undefined || (event.kind !== "text" && event.step === undefined)) unknown.push(line)
          if (event === undefined) continue
          events.push(event)
          if (event.step !== undefined) start ??= match.index
        }
        return { commands: events, start, unknown: named(unknown) }
      },
      decide(scan) {
        const events = scan.commands as Event[]
        const at = (kind: Event["kind"], step: MuxTitleStep) =>
          events.findIndex((event) => event.kind === kind && event.step === step)
        const firstAt = at("title", "first")
        const secondAt = at("title", "second")
        const lastAt = at("title", "last")
        const lastSecond = events.findLastIndex((event) => event.kind === "title" && event.step === "second")
        const afterSecond =
          secondAt < 0
            ? []
            : events
                .slice(lastSecond + 1, lastAt < 0 ? undefined : lastAt)
                .filter((event) => event.kind === "title" || event.kind === "stack")
        const restored = afterSecond.some((event) => event.step === "first")
        const title = events.find((event) => event.kind === "title" && event.step !== undefined)
        return {
          target: label,
          targetSent: secondAt >= 0 || at("icon", "second") >= 0,
          findings: {
            first: firstAt >= 0 && (secondAt < 0 || firstAt < secondAt),
            made: events.some((event) => event.step === "made"),
            title: secondAt >= 0,
            icon: at("icon", "second") >= 0,
            restored,
            other: afterSecond.some((event) => event.step !== "first"),
            closed: lastAt >= 0 && events.some((event) => event.kind === "text"),
          },
          ...(title && { passedOn: title.bySetting ? ("title-by-setting" as const) : ("title" as const) }),
        }
      },
    }
  },
})

/** Rows whose target is a question: it is asked, not only written, and belongs to the row's writes as well. */
const ASKED_TARGETS = new Set(["extensions.osc52-read", "editing.decrqcra", "extensions.osc11-bg-color"])

const outerCommandMatchers: Readonly<Record<string, OuterCommandMatcher>> = {
  ...Object.fromEntries(Object.entries(MUX_TITLE_ROWS).map(([id, row]) => [id, titleStepsMatcher(row.label)])),
  ...Object.fromEntries(sgrProbes.map(({ id }) => [id, sgrPaintMatcher])),
  ...Object.fromEntries(
    Object.entries(MUX_OUTER_UNDERLINE_COLOUR_ROWS).map(([id, row]) => [
      id,
      underlineColourMatcher(row, id === "sgr.underline-color-reset" ? 59 : 58),
    ]),
  ),
  ...Object.fromEntries(
    Object.entries(MUX_OUTER_LOG_ROWS).map(([id, row]) => {
      const match = OUTER_LOG_LINES[id]
      if (!match) throw new Error(`No known log line for ${id}`)
      const standard = controlTargetMatcher({
        label: row.label,
        target: { write: row.write, match },
        artifact: "mux-outer-row",
      })
      if (id !== "extensions.osc9-progress") return [id, standard]
      // #34529 Piece 43 Step 6: Herdr 0.9.5 does not forward window titles as delivered, so it proves
      // outer forwarding via a same-run OSC 52 clipboard write + printed marker after whole-window capture.
      // Screen and Zellij keep the exact standard title+text matcher.
      const progressMatcher: OuterCommandMatcher = {
        label: row.label,
        artifact: "mux-outer-row",
        plan(writes, mux) {
          if (mux !== "herdr") return standard.plan(writes, mux)
          const clipMatches: Array<{ index: number; nonce: string; base64: string }> = []
          for (let i = 0; i < writes.length; i += 1) {
            const m = /^\x1b\]52;c;([A-Za-z0-9+/=]+)\x07$/.exec(writes[i]!)
            if (!m) continue
            let decoded: string
            try {
              decoded = Buffer.from(m[1]!, "base64").toString("utf8")
            } catch {
              continue
            }
            if (/^tdv-prog-[0-9a-f]{24}$/.test(decoded)) {
              clipMatches.push({ index: i, nonce: decoded, base64: m[1]! })
            }
          }
          if (clipMatches.length !== 1) {
            throw new Error(`Outer ${row.label} trace for Herdr needs exactly one OSC 52 clipboard control write`)
          }
          const { index: clipIndex, nonce, base64 } = clipMatches[0]!
          const printIndex = writes.findIndex((value, idx) => idx > clipIndex && value === `\r\n${nonce}\r\n`)
          if (printIndex < 0) {
            throw new Error(
              `Outer ${row.label} trace for Herdr has no printed marker after its OSC 52 clipboard control`,
            )
          }
          const targetBeforeControl = writes.slice(0, clipIndex).some((value) => value.includes(row.write))
          if (!targetBeforeControl) {
            throw new Error(
              `Outer ${row.label} trace for Herdr has no OSC 9;4;1;50 write before its OSC 52 clipboard control`,
            )
          }
          const expectedClipboardLine = `clipboard_control 52 c;${base64}`
          return {
            nonce,
            window: "deadline",
            scan(text) {
              const unknown: string[] = []
              const seen: { control?: number; clipboard?: number; target?: number } = {}
              for (const lineMatch of text.matchAll(/([^\n]*)\n/g)) {
                const line = lineMatch[1] ?? ""
                if (line.startsWith("draw ") && line.slice(5).trim() === nonce) seen.control ??= lineMatch.index
                else if (line === expectedClipboardLine) seen.clipboard ??= lineMatch.index
                else if (match.test(line)) seen.target ??= lineMatch.index
                else unknown.push(line)
              }
              return { commands: seen, start: seen.target ?? seen.clipboard ?? seen.control, unknown: named(unknown) }
            },
            decide(scan) {
              const seen = scan.commands as { control?: number; clipboard?: number; target?: number }
              const other = scan.unknown.lines.find((line) => /OSC.*9;4|desktop_notify 9/.test(line))
              if (seen.target === undefined && other !== undefined) {
                throw new Error(`Outer command record has OSC 9;4 in another form than the target line: ${other}`)
              }
              if (seen.target === undefined && seen.control === undefined) {
                throw new NoPrintedControl(
                  `The outer terminal's log doesn't show the text printed after ${row.label}, so a missing ${row.label} says nothing`,
                )
              }
              if (seen.target === undefined && seen.clipboard === undefined) {
                throw new NoPrintedControl(
                  `The outer terminal's log shows the text printed after ${row.label}, but not the OSC 52 clipboard command sent in the same run, so a missing ${row.label} says nothing`,
                )
              }
              return {
                target: row.label,
                targetSent: seen.target !== undefined,
                findings: { clipboardArrived: seen.clipboard !== undefined },
              }
            },
          }
        },
      }
      return [id, progressMatcher]
    }),
  ),
  // Kitty 0.51.1 asked directly, run 6db37959: "clipboard_control 52 c;?". A write names its text instead of "?".
  "extensions.osc52-read": controlTargetMatcher({
    label: MUX_CLIPBOARD_READ_ROW.label,
    target: { write: MUX_CLIPBOARD_READ_ROW.write, match: /^clipboard_control 52 [^;]*;\?$/ },
    artifact: "mux-outer-row",
  }),
  // Kitty names a mode it is sent, known or not: "screen_set_mode 1003 1".
  "modes.alt-scroll-1007": controlTargetMatcher({
    label: MUX_ALT_SCROLL_ROW.label,
    target: { write: MUX_ALT_SCROLL_ROW.write, match: /^screen_(?:re)?set_mode 1007 1$/ },
    artifact: "mux-outer-row",
    mouseReports: true,
  }),
  "modes.focus-tracking": controlTargetMatcher({
    label: MUX_FOCUS_ROW.label,
    target: { write: MUX_FOCUS_ROW.write, match: /^screen_(?:re)?set_mode 1004 1$/ },
    artifact: "mux-outer-row",
    also: { mouse: /^screen_set_mode 1000 1$/ },
  }),
  "modes.decsclm": controlTargetMatcher({
    label: MUX_SMOOTH_SCROLL_ROW.label,
    target: { write: MUX_SMOOTH_SCROLL_ROW.write, match: /^screen_(?:re)?set_mode 4 1$/ },
    artifact: "mux-outer-row",
  }),
  // Kitty 0.51.1 logs mode 2026 as "screen_set_mode 2026 1" / "screen_reset_mode 2026 1" (#34529 Piece 87 Part C).
  "modes.synchronized-output": controlTargetMatcher({
    label: MUX_SCREEN_SYNC_OUTPUT_ROW.label,
    target: { write: MUX_SCREEN_SYNC_OUTPUT_ROW.write, match: /^screen_(?:re)?set_mode 2026 1$/ },
    artifact: "mux-outer-row",
  }),
  // Kitty 0.51.1 logs mode 2031 as "screen_set_mode 2031 1" / "screen_reset_mode 2031 1" (#34529 Piece 112).
  "modes.color-scheme-reporting": controlTargetMatcher({
    label: MUX_SCREEN_COLOR_SCHEME_ROW.label,
    target: { write: MUX_SCREEN_COLOR_SCHEME_ROW.write, match: /^screen_(?:re)?set_mode 2031 1$/ },
    artifact: "mux-outer-row",
  }),
  // Kitty 0.51.1's parser, asked directly: "screen_push_colors 0" and "screen_pop_colors 0".
  ...Object.fromEntries(
    (["push", "pop"] as const).map((operation) => [
      `modes.xt${operation}colors`,
      controlTargetMatcher({
        label: MUX_COLOR_STACK_ROWS[operation].label,
        target: { write: MUX_COLOR_STACK_ROWS[operation].write, match: new RegExp(`^screen_${operation}_colors `) },
        artifact: "mux-outer-row",
        also: { color: /^set_dynamic_color 11 (?!\?$)/ },
      }),
    ]),
  ),
  // Kitty doesn't know the checksum request and names it as an error: "Unknown CSI code: 'y' with … end_modifier: '*'".
  "editing.decrqcra": controlTargetMatcher({
    label: MUX_CHECKSUM_ROW.label,
    target: { write: MUX_CHECKSUM_ROW.write, match: /Unknown CSI code: 'y' with .*end_modifier: '\*'/ },
    otherForm: /CSI code: 'y'/,
    artifact: "mux-outer-row",
    also: { madeUp: /Unknown CSI code: 'k' with .*end_modifier: '\*'/ },
  }),
  "extensions.osc11-bg-color": controlTargetMatcher({
    label: MUX_BACKGROUND_ROW.label,
    target: { write: MUX_BACKGROUND_ROW.write, line: "set_dynamic_color 11 ?" },
    artifact: "mux-outer-row",
  }),
  "extensions.osc12-cursor-color": controlTargetMatcher({
    label: MUX_CURSOR_COLOR_ROW.label,
    target: { write: MUX_CURSOR_COLOR_ROW.write, match: /^set_dynamic_color 12 / },
    artifact: "mux-outer-row",
  }),
  "extensions.osc720-scroll-up": controlTargetMatcher({
    label: MUX_OSC720_ROW.label,
    target: { write: MUX_OSC720_ROW.write, match: kittyNames("720") },
    artifact: "mux-outer-row",
  }),
  "extensions.osc633-e": controlTargetMatcher({
    label: MUX_OSC633E_ROW.label,
    target: { write: MUX_OSC633E_ROW.write, match: kittyNames("633") },
    artifact: "mux-outer-row",
  }),
  // #34529 Piece 51 Step 2: GNU Screen 5.0.3's 15 additional rows read from Kitty 0.51.1's --dump-commands log.
  // Only Screen 5.0.3 enables these in declarations; tmux, Zellij, and Herdr keep their own readers untouched.
  ...Object.fromEntries(
    Object.entries(SCREEN_KITTY_LOG_ROWS)
      .filter(([id]) => id !== "extensions.osc633-e")
      .map(([id, row]) => {
        const match =
          id.startsWith("extensions.osc133") || id === "extensions.semantic-prompts"
            ? /^shell_prompt_marking 133 /
            : id.startsWith("extensions.osc633") || id === "extensions.osc-633-vscode"
              ? kittyNames("633")
              : id === "extensions.osc7-cwd"
                ? /^process_cwd_notification 7 /
                : id === "extensions.osc8"
                  ? /^set_active_hyperlink /
                  : /^(?:clipboard_control 5522 |report_mode_status 5522 )/
        return [
          id,
          controlTargetMatcher({
            label: row.label,
            target: { write: row.write, match },
            artifact: "mux-outer-row",
          }),
        ]
      }),
  ),
  // #34529 Piece 127: controlled Kitty --dump-commands log matchers (Kitty 0.51.1 vt-parser.c).
  ...Object.fromEntries(
    Object.entries(MUX_CONTROLLED_KITTY_LOG_ROWS).map(([id, row]) => {
      const patterns: Readonly<Record<string, { match: RegExp; otherForm: RegExp }>> = {
        "extensions.osc104-reset-palette": {
          match: /^set_color_table_color 104\b/,
          otherForm: /set_color_table_color 104|OSC escape code: 104/,
        },
        "extensions.osc110-reset-fg": {
          match: /^set_dynamic_color 110\b/,
          otherForm: /set_dynamic_color 110|OSC escape code: 110/,
        },
        "extensions.osc112-reset-cursor": {
          match: /^set_dynamic_color 112\b/,
          otherForm: /set_dynamic_color 112|OSC escape code: 112/,
        },
        "extensions.osc117-reset-highlight-bg": {
          match: /^set_dynamic_color 117\b/,
          otherForm: /set_dynamic_color 117|OSC escape code: 117/,
        },
        "extensions.osc119-reset-highlight-fg": {
          match: /^set_dynamic_color 119\b/,
          otherForm: /set_dynamic_color 119|OSC escape code: 119/,
        },
        "extensions.osc30001-color-stack-push": {
          match: /^screen_push_dynamic_colors\b/,
          otherForm: /push_dynamic_colors|OSC escape code: 30001/,
        },
        "extensions.osc30101-color-stack-pop": {
          match: /^screen_pop_dynamic_colors\b/,
          otherForm: /pop_dynamic_colors|OSC escape code: 30101/,
        },
        "extensions.kitty-graphics.transmit": {
          match: /^graphics_command \{.*"action": "t"/,
          otherForm: /^(?:Malformed )?[Gg]raphics/,
        },
      }
      const spec = patterns[id]
      if (!spec) throw new Error(`No controlled Kitty log pattern for ${id}`)
      return [
        id,
        controlTargetMatcher({
          label: row.label,
          target: { write: row.write, match: spec.match },
          otherForm: spec.otherForm,
          artifact: "mux-outer-row",
        }),
      ]
    }),
  ),
  "extensions.osc22-pointer": controlTargetMatcher({
    label: "OSC 22",
    target: { write: "\x1b]22;pointer\x1b\\", line: "set_dynamic_color 22 pointer" },
  }),
  "extensions.kitty-graphics": controlTargetMatcher({
    label: "the Kitty graphics query",
    target: {
      write: "\x1b_Gi=31,s=1,v=1,a=q,t=d,f=24;AAAA\x1b\\",
      match: /^graphics_command \{.*"action": "q".*"format": 24,.*"id": 31,/,
    },
    otherForm: /^(?:Malformed )?[Gg]raphics/,
    artifact: "mux-outer-row",
  }),
  "extensions.osc701-locale": controlTargetMatcher({
    label: "OSC 701",
    target: {
      write: "\x1b]701;?\x07",
      match: /^\[[0-9.]+\] (?:\[PARSE ERROR\] )?Ignoring OSC 701, used by mintty for locale$/,
    },
    otherForm: /OSC 701|escape code: 701/,
    artifact: "mux-outer-row",
  }),
  "extensions.osc702-version": controlTargetMatcher({
    label: "OSC 702",
    target: { write: "\x1b]702;?\x07", match: /^\[[0-9.]+\] (?:\[PARSE ERROR\] )?Unknown OSC escape code: 702;\?$/ },
    otherForm: /escape code: 702(?!;\?$)|OSC 702/,
    artifact: "mux-outer-row",
  }),
  "extensions.osc776-cell-size": controlTargetMatcher({
    label: "OSC 776",
    target: { write: "\x1b]776;?\x07", match: /^\[[0-9.]+\] (?:\[PARSE ERROR\] )?Unknown OSC escape code: 776;\?$/ },
    otherForm: /escape code: 776(?!;\?$)|OSC 776/,
    artifact: "mux-outer-row",
  }),
  "modes.reverse-video": reverseVideoMatcher,
  "extensions.osc7770-font-size": controlTargetMatcher({
    label: "OSC 7770",
    target: {
      write: "\x1b]7770;?\x07",
      match: /^\[[0-9.]+\] (?:\[PARSE ERROR\] )?Ignoring OSC 7770, used by mintty for font size$/,
    },
    otherForm: /OSC 7770|escape code: 7770/,
    artifact: "mux-outer-row",
  }),
}

/** True when the one outer command reader has a matcher for this probe's callback writes. */
export function hasOuterCommandMatcher(featureId: string): boolean {
  return featureId.startsWith("sgr.") || Object.hasOwn(outerCommandMatchers, featureId)
}

/** Collector-local outer command read for every per-probe matcher (the name predates the non-SGR matchers); ownership comes from the existing live terminal owner. */
/**
 * Does this run's mux config forward a title — the OSC 2 forwarding control — to the outer terminal? Declared per
 * multiplexer: GNU Screen passes the pane's title through with any config (measured in the 32593 run-1112 screen
 * record), while tmux forwards one only with its documented `set-titles` option on (off by default in 3.8). A
 * profile's exact bytes come from the same table the placement check reads, so a label cannot drift from its file.
 * Undefined when the mux or its recorded config is unknown, which leaves the reader's own reason in place.
 */
function muxForwardsTitle(mux: string | undefined, config: string | null | undefined): boolean | undefined {
  if (mux === undefined) return undefined
  // As delivered Herdr writes only its own host and workspace names there (src/config/model.rs:1225).
  if (mux === "herdr") return false
  if (mux !== "tmux") return true
  if (config === null || config === undefined) return undefined
  const profile = MUX_PROFILE_CONFIG_FILES[config]
  return profile === undefined ? false : configSetsOptionOn(profile.content, "set-titles")
}

/**
 * Reads one tmux option out of the bytes a profile starts the mux with, as tmux itself reads them (#33995): a
 * `set`/`set-option` command, its flags, then the option name and value. A bare `set-titles on` line is not a
 * command — tmux exits 0 having ignored it — so it does not count as setting anything.
 */
function configSetsOptionOn(content: string, option: string): boolean {
  return content.split("\n").some((line) => {
    const [command, ...words] = line.trim().split(/\s+/)
    if (command !== "set" && command !== "set-option") return false
    const [name, value] = words.filter((word) => !word.startsWith("-"))
    return name === option && value === "on"
  })
}

type KittyControlRecordBase = {
  readonly terminalId: "kitty"
  readonly controlRunId: string
  readonly version: string
  readonly executableSha256: string | null
  readonly commandPresent: true
}

type KittyBytesControlRecord = KittyControlRecordBase & {
  readonly bytesFileLength: number
  readonly bytesFileSha256: string
}

type KittySyncControlRecord = KittyControlRecordBase & {
  readonly daemonLogSha256: string
}

const KITTY_CONTROL_SHA256 = /^[0-9a-f]{64}$/

function readKittyControlRecord(
  kind: "bytes",
  recordPath: string | undefined,
  outerVersion: string,
): { ok: true; record: KittyBytesControlRecord } | { ok: false; reason: string }
function readKittyControlRecord(
  kind: "sync" | "color-scheme",
  recordPath: string | undefined,
  outerVersion: string,
): { ok: true; record: KittySyncControlRecord } | { ok: false; reason: string }
function readKittyControlRecord(
  kind: "bytes" | "sync" | "color-scheme",
  recordPath: string | undefined,
  outerVersion: string,
): { ok: true; record: KittyBytesControlRecord | KittySyncControlRecord } | { ok: false; reason: string } {
  const bytes = kind === "bytes"
  const label = bytes ? "raw-bytes" : kind === "sync" ? "sync-output" : "color-scheme"
  const envVar = bytes
    ? "TERMINFO_OUTER_KITTY_BYTES_CONTROL_RECORD"
    : kind === "sync"
      ? "TERMINFO_OUTER_KITTY_SYNC_CONTROL_RECORD"
      : "TERMINFO_OUTER_KITTY_COLOR_SCHEME_CONTROL_RECORD"
  const featureId = bytes
    ? "editing.decrqcra"
    : kind === "sync"
      ? "modes.synchronized-output"
      : "modes.color-scheme-reporting"
  const prefix = `Direct Kitty ${label} control`
  if (!recordPath || recordPath.trim().length === 0) {
    return {
      ok: false,
      reason: `No direct Kitty ${label} control record (${envVar} unset); keeping ${featureId} open.`,
    }
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(readFileSync(recordPath.trim(), "utf8"))
  } catch (error) {
    return {
      ok: false,
      reason: `${prefix} record is unreadable (${error instanceof Error ? error.message : String(error)}).`,
    }
  }
  if (!parsed || typeof parsed !== "object") {
    return { ok: false, reason: `${prefix} record is not a JSON object.` }
  }
  const obj = parsed as Record<string, unknown>
  if (typeof obj.missing === "string" && obj.missing.length > 0) {
    return { ok: false, reason: `${prefix} unavailable: ${obj.missing}.` }
  }
  if (obj.terminalId !== "kitty") {
    return { ok: false, reason: `${prefix} record is not for Kitty.` }
  }
  if (typeof obj.controlRunId !== "string" || obj.controlRunId.length === 0) {
    return { ok: false, reason: `${prefix} record lacks controlRunId.` }
  }
  if (obj.version !== outerVersion) {
    return {
      ok: false,
      reason: `${prefix} version (${String(obj.version)}) differs from outer Kitty ${outerVersion}.`,
    }
  }
  if (
    bytes &&
    (typeof obj.bytesFileLength !== "number" || !Number.isSafeInteger(obj.bytesFileLength) || obj.bytesFileLength <= 0)
  ) {
    return { ok: false, reason: `${prefix} record has invalid bytesFileLength.` }
  }
  const hashField = bytes ? "bytesFileSha256" : "daemonLogSha256"
  const hashValue = obj[hashField]
  if (typeof hashValue !== "string" || !KITTY_CONTROL_SHA256.test(hashValue)) {
    return { ok: false, reason: `${prefix} record has invalid ${hashField}.` }
  }
  if (obj.commandPresent !== true) {
    return {
      ok: false,
      reason: bytes
        ? "Direct Kitty raw-bytes control did not confirm DECRQCRA in its raw bytes file."
        : kind === "sync"
          ? "Direct Kitty control run did not confirm screen_set_mode 2026 1 in Kitty's log."
          : "Direct Kitty control run did not confirm screen_set_mode 2031 1 in Kitty's log.",
    }
  }
  const base: KittyControlRecordBase = {
    terminalId: "kitty",
    controlRunId: obj.controlRunId,
    version: obj.version,
    executableSha256:
      typeof obj.executableSha256 === "string" && obj.executableSha256.length > 0 ? obj.executableSha256 : null,
    commandPresent: true,
  }
  return {
    ok: true,
    record: bytes
      ? { ...base, bytesFileLength: obj.bytesFileLength as number, bytesFileSha256: hashValue }
      : { ...base, daemonLogSha256: hashValue },
  }
}

/**
 * Piece 127 (#34529): reads the direct Kitty commands control record produced by
 * `extract_outer_kitty_commands_control_record` and verifies that Kitty logged `featureId`'s command.
 * Missing, unreadable, version-mismatched, or unconfirmed command -> `ok: false`, so the row stays Open.
 */
function readKittyCommandsControlRecord(
  recordPath: string | undefined,
  outerVersion: string,
  featureId: string,
): { ok: true; record: KittySyncControlRecord } | { ok: false; reason: string } {
  const envVar = "TERMINFO_OUTER_KITTY_COMMANDS_CONTROL_RECORD"
  const prefix = `Direct Kitty commands control (${featureId})`
  if (!recordPath || recordPath.trim().length === 0) {
    return {
      ok: false,
      reason: `No direct Kitty commands control record (${envVar} unset); keeping ${featureId} open.`,
    }
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(readFileSync(recordPath.trim(), "utf8"))
  } catch (error) {
    return {
      ok: false,
      reason: `${prefix} record is unreadable (${error instanceof Error ? error.message : String(error)}).`,
    }
  }
  if (!parsed || typeof parsed !== "object") {
    return { ok: false, reason: `${prefix} record is not a JSON object.` }
  }
  const obj = parsed as Record<string, unknown>
  if (typeof obj.missing === "string" && obj.missing.length > 0) {
    return { ok: false, reason: `${prefix} unavailable: ${obj.missing}.` }
  }
  if (obj.terminalId !== "kitty") {
    return { ok: false, reason: `${prefix} record is not for Kitty.` }
  }
  if (typeof obj.controlRunId !== "string" || obj.controlRunId.length === 0) {
    return { ok: false, reason: `${prefix} record lacks controlRunId.` }
  }
  if (obj.version !== outerVersion) {
    return {
      ok: false,
      reason: `${prefix} version (${String(obj.version)}) differs from outer Kitty ${outerVersion}.`,
    }
  }
  if (typeof obj.daemonLogSha256 !== "string" || !KITTY_CONTROL_SHA256.test(obj.daemonLogSha256)) {
    return { ok: false, reason: `${prefix} record has invalid daemonLogSha256.` }
  }
  const commands = obj.commands
  if (!commands || typeof commands !== "object" || (commands as Record<string, unknown>)[featureId] !== true) {
    return {
      ok: false,
      reason: `Direct Kitty control run ${obj.controlRunId} did not confirm ${featureId} in Kitty's log.`,
    }
  }
  return {
    ok: true,
    record: {
      terminalId: "kitty",
      controlRunId: obj.controlRunId,
      version: obj.version,
      executableSha256:
        typeof obj.executableSha256 === "string" && obj.executableSha256.length > 0 ? obj.executableSha256 : null,
      daemonLogSha256: obj.daemonLogSha256,
      commandPresent: true,
    },
  }
}

/**
 * #34529 Piece 50 step 4: raw-byte reader for `editing.decrqcra` inside Screen or tmux with outer Kitty.
 * Reads Kitty's `--dump-bytes` file (mode 0600, deleted by nobody), verifies the passed-on title command stands
 * AFTER the probe start offset, checks for exact DECRQCRA or any CSI `*y`, verifies the direct Kitty control record,
 * and records ONLY file length and SHA-256 — never the raw bytes themselves.
 */
function beginKittyRawBytesChecksumRead(input: {
  mux: "screen" | "tmux"
  capture: string
  outer: { app: string; version: string }
  titlesForwarded: boolean | undefined
  env: NodeJS.ProcessEnv
}) {
  const { mux, capture, outer, titlesForwarded, env } = input
  const bytesPath = env.TERMINFO_KITTY_DUMP_BYTES?.trim() || join(dirname(capture), "kitty-bytes.bin")
  let initialIdentity: { dev: number; ino: number } | undefined
  let offset = 0
  try {
    const st = statSync(bytesPath)
    initialIdentity = { dev: st.dev, ino: st.ino }
    offset = st.size
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      throw error
    }
  }
  return {
    status: "ready" as const,
    async read(callLog: string | undefined) {
      const detail: Record<string, unknown> = { offset }
      try {
        if (callLog === undefined) throw new Error("Missing same-run callback trace: editing.decrqcra.callLog")
        const writes: string[] = []
        readCallLog(JSON.parse(callLog), {
          onOperation(operation) {
            const asked = operation.path === "context.queryWithSentinelOutcome"
            if (operation.path !== "context.write" && !asked) return
            const text = operation.args[0]
            if (typeof text !== "string") {
              throw new Error("Outer checksum trace contains a non-text context.write")
            }
            writes.push(text)
          },
        })
        const titleMatches = writes
          .map((value) => MUX_TITLE_CONTROL_WRITE.exec(value)?.[1])
          .filter((value): value is string => value !== undefined)
        const printedMatches = writes
          .map((value) => MUX_PRINTED_CONTROL_WRITE.exec(value)?.[1])
          .filter((value): value is string => value !== undefined)
        const nonce = titleMatches[0]
        if (
          nonce === undefined ||
          titleMatches.length !== 1 ||
          printedMatches.length !== 1 ||
          printedMatches[0] !== nonce
        ) {
          throw new Error("Outer checksum trace needs one printed text and one title of the same name")
        }
        const printedIndex = writes.findIndex((value) => MUX_PRINTED_CONTROL_WRITE.test(value))
        if (!writes.slice(0, printedIndex).includes(MUX_CHECKSUM_ROW.write)) {
          throw new Error("Outer checksum trace has no DECRQCRA write before its printed text")
        }
        detail.nonce = nonce

        const titleRegex = new RegExp(
          `\\x1b\\](?:0|2);[^\\x07\\x1b\\x9c]*${nonce}[^\\x07\\x1b\\x9c]*(?:\\x07|\\x1b\\\\|\\x9c)`,
        )
        const deadline = Date.now() + 5000
        let fullBuf: Buffer | undefined
        let windowBuf: Buffer | undefined
        let titleMatch: RegExpExecArray | null = null

        const inspectBytesFile = () => {
          let st: ReturnType<typeof statSync>
          try {
            st = statSync(bytesPath)
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code === "ENOENT") {
              throw new NoPrintedControl("Kitty raw bytes file is missing (kitty-bytes.bin not found).")
            }
            throw new NoPrintedControl(
              `Kitty raw bytes file is unreadable (${error instanceof Error ? error.message : String(error)}).`,
            )
          }
          if (!st.isFile()) {
            throw new NoPrintedControl("Kitty raw bytes path is not a regular file.")
          }
          if ((st.mode & 0o077) !== 0) {
            throw new NoPrintedControl("Kitty raw bytes file is accessible to group/others (must be mode 0600).")
          }
          if (initialIdentity !== undefined && (st.dev !== initialIdentity.dev || st.ino !== initialIdentity.ino)) {
            throw new NoPrintedControl("Kitty raw bytes file rotated during the probe.")
          }
          initialIdentity ??= { dev: st.dev, ino: st.ino }
          if (st.size < offset) {
            throw new NoPrintedControl("Kitty raw bytes file was cut off (shrank below probe start offset).")
          }
          return st
        }

        do {
          const st = inspectBytesFile()
          if (st.size > 0 && st.size > offset) {
            const currentFull = readFileSync(bytesPath)
            if (currentFull.length < offset) {
              throw new NoPrintedControl("Kitty raw bytes file was cut off during read.")
            }
            fullBuf = currentFull
            windowBuf = currentFull.subarray(offset)
            titleMatch = titleRegex.exec(windowBuf.toString("latin1"))
            if (titleMatch !== null) break
          }
          await Bun.sleep(25)
        } while (Date.now() < deadline)

        // Re-check file custody and take one final read after title arrival.
        const finalStat = inspectBytesFile()
        if (finalStat.size === 0) {
          throw new NoPrintedControl("Kitty raw bytes file is empty.")
        }
        fullBuf = readFileSync(bytesPath)
        if (fullBuf.length === 0 || fullBuf.length <= offset) {
          throw new NoPrintedControl("Kitty raw bytes file is empty or received no bytes during this probe.")
        }
        windowBuf = fullBuf.subarray(offset)
        const latin1 = windowBuf.toString("latin1")
        titleMatch = titleRegex.exec(latin1)

        const fullFileSha256 = createHash("sha256").update(fullBuf).digest("hex")
        const windowSha256 = createHash("sha256").update(windowBuf).digest("hex")
        const bytesFile = {
          path: "kitty-bytes.bin",
          length: fullBuf.length,
          sha256: fullFileSha256,
          windowOffset: offset,
          windowEndOffset: fullBuf.length,
          windowLength: windowBuf.length,
          windowSha256,
        }
        detail.bytesFile = bytesFile

        const exactTargetIndex = latin1.indexOf(MUX_CHECKSUM_ROW.write)
        const anyStarYMatch = /(?:\x1b\[|\x9b)[0-9;:?<>!=]*\*y/.exec(latin1)
        const targetSent = exactTargetIndex !== -1 || anyStarYMatch !== null
        const madeUpSent = latin1.includes(MUX_CHECKSUM_MADE_UP) || /(?:\x1b\[|\x9b)[0-9;:?<>!=]*\*k/.test(latin1)
        const directControl = readKittyControlRecord(
          "bytes",
          env.TERMINFO_OUTER_KITTY_BYTES_CONTROL_RECORD,
          outer.version,
        )

        detail.titleAfterOffset = titleMatch ? titleMatch.index : null
        detail.exactTargetFound = exactTargetIndex !== -1
        detail.otherStarYFound = anyStarYMatch !== null
        detail.madeUpSent = madeUpSent
        if (directControl.ok) detail.directControl = directControl.record
        else detail.directControlError = directControl.reason

        if (!targetSent && titleMatch === null) {
          throw new NoPrintedControl(
            "Kitty raw bytes file does not show a completed passed-on title command after DECRQCRA (file cut off or title not passed on).",
          )
        }
        if (!targetSent && !directControl.ok) {
          throw new NoPrintedControl(directControl.reason)
        }

        const passedOn = mux === "tmux" ? ("title-by-setting" as const) : ("title" as const)
        return {
          status: "measured" as const,
          target: MUX_CHECKSUM_ROW.label,
          targetSent,
          passedOn,
          findings: {
            rawBytes: true,
            directKittyControlVerified: directControl.ok,
            titleAfterCommand: titleMatch !== null,
            madeUp: madeUpSent,
          },
          outer,
          trace: {
            sha256: fullFileSha256,
            lines: 0,
            window: { offset, endOffset: fullBuf.length },
          },
          detail,
        }
      } catch (error) {
        return {
          status: "unavailable" as const,
          reason: error instanceof Error ? error.message : String(error),
          titlesForwarded,
          ...(error instanceof NoPrintedControl && { noPrintedControl: true }),
          detail,
        }
      }
    },
  }
}

export function beginMuxSgrCommandRead(input: {
  featureId: string
  subject: Pick<ProbeSubject, "kind"> &
    Partial<Pick<ProbeSubject, "id" | "version" | "os" | "outerTerminal" | "config">>
  proof?: Pick<LinuxMuxAttachmentProof, "platform" | "mux" | "launchRunId" | "collector">
}) {
  try {
    const { subject, proof } = input
    const env = process.env
    const titlesForwarded = muxForwardsTitle(subject.id, subject.config)
    if (
      subject.kind !== "mux" ||
      !declarations.some(
        (entry) =>
          entry.outerCommands &&
          entry.featureId === input.featureId &&
          entry.kind === subject.kind &&
          entry.id === subject.id &&
          entry.version === subject.version &&
          entry.os === subject.os,
      )
    ) {
      throw new Error(`No qualified outer command reader for ${subject.id} ${subject.version} ${input.featureId}`)
    }
    if (
      subject.outerTerminal !== "kitty" ||
      env.TERMINFO_TARGET_ID !== "kitty" ||
      (env.TERMINFO_TARGET_VERSION !== "0.49.2" && env.TERMINFO_TARGET_VERSION !== "0.51.1")
    ) {
      const reason = "Outer command read requires this run's qualified Kitty 0.49.2 or 0.51.1"
      // Where the run and its launch don't name the same terminal and version, the run itself is wrong: invalid.
      const named = subject.outerTerminal && env.TERMINFO_TARGET_ID === subject.outerTerminal
      throw named && env.TERMINFO_TARGET_VERSION ? new NoOuterReader(reason) : new Error(reason)
    }
    if (
      !proof ||
      proof.platform !== "linux" ||
      proof.mux !== subject.id ||
      proof.mux !== env.TERMINFO_MUX_KIND ||
      proof.launchRunId !== env.TERMINFO_RUN_ID ||
      proof.collector.pid !== process.pid
    ) {
      throw new Error("Outer command read has no matching owned mux launch")
    }
    const capture = env.TERMINFO_CAPTURE_DIRECTORY
    if (!capture || !isAbsolute(capture)) throw new Error("Outer command read has no owned artifact directory")
    const matcher = outerCommandMatchers[input.featureId]
    if (!matcher) throw new Error(`No outer command matcher for ${input.featureId}`)
    const outer = { app: subject.outerTerminal, version: env.TERMINFO_TARGET_VERSION }
    if (input.featureId === "editing.decrqcra") {
      if (subject.id !== "screen" && subject.id !== "tmux") {
        throw new Error(
          `Kitty raw-bytes reader for editing.decrqcra is restricted to screen and tmux (got ${String(subject.id)})`,
        )
      }
      return beginKittyRawBytesChecksumRead({
        mux: subject.id,
        capture,
        outer,
        titlesForwarded,
        env,
      })
    }
    const log = openAppCommandLog(capture)
    const now = log.mark()
    const offset = matcher.fromStart ? 0 : now
    return {
      status: "ready" as const,
      async read(callLog: string | undefined) {
        const detail: {
          offset: number
          endOffset?: number
          phaseStartOffset?: number
          nonce?: string
          path?: string
          appended?: string
          commands?: unknown
          unknown?: UnknownRecordLines
          closedBy?: "match" | "deadline"
          directControl?: KittySyncControlRecord
          directControlError?: string
        } = { offset }
        try {
          if (callLog === undefined) throw new Error(`Missing same-run callback trace: ${input.featureId}.callLog`)
          const writes: string[] = []
          readCallLog(JSON.parse(callLog), {
            onOperation(operation) {
              const asked = operation.path === "context.queryWithSentinelOutcome"
              if (operation.path !== "context.write" && !(asked && ASKED_TARGETS.has(input.featureId))) return
              const text = operation.args[0]
              if (typeof text !== "string") {
                throw new Error(`Outer ${matcher.label} trace contains a non-text context.write`)
              }
              writes.push(text)
            },
          })
          const plan = matcher.plan(writes, subject.id)
          detail.nonce = plan.nonce
          const reading = await log.read(
            offset,
            `${matcher.artifact}-${input.featureId}-${randomUUID()}.log`,
            (text) => plan.scan(text).end,
          )
          detail.path = reading.path
          detail.endOffset = reading.endOffset
          detail.appended = reading.text
          const parsed = plan.scan(reading.text)
          if (parsed.start !== undefined) {
            detail.phaseStartOffset = offset + Buffer.byteLength(reading.text.slice(0, parsed.start))
          }
          detail.commands = parsed.commands
          detail.unknown = parsed.unknown
          if (parsed.error) throw new Error(parsed.error)
          if (!reading.complete && plan.window === "matched") {
            throw new Error(`Outer ${matcher.label} command read did not observe phase completion`)
          }
          detail.closedBy = reading.complete ? "match" : "deadline"
          const { target, targetSent, findings, passedOn } = plan.decide(parsed)
          let mergedFindings: Record<string, boolean> | undefined = findings
          if (
            subject.id === "screen" &&
            (input.featureId === "modes.synchronized-output" || input.featureId === "modes.color-scheme-reporting")
          ) {
            const isSync = input.featureId === "modes.synchronized-output"
            const directControl = readKittyControlRecord(
              isSync ? "sync" : "color-scheme",
              isSync
                ? env.TERMINFO_OUTER_KITTY_SYNC_CONTROL_RECORD
                : env.TERMINFO_OUTER_KITTY_COLOR_SCHEME_CONTROL_RECORD,
              outer.version,
            )
            if (directControl.ok) detail.directControl = directControl.record
            else detail.directControlError = directControl.reason
            mergedFindings = {
              ...(findings ?? {}),
              directKittyControlVerified: directControl.ok,
            }
          } else if (Object.hasOwn(MUX_CONTROLLED_KITTY_LOG_ROWS, input.featureId)) {
            const directControl = readKittyCommandsControlRecord(
              env.TERMINFO_OUTER_KITTY_COMMANDS_CONTROL_RECORD,
              outer.version,
              input.featureId,
            )
            if (directControl.ok) detail.directControl = directControl.record
            else detail.directControlError = directControl.reason
            mergedFindings = {
              ...(findings ?? {}),
              directKittyControlVerified: directControl.ok,
            }
          }
          // Custody of the retained window (33630): the digest and size of the bytes this read kept. The row's
          // evidence stays the control and target lines; this only lets a reason name the trace it read.
          const retained = Buffer.from(reading.text)
          const trace = {
            sha256: createHash("sha256").update(retained).digest("hex"),
            lines:
              retained.length === 0
                ? 0
                : retained
                    .toString("utf8")
                    .split("\n")
                    .filter((line) => line.length > 0).length,
            window: { offset, endOffset: reading.endOffset },
          }
          return {
            status: "measured" as const,
            target,
            targetSent,
            ...(mergedFindings === undefined ? {} : { findings: mergedFindings }),
            ...(passedOn === undefined ? {} : { passedOn }),
            outer,
            trace,
            detail,
          }
        } catch (error) {
          return {
            status: "unavailable" as const,
            reason: error instanceof Error ? error.message : String(error),
            titlesForwarded,
            ...(error instanceof NoPrintedControl && { noPrintedControl: true }),
            detail,
          }
        }
      },
    }
  } catch (error) {
    return {
      status: "unavailable" as const,
      reason: error instanceof Error ? error.message : String(error),
      titlesForwarded: muxForwardsTitle(input.subject.id, input.subject.config),
      noReader: error instanceof NoOuterReader,
    }
  }
}

/** The existing bounded semantic read loop, shared by native readers without another polling mechanism. */
/**
 * An owned cwd getter's failure whose public half is safe to publish: the phase that failed and a reason built only
 * from error numbers and counts, never a path, title or URI (34870 r1 item 4). The raw diagnostic is the message,
 * which stays in the private evidence.
 */
export class OwnedCwdReadError extends Error {
  constructor(
    readonly phase: string,
    readonly publicReason: string,
    diagnostic: string,
  ) {
    super(diagnostic)
  }
}

/** The publishable reason for an owned cwd failure; anything but an OwnedCwdReadError keeps only a pointer. */
export function ownedCwdFailure(error: unknown): string {
  return error instanceof OwnedCwdReadError
    ? `Owned cwd observation failed in the ${error.phase} phase: ${error.publicReason}`
    : "Owned cwd observation failed; see private evidence"
}

export async function untilAppSemanticRead(
  read: () => string | Promise<string>,
  complete: (value: string) => boolean,
  name: string,
  phases: object[],
): Promise<string> {
  const deadline = Date.now() + 5000
  let last = ""
  do {
    last = await read()
    if (complete(last)) return last
    await Bun.sleep(25)
  } while (Date.now() < deadline)
  phases.push({ name, incomplete: last })
  throw new Error(`App semantic reader did not observe ${name} completion`)
}

/**
 * WezTerm `cli get-text --escapes` rows as the OSC 8 reader compares them: hyperlink escapes and their params
 * kept, the serializer's presentation wrappers (SGR, charset) discarded.
 */
export function weztermHyperlinkText(rows: readonly string[]): string {
  return rows
    .join("\n")
    .replace(ANSI_REGEX, (code) => (code.startsWith("\x1b]8;") || code.startsWith("\x9d8;") ? code : ""))
    .replaceAll("\x1b(B", "")
}

/** The prompt rows the iTerm2 prompt-mark reader answers (34570; the OSC 633 rows 34866). */
export const ITERM_PROMPT_FEATURES: ReadonlySet<string> = new Set([
  "extensions.osc133-a",
  "extensions.osc133-b",
  "extensions.osc133-c",
  "extensions.osc133-d",
  "extensions.osc133-p",
  "extensions.semantic-prompts",
  "extensions.osc633-a",
  "extensions.osc633-b",
  "extensions.osc633-c",
  "extensions.osc633-d",
  "extensions.osc633-e",
  "extensions.osc633-p",
  "extensions.osc-633-vscode",
])

/**
 * The iTerm2 builds this prompt-mark reader was reviewed against: 3.6.11, 3.7.9 and 3.7.10. The 3.7.9 source keeps
 * every behavior the rows rely on: VT100ScreenMutableState.m short-circuits a duplicate B on an unmoved
 * prompt range (:5129), records C only for non-blank command text (:3503), puts D's code on lastCommandMark
 * (:4528) and keeps A's own-start redraw short circuit (:3951, Issue 10963); a mark stays a line mark with
 * prompt_range x 0 at A (:3800); PTYSession.m getPromptResponseForMark (:24630) reports the same
 * EDITING/RUNNING/FINISHED states and exit_status; VT100ScreenState.m keeps lastPromptMark and
 * workingDirectoryOnLine (:1447, :1422); proto/api.proto GetPromptResponse is unchanged apart from the
 * additive excluded_subranges field. 3.7.10 carries identical bodies at the same places (:5421, :3790, :4820,
 * :4240, :4024, :25148, :1486, :1461) and a byte-identical GetPromptResponse; its only deltas here are category
 * renames with identical bodies (it_objectPassingTest, it_stringByTrimmingTrailingWhitespace), an aid the reader
 * never sends being unregistered when a mark is reused without one, and a new auto-composer reveal behind a
 * non-default preference.
 */
export const ITERM_PROMPT_TARGET_VERSIONS: ReadonlySet<string> = new Set(["3.6.11", "3.7.9", "3.7.10"])

/** Whether this build's prompt-mark API was reviewed for the reader: exact targets only, never a range. */
export function itermPromptTargetReviewed(version: string | undefined): boolean {
  return version !== undefined && ITERM_PROMPT_TARGET_VERSIONS.has(version)
}

const promptOsc = (value: string) => `\x1b]${value}\x07`
/**
 * What a shell prints around the marks (34570; hosted run 44146186014 read every mark EDITING without it).
 * iTerm2 3.6.11, 3.7.9 and 3.7.10 VT100ScreenMutableState.m drop B as a duplicate when nothing moved the cursor
 * since A (promptEndedAndCommandStartedAt, shortCircuitDups), record C only when the command text since B
 * is non-blank (commandDidEndWithRange), and put D's code on the last mark that ran a command.
 */
const ITERM_PROMPT_TEXT = "$ "
const itermCommand = (nonce: string) => `terminfo-command-${nonce}`
const EDITING_NEW = { mark: "new", state: "EDITING", command: "unset", output: "unset", exit: "absent" }

/**
 * Each prompt row: the feed appended after the finished baseline mark, the mark state that feed must
 * produce (`from`, default a finished mark), the target feeds in order, and the expected projection after
 * each. B is the command-entry boundary (command range set, still EDITING), C begins execution (output
 * start set, RUNNING), D;17 finishes with that code (iTerm2 3.6.11 PTYSession getPromptResponseForMark).
 */
type ITermPromptRow = {
  /** Printed after the clear and before the finished baseline mark; moves that mark down the screen. */
  head?: string
  tail: (nonce: string) => string
  from?: object
  feeds: ((nonce: string) => string)[]
  expected: object[]
}
const ITERM_PROMPT_ROWS: Record<string, ITermPromptRow> = {
  "extensions.osc133-a": { tail: () => "", feeds: [() => promptOsc("133;A")], expected: [EDITING_NEW] },
  "extensions.osc133-b": {
    tail: () => promptOsc("133;A") + ITERM_PROMPT_TEXT,
    from: { mark: "same", state: "EDITING", command: "unset", output: "unset", exit: "absent" },
    feeds: [() => promptOsc("133;B")],
    expected: [{ mark: "same", state: "EDITING", command: "set", output: "unset", exit: "absent" }],
  },
  "extensions.osc133-c": {
    tail: (nonce) => promptOsc("133;A") + ITERM_PROMPT_TEXT + promptOsc("133;B") + itermCommand(nonce),
    from: { mark: "same", state: "EDITING", command: "set", output: "unset", exit: "absent" },
    feeds: [() => promptOsc("133;C")],
    expected: [{ mark: "same", state: "RUNNING", command: "set", output: "set", exit: "absent" }],
  },
  "extensions.osc133-d": {
    tail: (nonce) =>
      promptOsc("133;A") +
      ITERM_PROMPT_TEXT +
      promptOsc("133;B") +
      itermCommand(nonce) +
      promptOsc("133;C") +
      `\r\nterminfo-output-${nonce}\r\n`,
    from: { mark: "same", state: "RUNNING", command: "set", output: "set", exit: "absent" },
    feeds: [() => promptOsc("133;D;17")],
    expected: [{ mark: "same", state: "FINISHED", command: "set", output: "set", exit: 17 }],
  },
  "extensions.semantic-prompts": {
    tail: () => "",
    feeds: [
      () => promptOsc("133;A") + ITERM_PROMPT_TEXT,
      (nonce) => promptOsc("133;B") + itermCommand(nonce),
      (nonce) => promptOsc("133;C") + `\r\nterminfo-output-${nonce}\r\n`,
      () => promptOsc("133;D;17"),
    ],
    expected: [
      EDITING_NEW,
      { mark: "new", state: "EDITING", command: "set", output: "unset", exit: "absent" },
      { mark: "new", state: "RUNNING", command: "set", output: "set", exit: "absent" },
      { mark: "new", state: "FINISHED", command: "set", output: "set", exit: 17 },
    ],
  },
}

/**
 * 34866 (@cto 34866-osc633-controls-r1 item 1): each OSC 633 mark row runs its OSC 133 counterpart from the
 * same start as the positive control, so the control moves the very projection the target is graded on; the
 * start is then rebuilt and checked before the 633 feed. The target is the counterpart's feed with 133
 * replaced by 633, letter for letter; the start is built with 133 as the counterpart's own row builds it.
 */
const ITERM_633_COUNTERPARTS: Record<string, string> = {
  "extensions.osc633-a": "extensions.osc133-a",
  "extensions.osc633-b": "extensions.osc133-b",
  "extensions.osc633-c": "extensions.osc133-c",
  "extensions.osc633-d": "extensions.osc133-d",
  "extensions.osc-633-vscode": "extensions.semantic-prompts",
}
const as633 = (feed: string) => feed.replaceAll("\x1b]133;", "\x1b]633;")

/**
 * Directory and command values the reader wrote itself are kept; any other value is logged by digest only.
 * Only text carrying this row's nonce is the reader's own: a session directory that merely looks like fixture
 * text is still the session's (34888).
 */
const itermFixtureText = (value: string, nonce: string) =>
  /^\/?terminfo-[A-Za-z0-9-]+$/.test(value) && value.endsWith(`-${nonce}`)

/**
 * One controlled iTerm2 prompt-mark observation per row (34570, @cto REVISE-1 R2-R5). Each phase writes its
 * feed plus an OSC 1337 SetUserVar fence, waits until the session reports that fence, then takes a FRESH
 * GetPrompt read of the session's last prompt mark; no row borrows another row's read. A read is projected
 * to the fields a row can change, with the mark named relative to the baseline mark: `same`, `new` or
 * `absent` (never an absolute id or row). The OSC 133 rows' handled control is the fence variable itself, as
 * Kitty's is its title. OSC 133;P (34866, @cto osc133p-r2, replacing R3 for this reader) is the secondary
 * prompt start: two OSC 133;A controls at the criterion's cells must each register a new prompt mark before
 * two bare P targets at the same cells are read. P adding no mark is Unsupported; any P mark stays a TODO,
 * since a line mark cannot show the target column (with the history read kept in the reading).
 *
 * The OSC 633 rows (34866) need a control that moves the graded projection, so a fence alone never
 * qualifies them: A-D and the composite take their 133 counterpart; E takes typed command text against
 * GetPrompt's command field; P keeps the Cwd criterion, two OSC 7 controls and two distinct Cwd targets on
 * GetPrompt's working directory, compared exactly. An inert control is unavailable, never unsupported.
 */
export async function readITermPromptMarks(input: {
  featureId: string
  runId: string
  write: (text: string) => void | Promise<void>
  /**
   * The owner's private TTY writer. Only P's restoration uses it: that feed carries the session's own
   * directory, which must stay out of the probe source's publishable write trace (CTO6a2de139).
   */
  privateWrite?: (text: string) => void | Promise<void>
  /** Opens the owned session's prompt API for one row; only rows that read anything open it. */
  withSession: (work: (session: ITermPromptSession) => Promise<AppSemanticReading>) => Promise<AppSemanticReading>
}): Promise<AppSemanticReading> {
  if (input.featureId === "extensions.osc633-p" && input.privateWrite === undefined) {
    return {
      status: "invalid",
      reason: "iTerm2 OSC 633 P needs the owner's private writer to restore the session's directory",
    }
  }
  const counterpart = ITERM_633_COUNTERPARTS[input.featureId]
  const markRow = ITERM_PROMPT_ROWS[counterpart ?? input.featureId]
  if (
    markRow === undefined &&
    input.featureId !== "extensions.osc633-e" &&
    input.featureId !== "extensions.osc633-p" &&
    input.featureId !== "extensions.osc133-p"
  ) {
    throw new Error(`No iTerm2 prompt-mark reader for ${input.featureId}`)
  }
  return input.withSession(async (session) => {
    const osc = promptOsc
    const nonce = randomUUID().slice(0, 8)
    const phases: object[] = []
    const detail: {
      reader: string
      nonce: string
      phases: object[]
      nonceVerification?: string
      column?: string
      history?: string | object
      controls?: object[]
      targets?: object[]
    } = {
      reader: "iterm2-prompt",
      nonce,
      phases,
    }
    let baselineId: string | undefined
    let serial = 0
    const digest = (value: string) => createHash("sha256").update(value).digest("hex").slice(0, 16)
    /** A command or directory the reader did not write is shown by digest, never as text. */
    const shown = (value: string | undefined) =>
      value === undefined ? undefined : itermFixtureText(value, nonce) ? value : `private-sha256:${digest(value)}`
    const logged = (read: ITermPromptRead): ITermPromptRead => {
      if (read.status !== "mark") return read
      const { command, workingDirectory, ...mark } = read.mark
      return {
        status: "mark",
        mark: {
          ...mark,
          ...(command !== undefined && { command: shown(command) }),
          ...(workingDirectory !== undefined && { workingDirectory: shown(workingDirectory) }),
        },
      }
    }
    const describe = (read: ITermPromptRead) => {
      if (read.status === "prompt-unavailable") return { mark: "prompt-unavailable" }
      const { mark } = read
      return {
        mark: mark.uniquePromptId === undefined ? "absent" : mark.uniquePromptId === baselineId ? "same" : "new",
        state: mark.promptState ?? "absent",
        command: mark.commandRange === undefined ? "unset" : "set",
        output: mark.outputRange === undefined ? "unset" : "set",
        exit: mark.exitStatus ?? "absent",
      }
    }
    let current = "first"
    const phase = async (
      name: string,
      feed: string,
      fence = `terminfo-${nonce}-${serial++}`,
      route: { write: (text: string) => void | Promise<void>; shownFeed?: string } = { write: input.write },
    ) => {
      current = name
      await route.write(feed + osc(`1337;SetUserVar=terminfo_fence=${Buffer.from(fence).toString("base64")}`))
      const observed = await untilAppSemanticRead(
        async () => String(await session.readUserVariable("terminfo_fence")),
        (value) => value === fence,
        `${name} user-variable fence`,
        phases,
      )
      const read = await session.readPrompt()
      phases.push({ name, feed: route.shownFeed ?? feed, fence: observed, read: logged(read) })
      return { read, fence: observed }
    }
    const finished =
      osc("133;A") + ITERM_PROMPT_TEXT + osc("133;B") + itermCommand(nonce) + osc("133;C") + "\r\n" + osc("133;D;0")
    const clear = "\x1b[2J\x1b[3J\x1b[H"
    const finishedMark = { mark: "same", state: "FINISHED", command: "set", output: "set", exit: 0 }
    const message = (error: unknown) => (error instanceof Error ? error.message : String(error))
    const unavailableBaseline: AppSemanticReading = {
      status: "unavailable",
      reason:
        "iTerm2 answered PROMPT_UNAVAILABLE after the baseline OSC 133 sequence: the session has no prompt mark (the API's own status, not proof shell integration is absent)",
      detail,
    }
    /** Clear, finish one mark, append the row's tail; the fresh baseline mark names every later read. */
    const baseline = async (name: string, row: ITermPromptRow) => {
      const read = await phase(name, clear + (row.head ?? "") + finished + row.tail(nonce))
      if (read.read.status === "prompt-unavailable") return undefined
      baselineId = read.read.mark.uniquePromptId
      const start = describe(read.read)
      // The row's experiment holds only from its assumed starting mark. A baseline that did not reach it
      // is reported, never graded: a target compared against the wrong start could read as unsupported.
      if (JSON.stringify(start) !== JSON.stringify(row.from ?? finishedMark)) {
        throw new BaselineMiss(
          `iTerm2 prompt mark did not reach this row's ${name} ${JSON.stringify(row.from ?? finishedMark)}; read ${JSON.stringify(start)}`,
        )
      }
      return start
    }
    /** P's initial directory, kept only to restore it; never logged or returned as text. */
    let initialDirectory: string | undefined
    let directoryMoved = false
    let reading: AppSemanticReading
    try {
      reading =
        input.featureId === "extensions.osc633-e"
          ? await measureCommandText()
          : input.featureId === "extensions.osc633-p"
            ? await measureDirectory()
            : input.featureId === "extensions.osc133-p"
              ? await measureSecondaryPrompt()
              : counterpart !== undefined && markRow !== undefined
                ? await measureCounterpart(markRow)
                : await measureRow(markRow as ITermPromptRow)
    } catch (error) {
      reading = {
        status: "invalid",
        reason:
          error instanceof BaselineMiss
            ? error.message
            : `iTerm2 prompt read failed in the ${current} phase: ${message(error)}`,
        detail,
      }
    }
    const restoreFailures: string[] = []
    if (directoryMoved && initialDirectory !== undefined) {
      // 34866 (@cto r1 item 3): 133;D;0 and a clear do not restore a directory; OSC 7 to the initial value
      // does, through the private writer, and the fresh prompt line must read that value back exactly.
      const initial = initialDirectory
      try {
        const restored = await phase(
          "directory-restored",
          osc(`7;file://localhost${pathToFileURL(initial).pathname}`) + "\r\n" + osc("133;A") + ITERM_PROMPT_TEXT,
          `terminfo-${nonce}-directory-restored`,
          {
            write: input.privateWrite as (text: string) => void | Promise<void>,
            shownFeed: "OSC 7 to the initial directory (private)",
          },
        )
        const value = restored.read.status === "mark" ? restored.read.mark.workingDirectory : undefined
        if (value !== initial) restoreFailures.push(`the directory read back as ${String(shown(value))}`)
      } catch (error) {
        restoreFailures.push(`restoring the directory failed: ${message(error)}`)
      }
    }
    try {
      await phase("restored", osc("133;D;0") + clear, `terminfo-${nonce}-restored`)
    } catch (error) {
      restoreFailures.push(`restoring the session failed: ${message(error)}`)
    }
    if (restoreFailures.length > 0) {
      const restore = restoreFailures.join("; ")
      // Any unsuccessful reading, thrown or returned, keeps its own reason first (@cto 5a892117).
      const primary = reading.status === "measured" ? undefined : reading.reason
      reading = {
        status: "invalid",
        reason: primary === undefined ? `iTerm2 prompt row was read, but ${restore}` : `${primary}; then ${restore}`,
        detail,
      }
    }
    return reading

    async function measureRow(row: ITermPromptRow): Promise<AppSemanticReading> {
      const start = await baseline("baseline", row)
      if (start === undefined) return unavailableBaseline
      // The controls run from that start, so an unknown letter that moves the mark fails the controls.
      const unknown = await phase("unknown", osc("133;Z"))
      const handled = await phase("handled", "", `terminfo-control-${nonce}`)
      const before = describe(handled.read)
      const after: object[] = []
      for (const [index, feed] of row.feeds.entries()) {
        after.push(describe((await phase(`target-${index}`, feed(nonce))).read))
      }
      const single = row.feeds.length === 1
      return {
        status: "measured",
        reader: "state",
        runId: input.runId,
        unknown: { before: JSON.stringify(start), after: JSON.stringify(describe(unknown.read)) },
        handled: { before: unknown.fence, after: handled.fence, expected: `terminfo-control-${nonce}` },
        target: {
          before: JSON.stringify(single ? before : row.feeds.map(() => before)),
          after: JSON.stringify(single ? after[0] : after),
          expected: JSON.stringify(single ? row.expected[0] : row.expected),
        },
        detail,
      }
    }

    async function measureCounterpart(row: ITermPromptRow): Promise<AppSemanticReading> {
      const start = await baseline("baseline", row)
      if (start === undefined) return unavailableBaseline
      // The inert unknown is in the target's own namespace.
      const unknown = describe((await phase("unknown", osc("633;Z"))).read)
      const control: object[] = []
      for (const [index, feed] of row.feeds.entries()) {
        control.push(describe((await phase(`control-133-${index}`, feed(nonce))).read))
      }
      // Rebuild the start and bind mark identity to the fresh baseline before the 633 feed.
      const rebuilt = await baseline("rebaseline", row)
      if (rebuilt === undefined) return unavailableBaseline
      const target: object[] = []
      for (const [index, feed] of row.feeds.entries()) {
        target.push(describe((await phase(`target-633-${index}`, as633(feed(nonce)))).read))
      }
      const single = row.feeds.length === 1
      const each = (value: object) => JSON.stringify(single ? value : row.feeds.map(() => value))
      const list = (values: object[]) => JSON.stringify(single ? values[0] : values)
      return {
        status: "measured",
        reader: "state",
        runId: input.runId,
        unknown: { before: JSON.stringify(start), after: JSON.stringify(unknown) },
        handled: { before: each(start), after: list(control), expected: list(row.expected) },
        target: { before: each(rebuilt), after: list(target), expected: list(row.expected) },
        detail,
      }
    }

    async function measureCommandText(): Promise<AppSemanticReading> {
      // GetPrompt's command field, with presence: absent is not empty.
      const text = (read: ITermPromptRead) =>
        JSON.stringify(
          read.status !== "mark"
            ? { command: "prompt-unavailable" }
            : read.mark.command === undefined
              ? { command: "absent" }
              : { command: "text", text: shown(read.mark.command) },
        )
      const prompt = { tail: () => osc("133;A") + ITERM_PROMPT_TEXT + osc("133;B") }
      const first = await phase("baseline", clear + finished + prompt.tail())
      if (first.read.status === "prompt-unavailable") return unavailableBaseline
      const start = text(first.read)
      const unknown = text((await phase("unknown", osc("633;Z"))).read)
      const typed = `terminfo-typed-${nonce}`
      const control = text((await phase("control-typed", typed)).read)
      const controlExpected = JSON.stringify({ command: "text", text: typed })
      // An inert or missing control is unavailable, never unsupported (@cto r1 item 2).
      if (control === start) {
        return {
          status: "unavailable",
          reason: "iTerm2 GetPrompt command text did not move with typed command text; the field cannot grade E here",
          detail,
        }
      }
      // Reset: a fresh prompt must return the field to the start before E is sent.
      const reset = text((await phase("reset", "\r\n" + prompt.tail())).read)
      if (reset !== start) {
        throw new BaselineMiss(
          `iTerm2 command text did not return to its start ${start} after a fresh prompt; read ${reset}`,
        )
      }
      // The E payload differs from the typed control and is never printed as ordinary text.
      const payload = `terminfo-e-${nonce}`
      const target = text((await phase("target-633-e", osc(`633;E;${payload}`))).read)
      detail.nonceVerification = "not tested: OSC 633 E was sent without a nonce"
      return {
        status: "measured",
        reader: "state",
        runId: input.runId,
        unknown: { before: start, after: unknown },
        handled: { before: start, after: control, expected: controlExpected },
        target: { before: reset, after: target, expected: JSON.stringify({ command: "text", text: payload }) },
        detail,
      }
    }

    async function measureSecondaryPrompt(): Promise<AppSemanticReading> {
      // features.json osc133-p: two A controls, then bare P at row 0 col 0 and row 1 col 2. iTerm2 3.6.11
      // and 3.7.9 prompt marks are line marks (VT100ScreenMutableState setPromptStartLine writes prompt_range
      // x 0), so a mark is read as registered-or-not plus its screen row; no column is readable.
      const cells: [number, number][] = [
        [0, 0],
        [1, 2],
      ]
      const at = ([row, column]: [number, number]) => `\x1b[${row + 1};${column + 1}H`
      // An A at the current prompt's own start is a redraw (promptDidStartAt short circuit, issue 10963), so the
      // baseline mark sits on row 3, away from both cells.
      const baselineRow = 3
      const plainRow: ITermPromptRow = { head: "\r\n".repeat(baselineRow), tail: () => "", feeds: [], expected: [] }
      let originLine = 0n
      /** Bind screen rows to the baseline mark just read. */
      const anchorAt = (read: ITermPromptRead, name: string) => {
        const range = read.status === "mark" ? read.mark.promptRange : undefined
        if (range === undefined) throw new BaselineMiss(`iTerm2 ${name} mark has no prompt range to anchor lines`)
        originLine = BigInt(range.start.y) - BigInt(baselineRow)
      }
      // GetPrompt without an id answers lastPromptMark, the prompt mark LOWEST on screen, not the newest
      // (VT100ScreenState lastMarkMustBePrompt walks the interval tree in reverse position order; hosted runs
      // 44354139927 and 44357053950 read marks above the baseline as "same"). Registration is therefore read as
      // the ids ListPrompts gains across a phase, each new mark read by its id for its row.
      // iTerm2 3.7.10 scrolls the old lines away when a mark is set above the last one, so a line number worked out
      // beforehand is wrong (runs 52887884103 and 53008731074: 4 and 6 for lines 0 and 1). The mark is compared with
      // the cursor's line instead, which iTerm2 reports in the same count.
      type Registration = { mark: string; line?: number | string; cursor?: number }
      let known: string[] = []
      const listed = async (): Promise<string[] | string> => {
        try {
          return await session.listPrompts()
        } catch (error) {
          return `ListPrompts failed: ${message(error)}`
        }
      }
      const registered = async (): Promise<{ projection: Registration; ids: string[] } | string> => {
        const ids = await listed()
        if (typeof ids === "string") return ids
        const added = ids.filter((id) => !known.includes(id))
        const removed = known.filter((id) => !ids.includes(id)).length
        known = ids
        if (removed > 0) return { projection: { mark: `removed-${removed}` }, ids: added }
        if (added.length === 0) return { projection: { mark: "same" }, ids: [] }
        if (added.length > 1) return { projection: { mark: `new-${added.length}` }, ids: added }
        const read = await session.readPrompt(added[0])
        const range = read.status === "mark" ? read.mark.promptRange : undefined
        const line = range === undefined ? "absent" : Number(BigInt(range.start.y) - originLine)
        let cursor: number
        try {
          cursor = Number((await session.readCursorLine()) - originLine)
        } catch (error) {
          return `cursor line failed: ${message(error)}`
        }
        return { projection: { mark: "new", line, cursor }, ids: added }
      }
      const blind = (why: string): AppSemanticReading => ({
        status: "unavailable",
        reason: `iTerm2 prompt registration cannot be read without its mark list and cursor line (${why}); OSC 133 P cannot be graded here`,
        detail,
      })
      /** The fields a later write cannot move. GetPrompt fills output end from the cursor, and command and
       * directory from the session when the mark has none (PTYSession getPromptResponseForMark), so those are
       * not history. */
      const stable = (read: ITermPromptRead) =>
        read.status !== "mark"
          ? read.status
          : JSON.stringify([
              read.mark.uniquePromptId,
              read.mark.promptState,
              read.mark.exitStatus,
              read.mark.promptRange,
              read.mark.commandRange,
              read.mark.outputRange?.start,
            ])
      const history = async (): Promise<Map<string, string> | string> => {
        const ids = await listed()
        if (typeof ids === "string") return ids
        try {
          const marks = new Map<string, string>()
          for (const id of ids) marks.set(id, stable(await session.readPrompt(id)))
          return marks
        } catch (error) {
          return message(error)
        }
      }
      const rebind = async (name: string) => {
        if ((await baseline(name, plainRow)) === undefined) return false
        anchorAt((phases.at(-1) as { read: ITermPromptRead }).read, name)
        const ids = await listed()
        if (typeof ids === "string") return ids
        known = ids
        return true
      }
      const first = await rebind("baseline")
      if (first === false) return unavailableBaseline
      if (typeof first === "string") return blind(first)
      const start: Registration = { mark: "same" }
      await phase("unknown", osc("133;Z"))
      const unknown = await registered()
      if (typeof unknown === "string") return blind(unknown)
      // A corrupt control is invalid whatever P later does; the grader only sees it on the measured path.
      if (JSON.stringify(unknown.projection) !== JSON.stringify(start)) {
        return {
          status: "invalid",
          reason: `iTerm2 unknown OSC 133 Z changed the prompt marks (${JSON.stringify(unknown.projection)}); controls failed in this row`,
          detail,
        }
      }
      const controls: Registration[] = []
      for (const [index, cell] of cells.entries()) {
        await phase(`control-133-a-${index}`, at(cell) + osc("133;A"))
        const control = await registered()
        if (typeof control === "string") return blind(control)
        controls.push(control.projection)
      }
      detail.column = "iTerm2 marks whole lines; the column wasn't tested."
      detail.controls = controls
      // An A control that registers no mark on the cursor's line leaves the reader blind here: unavailable, never
      // unsupported. Two different lines, so that a mark set in one fixed place is none.
      const onCursorLines = (marks: readonly Registration[]) =>
        marks.every(({ mark, line, cursor }) => mark === "new" && cursor !== undefined && line === cursor) &&
        new Set(marks.map(({ cursor }) => cursor)).size === marks.length
      if (!onCursorLines(controls)) {
        return {
          status: "unavailable",
          reason: `iTerm2 did not register a new prompt mark on the cursor's line for both OSC 133 A controls (${JSON.stringify(controls)}); P cannot be graded here`,
          detail,
        }
      }
      const again = await rebind("rebaseline")
      if (again === false) return unavailableBaseline
      if (typeof again === "string") return blind(again)
      const before = await history()
      const targets: Registration[] = []
      const targetIds: string[] = []
      for (const [index, cell] of cells.entries()) {
        await phase(`target-133-p-${index}`, at(cell) + osc("133;P"))
        const target = await registered()
        if (typeof target === "string") return blind(target)
        targets.push(target.projection)
        targetIds.push(...target.ids)
      }
      detail.targets = targets
      const after = await history()
      let preserved: string
      if (typeof before === "string" || typeof after === "string") {
        preserved = "not observed"
        detail.history = `not observed: ${typeof before === "string" ? before : String(after)}`
      } else {
        const kept = [...before].every(([id, value]) => after.get(id) === value)
        const added = [...after.keys()].filter((id) => !before.has(id))
        preserved = kept && JSON.stringify(added) === JSON.stringify(targetIds) ? "unchanged" : "changed"
        detail.history = { before: before.size, after: after.size, added: added.length, preserved }
      }
      // #34529 Piece 46 Step 1 (@cpo/term Dec 31 07:59 ruling): iTerm2 marks whole lines, so a new prompt mark
      // standing on the command's line at two different lines with 133;Z setting none and history unchanged decides
      // Supported with "iTerm2 marks whole lines; the column wasn't tested." Unsupported stays strictly unchanged.
      const unmoved = { marks: cells.map(() => start), history: "unchanged" }
      const onOwnLine = (marks: readonly Registration[]) =>
        onCursorLines(marks) ? cells.map(() => ({ mark: "new", line: "the cursor's own" })) : marks
      const expectedMarks = cells.map(() => ({ mark: "new", line: "the cursor's own" }))
      return {
        status: "measured",
        reader: "state",
        runId: input.runId,
        unknown: { before: JSON.stringify(start), after: JSON.stringify(unknown.projection) },
        handled: {
          before: JSON.stringify(cells.map(() => start)),
          after: JSON.stringify(onOwnLine(controls)),
          expected: JSON.stringify(expectedMarks),
        },
        target: {
          before: JSON.stringify(unmoved),
          after: JSON.stringify({ marks: onOwnLine(targets), history: preserved }),
          expected: JSON.stringify({
            marks: expectedMarks,
            history: "unchanged",
          }),
        },
        note: "iTerm2 marks whole lines; the column wasn't tested.",
        detail,
      }
    }

    async function measureDirectory(): Promise<AppSemanticReading> {
      // features.json osc633-p: an exact path comparison, no trailing-slash or symlink normalisation.
      // iTerm2 3.6.11 and 3.7.9 report the directory recorded at the prompt line, so every control, target and the
      // unknown is followed by a fresh prompt line, identically.
      const directory = (read: ITermPromptRead) =>
        read.status === "mark" && read.mark.workingDirectory !== undefined ? read.mark.workingDirectory : null
      const atPrompt = (sequence: string) => sequence + "\r\n" + osc("133;A") + ITERM_PROMPT_TEXT
      const first = await phase("baseline", clear + finished)
      if (first.read.status === "prompt-unavailable") return unavailableBaseline
      const initial = directory(first.read)
      if (initial === null) {
        return {
          status: "unavailable",
          reason: "iTerm2 GetPrompt reported no working directory before the controls, so there is none to restore",
          detail,
        }
      }
      initialDirectory = initial
      directoryMoved = true
      const unknown = directory((await phase("unknown", atPrompt(osc("633;Z")))).read)
      const sentControls = [`/terminfo-osc7-control-A-${nonce}`, `/terminfo-osc7-control-B-${nonce}`]
      const controls: (string | null)[] = []
      for (const [index, path] of sentControls.entries()) {
        controls.push(
          directory((await phase(`control-osc7-${index}`, atPrompt(osc(`7;file://localhost${path}`)))).read),
        )
      }
      const publicPath = (value: string | null) => (value === null ? null : (shown(value) as string))
      if (controls.every((value) => value === initial)) {
        return {
          status: "unavailable",
          reason: "iTerm2 GetPrompt working directory is inert to two distinct OSC 7 controls",
          detail,
        }
      }
      const sentTargets = [`/terminfo-633-cwd-A-${nonce}`, `/terminfo-633-cwd-B-${nonce}`]
      const priors: (string | null)[] = []
      const targets: (string | null)[] = []
      let prior = controls.at(-1) ?? null
      for (const [index, path] of sentTargets.entries()) {
        priors.push(prior)
        prior = directory((await phase(`target-633-p-${index}`, atPrompt(osc(`633;P;Cwd=${path}`)))).read)
        targets.push(prior)
      }
      return {
        status: "measured",
        reader: "state",
        runId: input.runId,
        unknown: { before: String(publicPath(initial)), after: String(publicPath(unknown)) },
        handled: {
          before: JSON.stringify([publicPath(initial), publicPath(controls[0] ?? null)]),
          after: JSON.stringify(controls.map(publicPath)),
          expected: JSON.stringify(sentControls),
        },
        target: {
          before: JSON.stringify(priors.map(publicPath)),
          after: JSON.stringify(targets.map(publicPath)),
          expected: JSON.stringify(sentTargets),
        },
        detail,
      }
    }
  })
}

/** A row's experiment never started from its assumed state: reported as invalid, never graded. */
class BaselineMiss extends Error {}

/**
 * One controlled WezTerm CWD observation for the existing platform owners. The capabilities must bracket each
 * command with their live owner check. `write` is the owner's private TTY writer: restoration must not put the
 * initial host URI into the probe source's publishable write trace (CTO6a2de139).
 */
export async function readWezTermCwd(input: {
  runId: string
  captureDirectory: string
  onRetained: Parameters<typeof retainCaptureArtifact>[3]
  write: (text: string) => void | Promise<void>
  readPane: () => Promise<string>
  readText: () => Promise<string>
}): Promise<AppSemanticReading> {
  const nonce = randomUUID().slice(0, 8)
  const phases: object[] = []
  const privateRecord: { initial?: string; restored?: string; phases: object[] } = { phases }
  const detail: {
    privateEvidence?: string
    initialProtocolPresence: string
    initialSha256?: string
    restoredSha256?: string
    restoredEqual?: boolean
  } = { initialProtocolPresence: "unreported" }
  const retain = () => {
    try {
      retainCaptureArtifact(input.captureDirectory, Buffer.from(JSON.stringify(privateRecord)), "json", (artifact) => {
        detail.privateEvidence = basename(artifact.path)
        input.onRetained(artifact)
      })
    } catch (error) {
      throw new Error("WezTerm OSC7 private evidence retention failed", { cause: error })
    }
  }
  const digest = (value: string) => createHash("sha256").update(value).digest("hex")
  const control = `file:///terminfo-control-${nonce}`
  const target = `file:///terminfo-target-${nonce}`
  let initial: string | undefined
  let mutated = false
  let privateReady = false
  let serial = 0
  let phase = "setup"
  const sample = async (name: string, uri: string, command: "7" | "77") => {
    phase = name
    const marker = `Q-${nonce}-${serial++}`
    const feed = `\x1b[1;1H\x1b[2K\x1b]${command};${uri}\x07${marker}`
    phases.push({ name, feed, marker })
    await input.write(feed)
    const text = await untilAppSemanticRead(input.readText, (value) => value.includes(marker), `${name} marker`, phases)
    phases.push({ name, text })
  }
  try {
    if (!/^[0-9a-f]{32}$/.test(input.runId) || !isAbsolute(input.captureDirectory)) {
      throw new Error("WezTerm OSC7 has no owned run/private capture directory")
    }
    privateReady = true
    retain()
    for (const path of [`/terminfo-control-${nonce}`, `/terminfo-target-${nonce}`]) {
      try {
        statSync(path)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") continue
        throw error
      }
      throw new Error("WezTerm OSC7 control paths are not fresh nonexistent paths")
    }
    phase = "initial owned directory"
    initial = await input.readPane()
    privateRecord.initial = initial
    if (
      !initial.startsWith("file://") ||
      /[\x00-\x1f\x7f]/.test(initial) ||
      initial === control ||
      initial === target
    ) {
      throw new Error("WezTerm OSC7 initial public URI cannot be safely restored")
    }
    retain()
    detail.initialSha256 = digest(initial)
    mutated = true
    await sample("inert control", target, "77")
    const unknown = await input.readPane()
    phases.push({ name: phase, cwd: unknown })
    if (unknown !== initial) throw new Error("WezTerm OSC77 changed the public directory")
    await sample("handled control", control, "7")
    await untilAppSemanticRead(input.readPane, (value) => value === control, "OSC7 handled control", phases)
    await sample("target", target, "7")
    await untilAppSemanticRead(input.readPane, (value) => value === target, "OSC7 target", phases)
    return {
      status: "measured",
      reader: "state",
      runId: input.runId,
      unknown: { before: digest(initial), after: digest(unknown) },
      handled: { before: digest(initial), after: control, expected: control },
      target: { before: control, after: target, expected: target },
      detail,
    }
  } catch (error) {
    phases.push({ name: phase, error: error instanceof Error ? error.message : String(error) })
    return {
      status: "invalid",
      reason: `WezTerm OSC7 ${phase}: read method unavailable here`,
      detail,
    }
  } finally {
    if (mutated && initial !== undefined) {
      try {
        await sample("restoration", initial, "7")
        privateRecord.restored = await untilAppSemanticRead(
          input.readPane,
          (value) => value === initial,
          "OSC7 public directory restoration",
          phases,
        )
        detail.restoredSha256 = digest(privateRecord.restored)
        detail.restoredEqual = privateRecord.restored === initial
      } catch (error) {
        phases.push({ name: "restoration", error: error instanceof Error ? error.message : String(error) })
        try {
          retain()
        } catch (retentionError) {
          throw new AggregateError(
            [error, retentionError],
            "WezTerm OSC7 restoration failed: the pane's reported directory was left changed; private evidence retention also failed",
          )
        }
        throw new Error("WezTerm OSC7 restoration failed: the pane's reported directory was left changed")
      }
    }
    if (privateReady) retain()
  }
}

type NativeEditorSource = {
  appId: "com.microsoft.VSCode" | "cursor"
  assertProcess: (pid: number, collectorAncestor?: boolean) => void | Promise<void>
  capture: (featureId: string, phase: string) => Promise<unknown>
}

type NativeEditorActivation = {
  runId: string
  activationNonce: string
  extensionPid: number
  activatedAt: number
  app: { name: string; version: string }
  requestPath: string
  replyDirectory: string
}

type NativeEditorReply = Pick<NativeEditorActivation, "runId" | "activationNonce" | "extensionPid" | "app"> & {
  featureId: string
  phase: string
  nonce: string
  requestedAt: number
  deadline: number
  evaluatedAt: number
  sequence: number
  delivery: string
  status: string
  terminal: {
    name: string
    processId: { present: boolean; value?: number; reason?: string }
    shellIntegrationCwd: { present: boolean; value?: string; reason?: string }
  }
  executionApi?: Partial<Record<"start" | "end", { present: boolean; reason?: string }>>
  executions?: NativeExecutionFact[]
  awaitedEvent?: { kind: string; met: boolean }
  cwdAtDeadline?: boolean
}

/** One native execution event as the 34666 observer publishes it: digests only, never command text. */
type NativeExecutionFact = {
  eventSequence: number
  kind: "start" | "end"
  execution: string
  commandLine?: {
    present: boolean
    valueSha256?: string
    confidence?: { present: boolean; value?: number; reason?: string }
    isTrusted?: { present: boolean; value?: boolean; reason?: string }
    reason?: string
  }
  exitCode?: { present: boolean; value?: number; reason?: string }
}

/**
 * Native editor rows qualified from execution events that the collector's own written marks cause (34685, @cto
 * 34685-execution-scope-ruling-1435). C and D use the opposite selector as the handled control; 633 E uses a known
 * E payload, since OSC 133 has no E. Every other editor row keeps its refusal.
 *
 * A, B and P (34861, @cto 34861-editor-criterion-r2): the execution API shows command-line confidence and whether an
 * execution started, never a mark's position or earlier history, so these rows decide only a qualified negative and
 * a qualified positive stays PROBE TODO. B, C and D (A and C and D for B rows) stay in the control family. The
 * composites semantic-prompts and osc-633-vscode name no positions, so they may read Supported; they add no negative.
 */
const NATIVE_EXECUTION_ROWS: Record<
  string,
  { mark: "a" | "b" | "p" | "c" | "d" | "e" | "semantic" | "vscode"; selector: "133" | "633"; control: "133" | "633" }
> = {
  "extensions.osc633-c": { mark: "c", selector: "633", control: "133" },
  "extensions.osc133-c": { mark: "c", selector: "133", control: "633" },
  "extensions.osc633-d": { mark: "d", selector: "633", control: "133" },
  "extensions.osc133-d": { mark: "d", selector: "133", control: "633" },
  "extensions.osc633-e": { mark: "e", selector: "633", control: "633" },
  "extensions.osc133-a": { mark: "a", selector: "133", control: "633" },
  "extensions.osc633-a": { mark: "a", selector: "633", control: "133" },
  "extensions.osc133-b": { mark: "b", selector: "133", control: "633" },
  "extensions.osc633-b": { mark: "b", selector: "633", control: "133" },
  "extensions.osc133-p": { mark: "p", selector: "133", control: "633" },
  "extensions.semantic-prompts": { mark: "semantic", selector: "133", control: "133" },
  "extensions.osc-633-vscode": { mark: "vscode", selector: "633", control: "633" },
}

/** The API's TerminalShellExecutionCommandLineConfidence: Low = 0, Medium = 1, High = 2 (vscode.d.ts 1.142.0). */
const COMMAND_LINE_CONFIDENCE = ["low", "medium", "high"] as const

/** Public diagnostic for a native editor reading, which the committed run record keeps verbatim (34666). */
type NativeFailure = { diagnostic: string; privateEvidence?: string; sha256?: string; bytes?: number }

/** A native editor reason reaches the committed record: name the private directories instead of printing them. */
function redactNativeEditorPaths(text: string) {
  let redacted = text
  for (const [name, label] of [
    ["TERMINFO_EDITOR_RUN_DIRECTORY", "<private editor run directory>"],
    ["TERMINFO_CAPTURE_DIRECTORY", "<owned capture directory>"],
  ] as const) {
    const path = process.env[name]
    if (path) redacted = redacted.split(path).join(label)
  }
  return redacted
}

/** One native exchange owner shared by semantic observations and the exact Terminal's title. */
async function createNativeEditorExchange(input: {
  featureId: string
  runId: string
  editor: Pick<NativeEditorSource, "assertProcess">
}) {
  if (
    process.env.TERMINFO_RUN_ID !== input.runId ||
    !/^[0-9a-f]{32}$/.test(input.runId) ||
    process.env.TERMINFO_MUX_KIND
  ) {
    throw new Error("Native editor read has no matching unmultiplexed launch run")
  }
  const detail: {
    identity?: object
    /** A digest of each native reply: the committed record never carries its bytes (terminal name, paths, PID,
     * command lines). The bytes stay in the private retained artifact this entry names (34666, @chief 01ff2c88). */
    nativeObservations: Array<{ phase: string; artifact: string; sha256: string; bytes: number }>
    captures: Array<{ phase: string; observation: unknown }>
    restoration?: object
    nativeFailure?: NativeFailure
    executionTrials?: Array<{ phase: string; selector: string; state: string; commandLine?: object }>
    /** A qualified positive that the row cannot grade keeps its measured control and target states (34861). */
    executionStates?: object
  } = { nativeObservations: [], captures: [] }
  const captureDirectory = process.env.TERMINFO_CAPTURE_DIRECTORY
  if (!captureDirectory || !isAbsolute(captureDirectory)) {
    throw new Error("Native editor read has no owned capture directory")
  }
  // The owned Darwin receipt selected this App; the Linux launcher's environment is not a second authority.
  const directory = process.env.TERMINFO_EDITOR_RUN_DIRECTORY
  if (!directory || !isAbsolute(directory)) throw new Error("Native editor read has no private launch directory")
  const activationPath = join(directory, "editor-activation.json")
  const activationIdentity = statSync(activationPath)
  const activationRaw = readFileSync(activationPath, "utf8")
  const activation = JSON.parse(activationRaw) as NativeEditorActivation
  if (
    activation.runId !== input.runId ||
    typeof activation.activationNonce !== "string" ||
    !/^[0-9a-f-]{36}$/u.test(activation.activationNonce) ||
    !Number.isInteger(activation.extensionPid) ||
    activation.extensionPid <= 0 ||
    !Number.isFinite(activation.activatedAt) ||
    typeof activation.app?.name !== "string" ||
    !activation.app.name ||
    typeof activation.app.version !== "string" ||
    !activation.app.version ||
    activation.requestPath !== join(directory, "editor-request.json") ||
    !isAbsolute(activation.replyDirectory) ||
    dirname(activation.replyDirectory) !== directory
  ) {
    throw new Error("Native editor activation has invalid run/process/App/path binding")
  }
  await input.editor.assertProcess(activation.extensionPid)
  const activationArtifact = join(captureDirectory, "editor-activation-retained.json")
  writeFileSync(activationArtifact, activationRaw)
  // Bounded public identity: the process id and launch paths stay in the private retained artifact (34666).
  detail.identity = {
    runId: activation.runId,
    activationNonce: activation.activationNonce,
    app: { name: activation.app.name, version: activation.app.version },
    activatedAt: activation.activatedAt,
    privateEvidence: basename(activationArtifact),
    sha256: createHash("sha256").update(activationRaw).digest("hex"),
    evidenceLimit: "Same-user files prove correlation with this activation, not which process wrote them",
  }
  let lastSequence = 0
  const availability: { reason?: string } = {}
  const exchange = async (
    phase: string,
    options: {
      expectedCwd?: string
      publishAtDeadline?: boolean
      awaitEvent?: "start" | "end"
      deadlineMs?: number
    } = {},
  ): Promise<NativeEditorReply> => {
    const { expectedCwd, publishAtDeadline, awaitEvent } = options
    const current = statSync(activationPath)
    if (
      current.dev !== activationIdentity.dev ||
      current.ino !== activationIdentity.ino ||
      readFileSync(activationPath, "utf8") !== activationRaw
    ) {
      throw new Error("Native editor activation changed during the row")
    }
    const nonce = randomUUID()
    const replyPath = join(activation.replyDirectory, `${nonce}.json`)
    try {
      statSync(replyPath)
      throw new Error("Native editor reply was present before its request")
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error
    }
    const reader = openAppCommandLog(captureDirectory, replyPath)
    const offset = reader.mark()
    if (offset !== 0) throw new Error("Native editor reply contains data before its request")
    const requestedAt = Date.now()
    if (activation.activatedAt > requestedAt) throw new Error("Native editor activation does not predate its request")
    const request = {
      runId: input.runId,
      featureId: input.featureId,
      phase,
      nonce,
      activationNonce: activation.activationNonce,
      requestedAt,
      deadline: requestedAt + (options.deadlineMs ?? 4500),
      ...(expectedCwd === undefined ? {} : { expectedCwd }),
      ...(publishAtDeadline ? { publishAtDeadline: true } : {}),
      ...(awaitEvent === undefined ? {} : { awaitEvent }),
    }
    const temporary = `${activation.requestPath}.${nonce}.tmp`
    writeFileSync(temporary, JSON.stringify(request), { flag: "wx", mode: 0o600 })
    renameSync(temporary, activation.requestPath)
    // The extension publishes a complete file atomically. Retain even malformed bytes before
    // interpreting them, so a failed read is reviewable rather than disappearing at JSON.parse.
    const retained = await reader.read(0, `editor-${input.featureId}-${phase}-${nonce}.json`, (text) =>
      text.length === 0 ? undefined : text.length,
    )
    detail.nativeObservations.push({
      phase,
      artifact: basename(retained.path),
      sha256: createHash("sha256").update(retained.text).digest("hex"),
      bytes: Buffer.byteLength(retained.text),
    })
    if (!retained.complete) {
      try {
        // The extension's error record names private paths: retain its exact bytes privately, publish a digest.
        const bytes = readFileSync(join(directory, "editor-reader-errors.jsonl"))
        const privateEvidence = `editor-reader-errors-${phase}.jsonl`
        writeFileSync(join(captureDirectory, privateEvidence), bytes)
        detail.nativeFailure = {
          diagnostic: "Native reader error record retained privately",
          privateEvidence,
          sha256: createHash("sha256").update(bytes).digest("hex"),
          bytes: bytes.length,
        }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error
        detail.nativeFailure = { diagnostic: "No native reader error record was created before the reply deadline" }
      }
      availability.reason = "Native editor reply deadline expired; no fresh API observation"
      throw new Error(availability.reason)
    }
    const reply = JSON.parse(retained.text) as NativeEditorReply
    if (
      reply.runId !== input.runId ||
      reply.featureId !== input.featureId ||
      reply.phase !== phase ||
      reply.nonce !== nonce ||
      reply.activationNonce !== activation.activationNonce ||
      reply.extensionPid !== activation.extensionPid ||
      reply.requestedAt !== requestedAt ||
      reply.deadline !== request.deadline ||
      reply.app?.name !== activation.app.name ||
      reply.app.version !== activation.app.version ||
      reply.status !== "observed" ||
      !Number.isInteger(reply.sequence) ||
      reply.sequence <= lastSequence ||
      !Number.isFinite(reply.evaluatedAt) ||
      reply.evaluatedAt < requestedAt ||
      reply.evaluatedAt > request.deadline ||
      !["interval", "watcher", "startup", "shell-integration"].includes(reply.delivery) ||
      typeof reply.terminal?.name !== "string" ||
      (input.featureId !== "collector.owned-editor-title" && reply.terminal.name === "")
    ) {
      throw new Error("Native editor reply has stale or mismatched activation/request/process binding")
    }
    const nativePid = reply.terminal.processId
    if (
      nativePid?.present === false &&
      typeof nativePid.reason === "string" &&
      nativePid.reason !== "" &&
      !("value" in nativePid)
    ) {
      availability.reason = `Native editor terminal.processId is unavailable: ${nativePid.reason}`
      throw new Error(availability.reason)
    }
    if (
      nativePid?.present !== true ||
      typeof nativePid.value !== "number" ||
      !Number.isSafeInteger(nativePid.value) ||
      nativePid.value <= 0
    ) {
      throw new Error("Native editor reply has an invalid terminal process PID")
    }
    await input.editor.assertProcess(reply.extensionPid)
    await input.editor.assertProcess(nativePid.value, true)
    lastSequence = reply.sequence
    const cwd = reply.terminal.shellIntegrationCwd
    if (
      typeof cwd?.present !== "boolean" ||
      (cwd.present && typeof cwd.value !== "string") ||
      (!cwd.present && (typeof cwd.reason !== "string" || "value" in cwd))
    ) {
      throw new Error("Native editor reply does not distinguish a CWD value from native API absence")
    }
    return reply
  }
  return { exchange, detail, availability }
}

/** Private owner wiring: replies come from its held Terminal, never the requested title or activeTerminal. */
export function createNativeEditorTitleReader(input: {
  runId: string
  assertProcess: NativeEditorSource["assertProcess"]
}): NonNullable<TermProbeSource["readTitle"]> {
  let source: ReturnType<typeof createNativeEditorExchange> | undefined
  return async () => {
    source ??= createNativeEditorExchange({
      featureId: "collector.owned-editor-title",
      runId: input.runId,
      editor: { assertProcess: input.assertProcess },
    })
    const { exchange } = await source
    return (await exchange("title")).terminal.name
  }
}

/** Native API replies from the single Terminal object held by this run's generated extension. */
async function readNativeEditorState(input: {
  featureId: string
  runId: string
  write: (text: string) => void
  editor: NativeEditorSource
}): Promise<AppSemanticReading> {
  const { exchange, detail, availability } = await createNativeEditorExchange(input)
  const sample = async (phase: string, expectedCwd?: string): Promise<string | undefined> => {
    const cwd = (await exchange(phase, { expectedCwd })).terminal.shellIntegrationCwd
    if (expectedCwd !== undefined && (!cwd.present || cwd.value !== expectedCwd)) {
      availability.reason =
        "Native editor did not observe the expected CWD; unchanged or absent state does not decide support"
      throw new Error(availability.reason)
    }
    return cwd.present ? cwd.value : undefined
  }
  const osc = (value: string) => `\x1b]${value}\x07`
  // 34685: staged native execution trials. Each trial is read after A/B, after C (before D), then after D, and
  // joined by execution identity; extra, stale, unpaired or other-execution facts make the row invalid, never a
  // grade. Reads whose emptiness could decide Unsupported wait the full deadline; reads expected empty use a short
  // one, since a late event then shows up as an extra fact in a later window and invalidates the row.
  async function readNativeExecutionRow(row: (typeof NATIVE_EXECUTION_ROWS)[string]): Promise<AppSemanticReading> {
    let lastEventSequence = 0
    let executionCaptured = false
    let executionReading: AppSemanticReading | undefined
    const trials: NonNullable<typeof detail.executionTrials> = []
    detail.executionTrials = trials
    const facts = (reply: NativeEditorReply) => {
      for (const kind of ["start", "end"] as const) {
        const api = reply.executionApi?.[kind]
        if (api?.present === false && typeof api.reason === "string" && api.reason !== "") {
          availability.reason = `Native editor execution event API is unavailable: ${api.reason}`
          throw new Error(availability.reason)
        }
        if (api?.present !== true) throw new Error("Native editor reply has no execution event API record")
      }
      if (!Array.isArray(reply.executions)) throw new Error("Native editor reply has no execution window")
      for (const fact of reply.executions) {
        if (
          !Number.isSafeInteger(fact.eventSequence) ||
          fact.eventSequence <= lastEventSequence ||
          (fact.kind !== "start" && fact.kind !== "end") ||
          typeof fact.execution !== "string"
        ) {
          throw new Error("Native editor execution facts are stale, out of order or malformed")
        }
        lastEventSequence = fact.eventSequence
      }
      return reply.executions
    }
    const read = async (phase: string, awaitEvent: "start" | "end", full: boolean) => {
      const reply = await exchange(phase, { awaitEvent, ...(full ? {} : { deadlineMs: 1500 }) })
      if (reply.awaitedEvent?.kind !== awaitEvent || typeof reply.awaitedEvent.met !== "boolean") {
        throw new Error("Native editor reply did not honour the awaited execution event")
      }
      const window = facts(reply)
      if (reply.awaitedEvent.met !== window.some((fact) => fact.kind === awaitEvent)) {
        throw new Error("Native editor execution window contradicts its awaited-event record")
      }
      return window
    }
    // One trial in three writes, each read apart: setup (A/B), the C stage, then D. `complete` waits the full
    // deadline after D even with no start, so an empty window is a complete observation (34861: with no B, VS Code
    // fires no event at all). `synthesized` admits the start-and-end pair D creates when C never arrived
    // (commandDetectionCapability.ts:390-397); only the C-stage window counts as this trial's start.
    const staged = async (
      phase: string,
      bytes: { ab: string; c: string; d: string },
      options: { full: boolean; complete?: boolean; synthesized?: boolean; ended?: boolean },
    ) => {
      input.write(bytes.ab)
      if ((await read(`${phase}-ab`, "start", false)).length !== 0) {
        throw new Error(`Native editor execution event arrived before C in ${phase}; the trial cannot be attributed`)
      }
      input.write(bytes.c)
      const afterC = await read(`${phase}-c`, "start", options.full)
      if (afterC.length > 1 || afterC.some((fact) => fact.kind !== "start")) {
        throw new Error(`Native editor execution window after C in ${phase} holds extra or unpaired facts`)
      }
      const start = afterC[0]
      input.write(bytes.d)
      const afterD = await read(`${phase}-d`, "end", options.complete === true || (options.full && start !== undefined))
      const [first, second] = afterD
      if (
        options.synthesized === true &&
        start === undefined &&
        afterD.length === 2 &&
        first?.kind === "start" &&
        second?.kind === "end" &&
        second.execution === first.execution
      ) {
        return { start, end: second, synthesized: first }
      }
      if (afterD.length > 1 || afterD.some((fact) => fact.kind !== "end")) {
        throw new Error(`Native editor execution window after D in ${phase} holds extra or unpaired facts`)
      }
      const end = afterD[0]
      if (end !== undefined && start === undefined) {
        // An end with no start in this trial cannot be attributed to these bytes (@cto 1435 amendment 1).
        throw new Error(`Native editor execution end in ${phase} has no start in this trial; the event is unpaired`)
      }
      if (start !== undefined && end !== undefined && end.execution !== start.execution) {
        throw new Error(`Native editor execution end in ${phase} belongs to another execution`)
      }
      if (options.ended === true && start !== undefined && end === undefined) {
        // A started trial that never ends would leave its command state for the next one (@cto ruling 2, fix 3).
        throw new Error(`Native editor execution in ${phase} did not end at D; the next trial would not start clean`)
      }
      return { start, end }
    }
    const trial = (
      phase: string,
      selector: string,
      options: { code?: number; command?: string; commandSelector?: string; nonce?: string; full: boolean },
    ) => {
      const suffix = options.nonce === undefined || options.nonce === "" ? "" : `;${options.nonce}`
      const command =
        options.command === undefined ? "" : osc(`${options.commandSelector ?? selector};E;${options.command}${suffix}`)
      return staged(
        phase,
        {
          ab: osc(`${selector};A`) + osc(`${selector};B`),
          c: command + osc(`${selector};C`),
          d: osc(`${selector};D;${options.code ?? 0}`),
        },
        { full: options.full },
      )
    }
    // A prompt and a one-line command, so B sits past column 0 and VS Code can read Medium; the marks given are
    // written in place, an omitted mark is simply absent, and every started trial must end at D (34861).
    const prompted = (
      phase: string,
      marks: { a?: string; b?: string; e?: string; c?: string; d: string },
      options: { complete?: boolean; synthesized?: boolean } = {},
    ) =>
      staged(
        phase,
        {
          ab: (marks.a === undefined ? "" : osc(marks.a)) + "$ " + (marks.b === undefined ? "" : osc(marks.b)) + "true",
          c: (marks.e === undefined ? "" : osc(marks.e)) + (marks.c === undefined ? "" : osc(marks.c)) + "\r\nok",
          d: osc(marks.d) + "\r\n",
        },
        { full: true, ended: true, ...options },
      )
    type Trial = Awaited<ReturnType<typeof trial>>
    const started = (result: Trial) => (result.start === undefined ? "none" : "start")
    const ended = (result: Trial) =>
      result.end === undefined
        ? "none"
        : result.end.exitCode?.present === true
          ? `end:${result.end.exitCode.value}`
          : "end:absent"
    const digest = (text: string) => createHash("sha256").update(text).digest("hex")
    const commanded = (result: Trial, command: string) =>
      result.start?.commandLine?.present === true && result.start.commandLine.valueSha256 === digest(command)
        ? "cmd:match"
        : "cmd:absent"
    const confidence = (result: Trial) => {
      if (result.start === undefined) return "none"
      const value = result.start.commandLine?.confidence
      if (value?.present !== true || typeof value.value !== "number") return "confidence:absent"
      return COMMAND_LINE_CONFIDENCE[value.value] ?? `confidence:${value.value}`
    }
    const record = (phase: string, selector: string, state: string, result: Trial) => {
      const line = result.start?.commandLine
      trials.push({
        phase,
        selector,
        state,
        ...((row.mark === "e" || row.mark === "vscode") && line !== undefined
          ? {
              commandLine: {
                present: line.present,
                ...(line.reason === undefined ? {} : { reason: line.reason }),
                confidence: line.confidence,
                isTrusted: line.isTrusted,
              },
            }
          : {}),
      })
      return state
    }
    // E is honoured only with the editor's own nonce: CommandDetectionCapability.setCommandLine then sets the
    // PromptInputModel, which UnixPtyHeuristics.handleCommandExecuted copies into the command at C (34894).
    const rawNonce = process.env.VSCODE_NONCE
    const nonce = typeof rawNonce === "string" && /^[A-Za-z0-9_-]{1,128}$/u.test(rawNonce) ? rawNonce : undefined
    try {
      facts(await exchange("initial"))
      let unknown: { before: string; after: string }
      let handled: { before: string; after: string; expected: string }
      let target: { before: string; after: string; expected: string }
      let note: string | undefined
      if (row.mark === "a" || row.mark === "p") {
        // #34529 Piece 46 Step 1 (@cpo/term Dec 31 07:59 ruling): state counts.
        // VS Code reads Medium only with a prompt start, a command start past column 0 and a one-line command
        // (commandDetectionCapability.ts:93-123), so A/P moves the start event's confidence from Low to Medium.
        // Both omission and a made-up selector (9999) must stay Low in the same run, and the twin selector must work.
        const promptTrial = async (phase: string, mark: string | undefined) => {
          const marks = { b: `${row.control};B`, c: `${row.control};C`, d: `${row.control};D;0` }
          const result = await prompted(phase, mark === undefined ? marks : { a: mark, ...marks })
          return record(phase, mark ?? "none", confidence(result), result)
        }
        const [early, late] = row.mark === "a" ? [`${row.control};A`, `${row.control};A`] : ["133;A", "633;A"]
        const before = await promptTrial("handled-before", early)
        const result = await promptTrial("target", row.mark === "a" ? `${row.selector};A` : "133;P")
        const after = await promptTrial("handled-after", late)
        const omitted = await promptTrial("omitted", undefined)
        const madeUp = await promptTrial("unknown-selector", row.mark === "a" ? "9999;A" : "9999;P")
        unknown = { before: "low|low", after: `${omitted}|${madeUp}` }
        handled = { before: "low|low", after: `${before}|${after}`, expected: "medium|medium" }
        target = { before: "low", after: result, expected: "medium" }
        note = "The column wasn't tested."
      } else if (row.mark === "b") {
        // #34529 Piece 46 Step 1 (@cpo/term Dec 31 07:59 ruling): state counts.
        // With no command start (or a made-up selector 9999;B) VS Code fires no execution event at all
        // (UnixPtyHeuristics.handleCommandExecuted, commandDetectionCapability.ts:574-589), so B decides whether
        // one execution starts while the twin selector works.
        const commandTrial = async (phase: string, mark: string | undefined) => {
          const marks = { a: `${row.control};A`, c: `${row.control};C`, d: `${row.control};D;0` }
          const result = await prompted(phase, mark === undefined ? marks : { ...marks, b: mark }, { complete: true })
          return record(phase, mark ?? "none", started(result), result)
        }
        const before = await commandTrial("handled-before", `${row.control};B`)
        const result = await commandTrial("target", `${row.selector};B`)
        const after = await commandTrial("handled-after", `${row.control};B`)
        const omitted = await commandTrial("omitted", undefined)
        const madeUp = await commandTrial("unknown-selector", "9999;B")
        unknown = { before: "none|none", after: `${omitted}|${madeUp}` }
        handled = { before: "none|none", after: `${before}|${after}`, expected: "start|start" }
        target = { before: "none", after: result, expected: "start" }
        note = "The column wasn't tested."
      } else if (row.mark === "semantic") {
        // Prompt start (Medium against the no-A Low control), output start (a start in the C-stage window and
        // none before) and command end at both exit codes. Without C, and with an unknown letter in its place,
        // the C stage must start nothing; D may then synthesize the start, which does not count.
        const marks = { a: "133;A", b: "133;B", c: "133;C" }
        const full = (result: Trial) => `${confidence(result)}:${ended(result)}`
        const zero = await prompted("target-0", { ...marks, d: "133;D;0" })
        const one = await prompted("target-1", { ...marks, d: "133;D;1" })
        const noPrompt = await prompted("handled", { b: "133;B", c: "133;C", d: "133;D;0" })
        const noOutput = await prompted("unknown-no-c", { a: "133;A", b: "133;B", d: "133;D;0" }, { synthesized: true })
        const letter = await prompted("unknown-letter", { ...marks, c: "133;Y", d: "133;D;0" }, { synthesized: true })
        unknown = {
          before: "none|none",
          after: `${record("unknown-no-c", "133", started(noOutput), noOutput)}|${record("unknown-letter", "133", started(letter), letter)}`,
        }
        handled = { before: "none", after: record("handled", "133", confidence(noPrompt), noPrompt), expected: "low" }
        // The row adds no negative branch (ruling 2): `before` is a state no reading takes, so the grader can
        // return Supported or PROBE TODO, never Unsupported.
        target = {
          before: "none",
          after: `${record("target-0", "133", full(zero), zero)}|${record("target-1", "133", full(one), one)}`,
          expected: "medium:end:0|medium:end:1",
        }
      } else if (row.mark === "vscode") {
        // VS Code-specific metadata: E makes the command line High and, with the nonce, its value. Two distinct
        // payloads over the same buffer text, and the same setup without E read first, below High.
        const marks = { a: "633;A", b: "633;B", c: "633;C", d: "633;D;0" }
        const suffix = nonce === undefined ? "" : `;${nonce}`
        const omitted = await prompted("unknown-no-e", marks)
        const omittedState = confidence(omitted)
        const known = `terminfo-control-${randomUUID()}`
        const first = await prompted("handled", { ...marks, e: `633;E;${known}${suffix}` })
        const chosen = `terminfo-target-${randomUUID()}`
        const second = await prompted("target", { ...marks, e: `633;E;${chosen}${suffix}` })
        const below = omittedState === "low" || omittedState === "medium" ? "below-high" : omittedState
        unknown = { before: "below-high", after: record("unknown-no-e", "633", below, omitted) }
        handled = {
          before: "cmd:absent",
          after: record("handled", "633", `${confidence(first)}:${commanded(first, known)}`, first),
          expected: "high:cmd:match",
        }
        target = {
          before: "cmd:absent",
          after: record("target", "633", `${confidence(second)}:${commanded(second, chosen)}`, second),
          expected: "high:cmd:match",
        }
      } else if (row.mark === "c") {
        const control = await trial("unknown", "9999", { full: false })
        unknown = { before: "none", after: record("unknown", "9999", started(control), control) }
        const known = await trial("handled", row.control, { full: true })
        handled = { before: "none", after: record("handled", row.control, started(known), known), expected: "start" }
        const result = await trial("target", row.selector, { full: true })
        target = { before: "none", after: record("target", row.selector, started(result), result), expected: "start" }
      } else if (row.mark === "d") {
        const control = await trial("unknown", "9999", { code: 0, full: false })
        unknown = { before: "none", after: record("unknown", "9999", ended(control), control) }
        const pair = async (phase: string, selector: string) => {
          const states = []
          for (const code of [0, 17]) {
            const result = await trial(`${phase}-${code}`, selector, { code, full: true })
            states.push(record(`${phase}-${code}`, selector, ended(result), result))
          }
          return states.join("|")
        }
        handled = { before: "none|none", after: await pair("handled", row.control), expected: "end:0|end:17" }
        target = { before: "none|none", after: await pair("target", row.selector), expected: "end:0|end:17" }
      } else {
        // An E under an unknown selector must not set the command line; known and target payloads differ.
        // VS Code 1.142.0 and Cursor 3.25.9 CommandDetectionCapability.setCommandLine updates PromptInputModel only
        // when the E sequence's nonce matches VSCODE_NONCE, and UnixPtyHeuristics.handleCommandExecuted overwrites
        // currentCommand.command from PromptInputModel at 633;C (34894, run 44267909484).
        const unknownCommand = `terminfo-unknown-${randomUUID()}`
        const control = await trial("unknown", "633", {
          command: unknownCommand,
          commandSelector: "9999",
          nonce,
          full: true,
        })
        unknown = { before: "cmd:absent", after: record("unknown", "633", commanded(control, unknownCommand), control) }
        const knownCommand = `terminfo-control-${randomUUID()}`
        const known = await trial("handled", "633", { command: knownCommand, nonce, full: true })
        handled = {
          before: "cmd:absent",
          after: record("handled", "633", commanded(known, knownCommand), known),
          expected: "cmd:match",
        }
        const targetCommand = `terminfo-target-${randomUUID()}`
        const result = await trial("target", "633", { command: targetCommand, nonce, full: true })
        target = {
          before: "cmd:absent",
          after: record("target", "633", commanded(result, targetCommand), result),
          expected: "cmd:match",
        }
      }
      detail.captures.push({ phase: "target", observation: await input.editor.capture(input.featureId, "target") })
      executionCaptured = true
      executionReading = {
        status: "measured",
        reader: "state",
        runId: input.runId,
        unknown,
        handled,
        target,
        ...(note !== undefined && { note }),
        detail,
      }
    } catch (error) {
      executionReading = {
        status: availability.reason === undefined ? "invalid" : "unavailable",
        reason: redactNativeEditorPaths(error instanceof Error ? error.message : String(error)),
        detail,
      }
    } finally {
      if (!executionCaptured) {
        try {
          detail.captures.push({
            phase: "failed-read",
            observation: await input.editor.capture(input.featureId, "failed-read"),
          })
        } catch (error) {
          executionReading = {
            status: "invalid",
            reason: `Native editor evidence capture failed: ${redactNativeEditorPaths(String(error))}`,
            detail,
          }
        }
      }
    }
    return executionReading
  }
  const executionRow = NATIVE_EXECUTION_ROWS[input.featureId]
  if (executionRow !== undefined) return readNativeExecutionRow(executionRow)
  let restore: string | undefined
  let mutated = false
  let captured = false
  let reading: AppSemanticReading | undefined
  try {
    const original = await sample("initial")
    const isOsc7 = input.featureId === "extensions.osc7-cwd"
    if (input.featureId !== "extensions.osc633-p" && !isOsc7) {
      availability.reason = "Native editor API supplies no typed observable for this row"
      throw new Error(availability.reason)
    }
    if (original !== undefined) restore = fileURLToPath(original)
    const baseline = `/terminfo-fixture-${randomUUID()}`
    mutated = true
    input.write(osc("633;A") + osc(`633;P;Cwd=${baseline}`))
    const baselineValue = await sample("baseline", pathToFileURL(baseline).toString())
    if (restore === undefined) {
      if (baselineValue === undefined) throw new Error("Native editor baseline has no CWD to restore")
      restore = fileURLToPath(baselineValue)
      detail.restoration = { scope: "measured fixture baseline", reason: "Initial native API CWD was absent" }
    }
    const unknownBefore = await sample("unknown-before")
    input.write(
      osc(
        isOsc7
          ? `9999;file://localhost/terminfo-unknown-${randomUUID()}`
          : `9999;Cwd=/terminfo-unknown-${randomUUID()}`,
      ),
    )
    const unknownAfter = await sample("unknown-after")
    const handledBefore = await sample("handled-before")
    const handled = `/terminfo-control-${randomUUID()}`
    input.write(osc(`633;P;Cwd=${handled}`))
    const handledExpected = pathToFileURL(handled).toString()
    const handledAfter = await sample("handled-after", handledExpected)
    const targetBefore = await sample("target-before")
    const target = `/terminfo-target-${randomUUID()}`
    const targetExpected = pathToFileURL(target).toString()
    let targetAfter: string | undefined
    if (isOsc7) {
      input.write(osc(`7;file://localhost${target}`))
      // #37240 (@cto 4d841f19): only the OSC 7 target sample opts into publishAtDeadline; controls
      // and restoration keep strict expectedCwd refusal. Matching targetExpected decides supported;
      // an unchanged value at deadline stays probe-todo (unavailable) with the exact unproven note.
      const reply = await exchange("target-after", { expectedCwd: targetExpected, publishAtDeadline: true })
      const cwd = reply.terminal.shellIntegrationCwd
      if (!cwd.present || cwd.value !== targetExpected) {
        availability.reason =
          "OSC 7 did not reach shellIntegration.cwd; whether the editor tracks it elsewhere is unproven"
        throw new Error(availability.reason)
      }
      targetAfter = cwd.value
    } else {
      input.write(osc(`633;P;Cwd=${target}`))
      targetAfter = await sample("target-after", targetExpected)
    }
    detail.captures.push({ phase: "target", observation: await input.editor.capture(input.featureId, "target") })
    captured = true
    if (
      unknownBefore === undefined ||
      unknownAfter === undefined ||
      handledBefore === undefined ||
      handledAfter === undefined ||
      targetBefore === undefined ||
      targetAfter === undefined
    ) {
      availability.reason = "Native editor CWD controls contain an absent API value"
      throw new Error(availability.reason)
    }
    reading = {
      status: "measured",
      reader: "state",
      runId: input.runId,
      unknown: { before: unknownBefore, after: unknownAfter },
      handled: { before: handledBefore, after: handledAfter, expected: handledExpected },
      target: { before: targetBefore, after: targetAfter, expected: targetExpected },
      detail,
    }
  } catch (error) {
    reading = {
      status: availability.reason === undefined ? "invalid" : "unavailable",
      reason: redactNativeEditorPaths(error instanceof Error ? error.message : String(error)),
      detail,
    }
  } finally {
    if (!captured) {
      try {
        detail.captures.push({
          phase: "failed-read",
          observation: await input.editor.capture(input.featureId, "failed-read"),
        })
      } catch (error) {
        reading = {
          status: "invalid",
          reason: `Native editor evidence capture failed: ${redactNativeEditorPaths(String(error))}`,
          detail,
        }
      }
    }
    if (mutated && restore !== undefined) {
      try {
        input.write(osc(`633;P;Cwd=${restore}`))
        await sample("restored", pathToFileURL(restore).toString())
      } catch (error) {
        reading = {
          status: "invalid",
          reason: `Native editor fixture restoration failed: ${redactNativeEditorPaths(String(error))}`,
          detail,
        }
      }
    } else if (mutated) {
      detail.restoration = {
        scope: "owned disposable fixture",
        status: "unrestored",
        reason: "No native CWD value was observed to restore; owned run cleanup is required",
      }
    }
  }
  if (reading === undefined) throw new Error("Native editor sampling completed without a reading")
  return reading
}

/** Owned App/mux read, with native editor observation selected outside the generic grader. */
async function readWezTermIconName(input: {
  write: (text: string) => void
  readTitle: () => Promise<string>
  runId: string
  titleA: string
  payloadB: string
  osc1: boolean
}): Promise<AppSemanticReading> {
  const { write, readTitle, runId, titleA, payloadB, osc1 } = input
  const phases: Array<{ selector: number; payload: string; title: string; rereads: number }> = []
  const set = async (selector: number, payload: string, expected: string, previous: string) => {
    write(`\x1b]${selector};${payload}\x07`)
    const { value, rereads } = await settledTitle(readTitle, expected, previous)
    phases.push({ selector, payload, title: value, rereads })
    return value
  }
  const detail = { titleA, phases }
  const gap = (reason: string): AppSemanticReading => ({ status: "unavailable", reason, detail })
  const plain = JSON.stringify([titleA, null])
  const expected = JSON.stringify([osc1 ? titleA : payloadB, payloadB])
  let controlled = plain
  const measured = (title: string, icon: string | null): AppSemanticReading => ({
    status: "measured",
    reader: "state",
    runId,
    unknown: { before: plain, after: plain },
    handled: { before: plain, after: controlled, expected: controlled },
    target: { before: controlled, after: JSON.stringify([title, icon]), expected },
    detail,
  })

  // WezTerm exposes the effective title on X11: a nonempty icon takes precedence over the window title.
  // Clearing the icon reads the underlying title on the same owned window without setting that title.
  if (osc1) {
    if ((await set(1, payloadB, payloadB, titleA)) !== payloadB)
      return gap("OSC 1 did not expose the icon on the owned WezTerm title")
    const title = await set(1, "", titleA, payloadB)
    return title === titleA ? measured(title, payloadB) : gap("Clearing OSC 1 did not expose the original window title")
  }

  const iconControl = `control-${payloadB}`
  if ((await set(1, iconControl, iconControl, titleA)) !== iconControl)
    return gap("OSC 1 did not establish an owned icon control")
  const titleControl = `control-${titleA}`
  if ((await set(2, titleControl, titleControl, iconControl)) !== iconControl)
    return gap("Changing the WezTerm title with OSC 2 did not keep the icon visible")
  if ((await set(1, "", titleControl, iconControl)) !== titleControl)
    return gap("Clearing OSC 1 did not expose the changed WezTerm title")
  if ((await set(1, iconControl, iconControl, titleControl)) !== iconControl)
    return gap("OSC 1 did not re-establish the owned icon control")
  controlled = JSON.stringify([titleControl, iconControl])
  if ((await set(0, payloadB, payloadB, iconControl)) !== payloadB)
    return gap("OSC 0 did not expose its payload on the owned title surface")

  const titleProbe = `window-${payloadB}`
  const shown = await set(2, titleProbe, titleProbe, payloadB)
  if (shown === titleProbe) return measured(payloadB, null)
  return gap("Could not distinguish the OSC 0 icon and window title on the owned surface")
}

export async function readAppSemanticState(
  input: {
    appId?: string
    featureId: string
    write: (text: string) => void
    runId: string
    mux?: "tmux" | "screen" | "herdr" | "zellij"
    readTitle?: ClipboardAdapter["readTitle"]
    withIconNameFixture?: ClipboardAdapter["withIconNameFixture"]
    /** Private port supplied only by the verified owner; the checkpoint fences the same pane writes. */
    readCwd?: (checkpoint?: {
      row: number
      marker: string
      phase?: "unknown" | "handled" | "target" | "restore"
      expectedPath?: string
    }) => Promise<{ uri: string; detail: object } | { path: string; detail: object }>
    /**
     * The verified owner's private TTY writer (34870, 34905): Terminal.app's and cmux's restoration feeds carry the
     * session's own directory, which must stay out of the probe source's publishable write trace (CTO6a2de139).
     */
    privateWrite?: (text: string) => void | Promise<void>
    onRetained?: Parameters<typeof retainCaptureArtifact>[3]
    /**
     * Private port supplied only by the verified macOS WezTerm owner (34646): the owned pane's top rows from its
     * bundle CLI `get-text`, already passed through weztermHyperlinkText when `escapes` is set.
     */
    readRows?: (escapes: boolean) => Promise<string>
  } & ({ editor: NativeEditorSource; executable?: never } | { editor?: never; executable: LiveExecutable }),
): Promise<AppSemanticReading> {
  const detail: { commands: Array<{ argv: string[]; stdout: string }>; phases: object[]; identity?: object } = {
    commands: [],
    phases: [],
  }
  try {
    const env = process.env
    if (env.TERMINFO_RUN_ID !== input.runId || !/^[0-9a-f]{32}$/.test(input.runId)) {
      throw new Error("App semantic reader has no matching launch run")
    }
    if (input.mux !== (env.TERMINFO_MUX_KIND || undefined)) {
      throw new Error("App semantic reader mux identity differs from its owned attachment")
    }
    if (input.editor !== undefined) {
      try {
        return await readNativeEditorState({ ...input, editor: input.editor })
      } catch (error) {
        // Setup can fail before sampling starts (for example, activation never completed).
        // The caller already verified its owner; retain that window on this failure too.
        const reason = redactNativeEditorPaths(error instanceof Error ? error.message : String(error))
        try {
          const observation = await input.editor.capture(input.featureId, "failed-read")
          return {
            status: "invalid",
            reason,
            detail: {
              nativeFailure: { diagnostic: reason },
              nativeObservations: [],
              captures: [{ phase: "failed-read", observation }],
            },
          }
        } catch (captureError) {
          return {
            status: "invalid",
            reason: `${reason}; native editor evidence capture failed: ${redactNativeEditorPaths(String(captureError))}`,
            detail: {
              nativeFailure: { diagnostic: reason },
              captureFailure: redactNativeEditorPaths(String(captureError)),
            },
          }
        }
      }
    }
    if (input.featureId === "extensions.osc0-icon-title" || input.featureId === "extensions.osc1-icon") {
      const fixture = input.withIconNameFixture
      const readTitle = input.readTitle
      if (input.mux || !fixture || !readTitle) {
        return {
          status: "unavailable",
          reason: input.mux
            ? "A multiplexer has no icon name; the outer terminal's row applies"
            : "No owned native App icon fixture",
        }
      }
      const osc1 = input.featureId === "extensions.osc1-icon"
      return await fixture(input.write, async (readIcon) => {
        const nonce = randomUUID().slice(0, 8)
        const titleA = `icon-title-a-${nonce}`
        const payloadB = `icon-name-b-${nonce}`
        // #34932: each read after a write settles past what the surface showed before it, through the one title settle
        // (#34836); WezTerm 13:06Z read the previous title right after OSC 2 and graded the control as failed.
        const prior = { title: await readTitle(), icon: await readIcon() }
        input.write(`\x1b]2;${titleA}\x07`)
        const set = {
          title: (await settledTitle(readTitle, titleA, prior.title)).value,
          icon: await readIcon(),
        }
        if (set.title !== titleA) {
          return { status: "invalid", reason: "OSC 2 did not set title A", detail: { titleA, prior, set } }
        }
        if (input.appId === "wezterm" && set.icon === null) {
          return readWezTermIconName({ write: input.write, readTitle, runId: input.runId, titleA, payloadB, osc1 })
        }
        input.write(`\x1b]${osc1 ? "1" : "0"};${payloadB}\x07`)
        const after = {
          // OSC 0 also sets the title; OSC 1 leaves it at title A, which the first read already shows.
          title: (await settledTitle(readTitle, osc1 ? titleA : payloadB, titleA)).value,
          icon: (await settledTitle(readIcon, payloadB, set.icon)).value,
        }
        const before = JSON.stringify([set.title, set.icon])
        const seen = JSON.stringify([after.title, after.icon])
        const expected = JSON.stringify([titleA, payloadB])
        return {
          status: "measured",
          reader: "state",
          runId: input.runId,
          unknown: { before, after: before },
          handled: { before, after: before, expected: before },
          target: { before, after: seen, expected },
          detail: { titleA, payloadB, title: after.title, icon: after.icon },
        }
      })
    }
    const appId = input.appId ?? env.TERMINFO_TARGET_ID
    if (
      input.mux === "screen" ||
      (!input.mux &&
        appId !== "kitty" &&
        appId !== "ghostty" &&
        appId !== "wezterm" &&
        appId !== "alacritty" &&
        appId !== "cmux" &&
        // 34870: Terminal.app has only its owned cwd getter; without one it has no reader here.
        !(appId === "terminal-app" && input.readCwd !== undefined))
    ) {
      return { status: "unavailable", reason: "No semantic reader for this App", detail }
    }
    const capture = env.TERMINFO_CAPTURE_DIRECTORY
    if (!capture || !isAbsolute(capture)) throw new Error("App semantic reader has no owned artifact directory")
    const run = (argv: [string, ...string[]]) => {
      const stdout = execFileSync(argv[0], argv.slice(1), {
        encoding: "utf8",
        timeout: 5000,
        maxBuffer: 8 * 1024 * 1024,
      })
      detail.commands.push({ argv, stdout })
      return stdout
    }
    const until = (read: () => string | Promise<string>, complete: (value: string) => boolean, name: string) =>
      untilAppSemanticRead(read, complete, name, detail.phases)
    const osc = (body: string) => `\x1b]${body}\x07`
    const nonce = randomUUID().slice(0, 8)
    /**
     * The OSC 8 state rows: plain, made-up OSC 888, handled control URI, target id+URI, each read back with its
     * hyperlink escapes. `readRows` is the owner's text read of the pane's top rows (tmux capture-pane, or the
     * WezTerm CLI get-text, on Linux or through the macOS owner's port).
     */
    const readOsc8 = async (readRows: (escapes: boolean) => string | Promise<string>): Promise<AppSemanticReading> => {
      let serial = 0
      const sample = async (number: number, feed: string) => {
        const marker = `Q-${nonce}-${serial++}`
        input.write(`\x1b[${number};1H\x1b[2K${feed}${marker}`)
        await until(
          () => readRows(false),
          (value) => value.split("\n")[number - 1]?.includes(marker) === true,
          "OSC8 marker",
        )
        const escaped = await readRows(true)
        const line = escaped.split("\n")[number - 1]
        const index = line?.lastIndexOf(marker) ?? -1
        if (line === undefined || index < 0) throw new Error(`Unreadable OSC8 row${number}`)
        // Zellij fills the line with blanks up to the window's edge; they stand after the marker and say nothing.
        const value = line.slice(0, index) + line.slice(index + marker.length).trimEnd()
        detail.phases.push({ number, feed, marker, line, escaped, value })
        return value
      }
      const controlUri = `https://control-${nonce}.invalid/osc8`
      const targetId = "ex-link-1"
      const targetUri = "https://terminfo.dev/osc8"
      input.write("\x1b]8;;\x07\x1b[2J\x1b[3J\x1b[H")
      try {
        const initial = await sample(1, "linked after ")
        const unknown = await sample(1, `${osc(`888;id=${targetId};${targetUri}`)}linked${osc("888;;")} after `)
        const handled = await sample(2, `${osc(`8;;${controlUri}`)}linked${osc("8;;")} after `)
        const target = await sample(3, `${osc(`8;id=${targetId};${targetUri}`)}linked${osc("8;;")} after `)
        return {
          status: "measured",
          reader: "state",
          runId: input.runId,
          unknown: { before: initial, after: unknown },
          handled: {
            before: initial,
            after: handled,
            expected: `\x1b]8;;${controlUri}\x1b\\linked\x1b]8;;\x1b\\ after `,
          },
          target: {
            before: initial,
            after: target,
            expected: `\x1b]8;id=${targetId};${targetUri}\x1b\\linked\x1b]8;;\x1b\\ after `,
          },
          detail,
        }
      } finally {
        input.write("\x1b]8;;\x07\x1b[2J\x1b[3J\x1b[H")
      }
    }
    const readCwdPhases = async <T extends { cwd: string }>(
      initial: T,
      sample: (number: number, feed: string) => Promise<T>,
      restore: () => Promise<void>,
      expectedValue: (value: string) => string = (value) => value,
      // A reader whose fresh values must exist (Kitty's launch enters them) passes its own; `unchanged` names it.
      fresh?: { control: string; target: string; unchanged: string },
    ): Promise<AppSemanticReading> => {
      const controlPath = fresh?.control ?? `file://localhost/terminfo-control-${nonce}`
      const isOsc7 = input.featureId === "extensions.osc7-cwd"
      const targetPath =
        fresh?.target ?? (isOsc7 ? `file://localhost/terminfo-target-${nonce}` : `/terminfo-target-${nonce}`)
      try {
        if (isOsc7 && (initial.cwd === controlPath || initial.cwd === targetPath)) {
          throw new Error("tmux OSC7 control and target paths must be fresh")
        }
        const unknown = await sample(1, osc(isOsc7 ? `77;${targetPath}` : "133;Z"))
        const unknownReading = {
          before: isOsc7 ? initial.cwd : JSON.stringify(initial),
          after: isOsc7 ? unknown.cwd : JSON.stringify(unknown),
        }
        const handled = await sample(2, osc(`7;${controlPath}`))
        const target = await sample(3, osc(isOsc7 ? `7;${targetPath}` : `633;P;Cwd=${targetPath}`))
        if (isOsc7 && target.cwd === handled.cwd) {
          return {
            status: "invalid",
            reason: fresh?.unchanged ?? "tmux OSC7 target left pane_path unchanged after its same-command control",
            detail,
          }
        }
        return {
          status: "measured",
          reader: "state",
          runId: input.runId,
          unknown: unknownReading,
          handled: { before: initial.cwd, after: handled.cwd, expected: expectedValue(controlPath) },
          target: { before: handled.cwd, after: target.cwd, expected: expectedValue(targetPath) },
          detail,
        }
      } finally {
        await restore()
      }
    }
    const ownedRows = input.readRows
    if (ownedRows) {
      // 34646: WezTerm 20240203-110809-5046fc22 on macOS reads OSC 8 through its owner's bundle CLI get-text,
      // the reader its Linux row already uses (@cto 17dda1f9 named this route when the no-way row was removed).
      if (
        input.mux ||
        appId !== "wezterm" ||
        env.TERMINFO_TARGET_VERSION !== "20240203-110809-5046fc22" ||
        input.featureId !== "extensions.osc8"
      ) {
        return { status: "unavailable", reason: "No reviewed owned row reader for this App/feature", detail }
      }
      detail.identity = { executable: input.executable, runId: input.runId }
      return await readOsc8(ownedRows)
    }
    const ownedCwd = input.readCwd
    if (ownedCwd) {
      // Each reviewed getter names its app, the version its source was read at, and the ids it can decide.
      const reviewed =
        (appId === "wezterm" &&
          env.TERMINFO_TARGET_VERSION === "20240203-110809-5046fc22" &&
          input.featureId === "extensions.osc633-p") ||
        // 34601: Ghostty 1.4.0's AppleScript `working directory` (macos/Ghostty.sdef:98, ScriptTerminal.swift).
        (appId === "ghostty" &&
          env.TERMINFO_TARGET_VERSION === "1.4.0" &&
          (input.featureId === "extensions.osc633-p" || input.featureId === "extensions.osc7-cwd")) ||
        // 34870 (@cto 34870-terminalapp-cwd-r1): Terminal.app 2.15's window AXDocument, read through JXA AX.
        (appId === "terminal-app" &&
          env.TERMINFO_TARGET_VERSION === "2.15" &&
          input.featureId === "extensions.osc633-p") ||
        // 34905 + 38274: cmux 0.65.2 / 0.65.2.2 control-socket `workspace.current` current_directory.
        (appId === "cmux" &&
          (env.TERMINFO_TARGET_VERSION === "0.65.2" || env.TERMINFO_TARGET_VERSION === "0.65.2.2") &&
          input.featureId === "extensions.osc633-p")
      if (input.mux || !reviewed) {
        return { status: "unavailable", reason: "No reviewed owned cwd getter for this App/feature", detail }
      }
      // Terminal.app runs the accepted two-control, two-target experiment with restoration (r1 item 1); the other
      // reviewed getters keep their existing single-pair recipe unchanged.
      const pairs = appId === "terminal-app"
      // Run 44392648569: Terminal.app 2.15 clears AXDocument (kAXErrorNoValue) for an OSC 7 path that does not
      // exist, so nonce paths cannot move it. Its controls and targets are four fresh, empty directories this run
      // creates beside its capture area and removes after restoration (@cto r1 Q1 fallback; Kitty's precedent).
      const made: string[] = []
      let sentControls: string[] = []
      let sentTargets: string[] = []
      const freshDirectory = (name: string) => {
        const path = join(dirname(capture), `osc7-${name}-${nonce}`)
        mkdirSync(path)
        made.push(path)
        const real = realpathSync(path)
        if (!/^\/[A-Za-z0-9._/-]*$/.test(real)) {
          throw new Error(
            `Terminal.app cwd directory cannot be written literally in a file URI: ${JSON.stringify(real)}`,
          )
        }
        return real
      }
      const restoration: { attempted: boolean; equal: boolean | null } = { attempted: false, equal: null }
      const privateWrite = input.privateWrite
      const cmuxPrivateWrite = appId === "cmux" ? privateWrite : undefined
      if (appId === "cmux" && cmuxPrivateWrite === undefined) {
        return {
          status: "invalid",
          reason: "cmux owned cwd reader requires the owner's private restoration writer",
          detail,
        }
      }
      let restoredEqual = false
      let restoreFailed = false
      const observe = async (): Promise<AppSemanticReading> => {
        // Terminal.app 2.15 serialises AXDocument with one trailing slash (34841 ax-0..6.json, file:///private/var/);
        // its adapter alone removes exactly one, never from "/" (r1 item 3). No case, symlink or host folding.
        const pathValue = (value: string) => {
          const path = value.startsWith("file:") ? decodeURIComponent(new URL(value).pathname) : value
          return pairs && path.length > 1 && path.endsWith("/") ? path.slice(0, -1) : path
        }
        const get = async (checkpoint?: {
          row: number
          marker: string
          phase?: "unknown" | "handled" | "target" | "restore"
          expectedPath?: string
        }) => {
          const read = await ownedCwd(checkpoint)
          let reading: { cwd: string; rawUri?: string; host?: string; sourceKind: string }
          if ("path" in read) {
            // A path getter has no host to compare: Ghostty stores OSC 7 only after its own local-host check
            // (src/termio/stream_handler.zig reportPwd), and "" is its "no pwd yet".
            reading = { cwd: read.path, sourceKind: "undetermined" }
          } else {
            const uri = new URL(read.uri)
            if (uri.protocol !== "file:") throw new Error(`Owned cwd getter returned a non-file URI: ${read.uri}`)
            reading = { cwd: pathValue(read.uri), rawUri: read.uri, host: uri.hostname, sourceKind: "undetermined" }
          }
          detail.phases.push({ ...(checkpoint && { checkpoint }), reading, receipt: read.detail })
          return reading
        }
        const initial = await get()
        if (pairs) {
          sentControls = [freshDirectory("control-A"), freshDirectory("control-B")]
          sentTargets = [freshDirectory("target-A"), freshDirectory("target-B")]
        }
        const processCwd = process.cwd()
        const freshPaths = pairs
          ? [...sentControls, ...sentTargets]
          : [`/terminfo-control-${nonce}`, `/terminfo-target-${nonce}`]
        if (freshPaths.includes(processCwd) || freshPaths.includes(initial.cwd)) {
          throw new Error("Owned cwd control/target must differ from process and baseline cwd")
        }
        detail.identity = { executable: input.executable, runId: input.runId, processCwd }
        let serial = 0
        let mutated = false
        const sample = async (number: number, feed: string) => {
          mutated = true
          const marker = `Q-${nonce}-${serial++}`
          const phase: "unknown" | "handled" | "target" = number === 1 ? "unknown" : number === 2 ? "handled" : "target"
          const expectedPath =
            number === 1 ? initial.cwd : number === 2 ? `/terminfo-control-${nonce}` : `/terminfo-target-${nonce}`
          const text = `\x1b[${number};1H${feed}${marker}`
          if (pairs && number >= 2) {
            // 34935 (@cto option A): Terminal.app's two OSC 7 controls and two OSC 633 P targets name run-owned
            // directories under the runner's capture area. They go through the owner's private writer, so the
            // public trace (rawReplies and callLog) omits them; the exact ordered bytes stay in private evidence,
            // marked written only once the write returned.
            if (privateWrite === undefined) throw new Error("Terminal.app cwd needs the owner's private writer")
            const stimulus = {
              row: number,
              stimulus: number <= 3 ? "osc7-control" : "osc633p-target",
              feed: text,
              written: false,
            }
            detail.phases.push({ stimulus })
            await privateWrite(text)
            stimulus.written = true
          } else {
            input.write(text)
          }
          const reading = await get({ row: number, marker, phase, expectedPath })
          const expectedHost = number === 1 ? initial.host : new URL("file://localhost/").hostname
          // Host is compared only between URI readings; a path getter's readings never carry one.
          if (reading.rawUri !== undefined && reading.host !== expectedHost) {
            throw new Error(
              `Owned cwd host mismatch: expected ${expectedHost}, read ${reading.host}; ${reading.rawUri}`,
            )
          }
          return reading
        }
        if (!pairs) {
          return readCwdPhases(
            initial,
            sample,
            async () => {
              if (cmuxPrivateWrite === undefined) {
                detail.phases.push({ note: "pane left pinned; owner closes it at end of run" })
                return
              }
              if (!mutated) return
              try {
                // eslint-disable-next-line no-control-regex -- raw OSC restoration data must contain no terminal controls
                if (!initial.cwd.startsWith("/") || /[\x00-\x1f\x7f]/u.test(initial.cwd)) {
                  throw new Error("Owned cwd initial path cannot be safely encoded for restoration")
                }
                // Ghostty reportPwd (src/termio/stream_handler.zig:1357-1391) parses OSC 7 via RFC 3986 std.Uri and
                // requires a non-empty local hostname (src/os/hostname.zig:96-119 isLocal returns true for "localhost"
                // and false for ""). WHATWG pathToFileURL().href emits "file:///path" (empty host), so use .pathname.
                const restoreUri = `file://localhost${pathToFileURL(initial.cwd).pathname}`
                const marker = `Q-${nonce}-${serial++}`
                await cmuxPrivateWrite(`\x1b[4;1H${osc(`7;${restoreUri}`)}${marker}`)
                const restored = await get({
                  row: 4,
                  marker,
                  phase: "restore",
                  expectedPath: initial.cwd,
                })
                if (restored.cwd !== initial.cwd) {
                  throw new Error("Owned cwd restoration read back a different directory")
                }
                restoredEqual = true
              } catch (error) {
                restoredEqual = false
                restoreFailed = true
                detail.phases.push({
                  phase: "restore",
                  error: error instanceof Error ? error.message : String(error),
                })
              }
            },
            pathValue,
          )
        }
        // The probe's own experiment (probe-defs extensions.ts promptCwdPropertyResult) in the reading fields the
        // iTerm2 arm already uses: both OSC 7 controls must read back exactly before either 633 P target counts.
        const initialUri = initial.rawUri
        if (privateWrite === undefined || initialUri === undefined || /[\x00-\x1f\x7f]/.test(initialUri)) {
          return {
            status: "invalid",
            reason: "Terminal.app cwd needs the owner's private writer and a restorable initial file URI",
            detail,
          }
        }
        let reading: AppSemanticReading
        try {
          const unknown = await sample(1, osc("133;Z"))
          const controls: string[] = []
          for (const [index, path] of sentControls.entries()) {
            restoration.attempted = true
            controls.push((await sample(2 + index, osc(`7;file://localhost${path}`))).cwd)
          }
          if (controls.every((value) => value === initial.cwd)) {
            reading = {
              status: "unavailable",
              reason: "Terminal.app AXDocument did not move for two distinct fresh run-owned OSC 7 control directories",
              detail,
            }
          } else {
            const priors: string[] = []
            const targets: string[] = []
            let prior = controls.at(-1) as string
            for (const [index, path] of sentTargets.entries()) {
              priors.push(prior)
              prior = (await sample(4 + index, osc(`633;P;Cwd=${path}`))).cwd
              targets.push(prior)
            }
            reading = {
              status: "measured",
              reader: "state",
              runId: input.runId,
              unknown: { before: initial.cwd, after: unknown.cwd },
              handled: {
                before: JSON.stringify([initial.cwd, controls[0]]),
                after: JSON.stringify(controls),
                expected: JSON.stringify(sentControls.map(pathValue)),
              },
              target: {
                before: JSON.stringify(priors),
                after: JSON.stringify(targets),
                expected: JSON.stringify(sentTargets.map(pathValue)),
              },
              detail,
            }
          }
        } catch (error) {
          detail.phases.push({ error: error instanceof Error ? error.message : String(error) })
          reading = { status: "invalid", reason: ownedCwdFailure(error), detail }
        }
        if (!restoration.attempted) return reading
        // Restore through the owner's private TTY writer, so the initial URI never enters the public feed trace,
        // and read it back under its own fence (r1 item 1). A failed restore keeps the reading's own reason first.
        let restoreFailure: string | undefined
        try {
          const marker = `Q-${nonce}-restore`
          await privateWrite(`\x1b[6;1H\x1b]7;${initialUri}\x07${marker}`)
          const restored = await get({ row: 6, marker })
          restoration.equal = restored.cwd === initial.cwd
          if (!restoration.equal) restoreFailure = "the initial directory did not read back after restoration"
        } catch (error) {
          detail.phases.push({ restoreError: error instanceof Error ? error.message : String(error) })
          restoreFailure = `restoring the initial directory failed: ${ownedCwdFailure(error)}`
        }
        if (restoreFailure === undefined) return reading
        const primary = reading.status === "measured" ? undefined : reading.reason
        return {
          status: "invalid",
          reason:
            primary === undefined
              ? `Terminal.app cwd was read, but ${restoreFailure}`
              : `${primary}; then ${restoreFailure}`,
          detail,
        }
      }
      let reading: AppSemanticReading
      try {
        reading = await observe()
      } catch (error) {
        detail.phases.push({ phase: "primary", error: error instanceof Error ? error.message : String(error) })
        reading = {
          status: "invalid",
          reason: pairs ? ownedCwdFailure(error) : "Owned cwd observation failed; see private evidence",
        }
      }
      if (cmuxPrivateWrite !== undefined && (restoreFailed || !restoredEqual) && reading.status === "measured") {
        reading = { status: "invalid", reason: "Owned cwd restoration failed; see private evidence" }
      }
      // The run's directories go only after restoration has been read; a failed removal is named, never dropped,
      // and follows any earlier failure the way a failed restoration does.
      for (const path of made.reverse()) {
        try {
          rmdirSync(path)
        } catch (error) {
          detail.phases.push({ cleanupError: error instanceof Error ? error.message : String(error) })
          const removal = "could not remove a run-owned control directory"
          reading = {
            status: "invalid",
            reason:
              reading.status === "measured"
                ? `Terminal.app cwd was read, but ${removal}`
                : `${reading.reason}; then ${removal}`,
          }
        }
      }
      const bytes = Buffer.from(JSON.stringify({ reading, detail, processCwd: process.cwd() }))
      // The shared phase reader is private. Clear its diagnostic carrier before any
      // retention failure reaches the outer, publishable error result.
      detail.commands.length = 0
      detail.phases.length = 0
      delete detail.identity
      let privateEvidence: string | undefined
      try {
        const onRetained = input.onRetained
        if (onRetained === undefined) throw new Error("Missing owned artifact observer")
        retainCaptureArtifact(capture, bytes, "json", (artifact) => {
          onRetained(artifact)
          privateEvidence = basename(artifact.path)
        })
      } catch (error) {
        throw new Error("Owned cwd private evidence retention failed", { cause: error })
      }
      const publicDetail = pairs
        ? { privateEvidence, initialSourceKind: "undetermined", paneLeftPinned: !restoration.equal, restoration }
        : cmuxPrivateWrite === undefined
          ? { privateEvidence, initialSourceKind: "undetermined", paneLeftPinned: true }
          : { privateEvidence, initialSourceKind: "undetermined", restoredEqual }
      if (reading.status !== "measured" || reading.reader !== "state") {
        // Terminal.app's reasons are built from phases and error numbers only (r1 item 4), so they publish as read;
        // an inert pair of controls stays unavailable (TODO), never invalid.
        if (pairs && reading.status !== "measured") {
          return { status: reading.status, reason: reading.reason, detail: publicDetail }
        }
        return {
          status: "invalid",
          reason: reading.status !== "measured" ? reading.reason : "Owned cwd observation failed; see private evidence",
          detail: publicDetail,
        }
      }
      const fresh = pairs
        ? [...sentControls, ...sentTargets]
        : [`/terminfo-control-${nonce}`, `/terminfo-target-${nonce}`]
      // A run-owned directory publishes as its own name under a fixed label, never the runner's absolute path; the
      // same mapping applies to sent and read values, so the grade is unchanged.
      const publicValue = (value: string) =>
        fresh.includes(value)
          ? pairs
            ? `/run-owned/${basename(value)}`
            : value
          : createHash("sha256").update(value).digest("hex")
      // The pair experiment's handled/target fields are JSON arrays: hash each element, keep the array.
      const publicField = (value: string) =>
        pairs ? JSON.stringify((JSON.parse(value) as string[]).map(publicValue)) : publicValue(value)
      return {
        ...reading,
        unknown: { before: publicValue(reading.unknown.before), after: publicValue(reading.unknown.after) },
        handled: {
          before: publicField(reading.handled.before),
          after: publicField(reading.handled.after),
          expected: publicField(reading.handled.expected),
        },
        target: {
          before: publicField(reading.target.before),
          after: publicField(reading.target.after),
          expected: publicField(reading.target.expected),
        },
        detail: publicDetail,
      }
    }
    const mux = input.mux === "tmux"
    // #34529 Piece 123 pt 3: never fall into the direct-outer-terminal branch (e.g. Kitty's "report"
    // reader) for non-tmux multiplexers (herdr, zellij, screen). Run 117 fell through here for Herdr
    // 0.9.5, wrote Kitty's unknown-OSC 7654/7655 sentinels inside Herdr, and hung waiting for Kitty's
    // daemon.log to print 7655 completion when Herdr drops unknown OSCs.
    if (input.mux !== undefined && !mux) {
      return {
        status: "unavailable",
        reason: `No reviewed App semantic reader for ${input.mux} ${input.featureId}`,
        detail,
      }
    }
    let pane: string | undefined
    let tmux: ((...args: string[]) => string) | undefined
    let appPid: number | undefined
    let subject: { kind: string; id: string; version: string; os: string }
    if (mux) {
      const socket = readFileSync(join(dirname(capture), "mux-socket.txt"), "utf8").trim()
      pane = env.TMUX_PANE
      const binding = env.TMUX?.split(",")
      if (
        !pane ||
        !/^%\d+$/.test(pane) ||
        binding?.[0] !== socket ||
        !statSync(socket).isSocket() ||
        !socket.endsWith(`/terminfo-${input.runId}.sock`)
      ) {
        throw new Error("App semantic reader tmux socket/pane changed")
      }
      tmux = (...args) => run(["tmux", "-S", socket, ...args])
      const identity = tmux(
        "display-message",
        "-p",
        "-t",
        pane,
        "#{version}\t#{pid}\t#{pane_id}\t#{pane_pid}\t#{pane_tty}\t#{socket_path}",
      )
        .trim()
        .split("\t")
      const version = identity[0]
      if (
        !version ||
        identity[1] !== binding[1] ||
        identity[2] !== pane ||
        Number(identity[3]) !== process.pid ||
        identity[4] !== readlinkSync("/proc/self/fd/0") ||
        identity[5] !== socket
      ) {
        throw new Error(`App semantic reader tmux owner changed: ${JSON.stringify(identity)}`)
      }
      detail.identity = { identity, runId: input.runId }
      subject = { kind: "mux", id: "tmux", version, os: "linux" }
    } else {
      const versionLine = appId === undefined ? undefined : linuxVersionLine[appId]
      if (appId === undefined || versionLine === undefined) {
        return { status: "unavailable", reason: "No semantic reader for this App", detail }
      }
      const pid = kittyAncestor(input.executable)
      appPid = pid
      if (appId === "kitty" && String(pid) !== env.KITTY_PID) {
        throw new Error("App semantic reader Kitty PID differs from its owned ancestor")
      }
      const versionExecutable =
        appId === "wezterm" ? join(dirname(input.executable.path), "wezterm") : input.executable.path
      const versionText = run([versionExecutable, "--version"])
      const version = versionLine.exec(versionText)?.[1]
      if (!version || version !== env.TERMINFO_TARGET_VERSION) {
        throw new Error(`App semantic reader ${appId} version differs from its launch`)
      }
      detail.identity = { pid, executable: input.executable, version, runId: input.runId }
      subject = { kind: "term", id: appId, version, os: "linux" }
    }
    const row = declarations.find(
      (entry) =>
        entry.kind === subject.kind &&
        entry.id === subject.id &&
        entry.version === subject.version &&
        entry.os === subject.os &&
        entry.featureId === input.featureId &&
        (entry.reader !== undefined || entry.pending !== undefined),
    )
    if (!row?.reader) {
      return {
        status: "unavailable",
        reason:
          row?.pending ?? `No reviewed App semantic reader for ${subject.id} ${subject.version} ${input.featureId}`,
        detail,
      }
    }
    /**
     * Kitty's own remote control on this run's private socket: the reader must talk to the socket and window this run
     * made, never the person's. Kitty 0.49.2 (prompt, cwd) and 0.51.1 (OSC 8) all read through it.
     */
    const kittyRemote = (label: string) => {
      const socket = env.KITTY_LISTEN_ON
      const windowId = env.KITTY_WINDOW_ID
      const socketPath = join(dirname(capture), `kitty-${input.runId}.sock`)
      if (
        socket !== `unix:${socketPath}` ||
        !windowId ||
        !/^[1-9]\d*$/.test(windowId) ||
        !statSync(socketPath).isSocket()
      ) {
        throw new Error(`${label} read requires this run's private socket and window ID`)
      }
      const kitten = join(dirname(input.executable.path), "kitten")
      const remote = (...args: string[]) => run([kitten, "@", "--to", socket, ...args, "--match", `id:${windowId}`])
      return { socket, windowId, kitten, remote }
    }
    if (row.reader === "wezterm-zones") {
      const dir = env.TERMINFO_WEZTERM_ZONES_DIR?.trim()
      if (!dir) {
        return {
          status: "unavailable",
          reason: "WezTerm semantic-zone reader directory is not configured (TERMINFO_WEZTERM_ZONES_DIR)",
          detail,
        }
      }
      const paneRaw = env.WEZTERM_PANE?.trim()
      if (!paneRaw || !/^\d+$/.test(paneRaw)) {
        throw new Error("WezTerm semantic-zone reader requires numeric WEZTERM_PANE")
      }
      const paneId = Number(paneRaw)
      const configProof = verifyWezTermZonesConfig({
        configPath: env.TERMINFO_WEZTERM_ZONES_CONFIG,
        expectedSha256: env.TERMINFO_WEZTERM_ZONES_CONFIG_SHA256 ?? env.TERMINFO_OUTER_CONFIG_SHA256,
        nonDefaultSetting: env.TERMINFO_NON_DEFAULT_SETTING,
      })
      const client = createFileWezTermZonesClient({ dir, paneId })
      return await readWezTermZones({
        featureId: input.featureId as WezTermZonesFeature,
        runId: input.runId,
        write: input.write,
        configProof,
        client,
      })
    }
    if (row.reader === "kitty-prompt" || row.reader === "kitty-cwd") {
      const kittyLabel = row.reader === "kitty-cwd" ? "Kitty cwd" : "Kitty prompt"
      const { socket, windowId, kitten, remote } = kittyRemote(kittyLabel)
      const readWindow = () => {
        const tree: unknown = JSON.parse(remote("ls"))
        if (!Array.isArray(tree)) throw new Error(`${kittyLabel} ls returned no window tree`)
        const osWindows: readonly unknown[] = tree
        const windows: unknown[] = []
        for (const osWindow of osWindows) {
          const tabs =
            osWindow !== null && typeof osWindow === "object" ? (osWindow as Record<string, unknown>).tabs : undefined
          if (!Array.isArray(tabs)) throw new Error(`${kittyLabel} ls returned no tabs`)
          const tabRecords: readonly unknown[] = tabs
          for (const tab of tabRecords) {
            const entries =
              tab !== null && typeof tab === "object" ? (tab as Record<string, unknown>).windows : undefined
            if (!Array.isArray(entries)) throw new Error(`${kittyLabel} ls returned no windows`)
            windows.push(...entries)
          }
        }
        const window = windows[0] as Record<string, unknown> | undefined
        if (
          windows.length !== 1 ||
          !window ||
          window.id !== Number(windowId) ||
          window.pid !== process.pid ||
          typeof window.at_prompt !== "boolean" ||
          !Number.isSafeInteger(window.last_cmd_exit_status) ||
          typeof window.title !== "string"
        ) {
          throw new Error(`${kittyLabel} ls did not identify this collector's window and semantic fields`)
        }
        return { prompt: window.at_prompt, exit: window.last_cmd_exit_status as number, title: window.title }
      }
      const output = () => remote("get-text", "--extent", "last_cmd_output").replace(/\r\n/g, "\n").trimEnd()
      const original = readWindow()
      if (/[\x00-\x1f\x7f]/.test(original.title)) throw new Error(`${kittyLabel} fixture cannot restore its title`)
      let serial = 0
      const phase = async (name: string, feed: string, title = `terminfo-${nonce}-${serial++}`) => {
        input.write(feed + osc(`2;${title}`))
        let reading = readWindow()
        await until(
          () => {
            reading = readWindow()
            return reading.title
          },
          (value) => value === title,
          `${name} title fence`,
        )
        detail.phases.push({ name, feed, reading })
        return reading
      }
      if (row.reader === "kitty-cwd") {
        // 33628 (@cto 1957): Kitty 0.49.2 exposes its OSC 7 report only to a launch with --cwd=last_reported, which
        // starts a background child in path_from_osc7_url(screen.last_reported_cwd) when the source window has one
        // (window.py CwdRequest.cwd_of_child, then boss.py's Popen(cwd=)), else in the window's process cwd. The child
        // must enter that path, so control and target are two fresh, empty directories this run creates in its private
        // directory and removes. Each phase's title fence proves Kitty parsed its bytes before the launch reads.
        const literal = (path: string) => {
          if (!/^\/[A-Za-z0-9._/-]*$/.test(path)) {
            throw new Error(`Kitty cwd path cannot be written literally in a file URI: ${JSON.stringify(path)}`)
          }
          return path
        }
        const privateDir = dirname(capture)
        const kittyCwd = readlinkSync(`/proc/${appPid}/cwd`)
        let reads = 0
        const read = async () => {
          const out = join(privateDir, `osc7-read-${nonce}-${reads++}`)
          run([
            kitten,
            "@",
            "--to",
            socket,
            "launch",
            "--type=background",
            "--source-window",
            `id:${windowId}`,
            "--cwd=last_reported",
            "--",
            "/bin/sh",
            "-c",
            'pwd -P > "$1.part" && mv "$1.part" "$1"',
            "sh",
            out,
          ])
          // The child renames its one line into place, so the file existing means the read completed.
          const bytes = await until(
            () => (existsSync(out) ? readFileSync(out, "utf8") : ""),
            (value) => value !== "",
            `Kitty cwd read ${basename(out)}`,
          )
          rmSync(out)
          if (!/^[^\n]+\n$/.test(bytes)) throw new Error(`Kitty cwd read was not one line: ${JSON.stringify(bytes)}`)
          const reading = { cwd: bytes.slice(0, -1) }
          detail.phases.push({ name: "cwd read", file: basename(out), reading })
          return reading
        }
        const initial = await read()
        literal(initial.cwd)
        const made: string[] = []
        try {
          const fresh = (name: string) => {
            const path = join(privateDir, `osc7-${name}-${nonce}`)
            mkdirSync(path)
            made.push(path)
            return literal(realpathSync(path))
          }
          const control = fresh("control")
          const target = fresh("target")
          const others = [process.cwd(), kittyCwd, initial.cwd]
          if (control === target || others.includes(control) || others.includes(target)) {
            throw new Error("Kitty cwd control and target must differ from each other and every baseline cwd")
          }
          detail.identity = { ...detail.identity, kittyCwd, processCwd: process.cwd(), control, target }
          let serial = 0
          const sample = async (_number: number, feed: string) => {
            await phase(`cwd ${serial++}`, feed)
            return read()
          }
          return await readCwdPhases(
            initial,
            sample,
            async () => {
              // Kitty cannot clear last_reported_cwd: restore the observed public path, and say initial OSC 7
              // presence is neither restored nor reported (@cto a35de3e1, 1957).
              await phase("restored", osc(`7;file://${initial.cwd}`), original.title)
              const restored = await read()
              detail.phases.push({ restoration: "observed public path; initial OSC 7 presence not reported" })
              if (restored.cwd !== initial.cwd) {
                throw new Error(`Kitty cwd restoration read ${restored.cwd}, not ${initial.cwd}`)
              }
            },
            (uri) => uri.slice("file://".length),
            {
              control: `file://${control}`,
              target: `file://${target}`,
              unchanged: "Kitty OSC7 target left the launch cwd unchanged after its same-command control",
            },
          )
        } finally {
          for (const path of made.reverse()) rmdirSync(path)
        }
      }
      const commandOutput = `terminfo-output-${nonce}`
      try {
        input.write("\x1b[2J\x1b[3J\x1b[H")
        if (input.featureId === "extensions.osc133-p") {
          // #34529 Piece 56B: test OSC 133;P at two distinct rows with the same at_prompt reader as 133;A.
          // A seen and P and Z not seen -> No; P seen -> Yes.
          const rows = [2, 5] as const
          const unknownBefore: boolean[] = []
          const unknownAfter: boolean[] = []
          const controlBefore: boolean[] = []
          const controlAfter: boolean[] = []
          const targetBefore: boolean[] = []
          const targetAfter: boolean[] = []
          for (const rowIndex of rows) {
            const move = `\x1b[${rowIndex};1H`
            const base = await phase(
              `row-${rowIndex}-baseline`,
              osc("133;C") + `terminfo-row-${rowIndex}-${nonce}\r\n` + osc("133;D;0") + move,
            )
            const unk = await phase(`row-${rowIndex}-unknown`, move + osc("133;Z"))
            const ctrlA = await phase(`row-${rowIndex}-control-a`, move + osc("133;A"))
            const reset = await phase(
              `row-${rowIndex}-reset`,
              osc("133;C") + `terminfo-reset-${rowIndex}-${nonce}\r\n` + osc("133;D;0") + move,
            )
            if (reset.prompt !== false) {
              return {
                status: "unavailable",
                reason: `Kitty prompt reader failed to clear at_prompt before OSC 133;P on row ${rowIndex}`,
                detail,
              }
            }
            const afterP = await phase(`row-${rowIndex}-target-p`, move + osc("133;P"))
            unknownBefore.push(base.prompt)
            unknownAfter.push(unk.prompt)
            controlBefore.push(base.prompt)
            controlAfter.push(ctrlA.prompt)
            targetBefore.push(reset.prompt)
            targetAfter.push(afterP.prompt)
          }
          const sawP = targetAfter.every((value) => value)
          const missedP = targetAfter.every((value) => !value)
          return {
            status: "measured",
            reader: "state",
            runId: input.runId,
            unknown: {
              before: JSON.stringify(unknownBefore),
              after: JSON.stringify(unknownAfter),
            },
            handled: {
              before: JSON.stringify(controlBefore),
              after: JSON.stringify(controlAfter),
              expected: JSON.stringify([true, true]),
            },
            target: {
              before: JSON.stringify(targetBefore),
              after: JSON.stringify(targetAfter),
              expected: JSON.stringify([true, true]),
            },
            note: missedP
              ? "Kitty prompt reader saw OSC 133;A at two rows while OSC 133;P and made-up OSC 133;Z left at_prompt false at both rows (kitty/screen.c:3911-3944 has arms for A, C and D only)."
              : sawP
                ? "Kitty prompt reader saw OSC 133;P set at_prompt true at two rows while made-up OSC 133;Z left it false."
                : "Kitty prompt reader saw mixed OSC 133;P results across the two rows.",
            detail,
          }
        }
        const initial = await phase(
          "baseline",
          osc("133;C") +
            `terminfo-baseline-${nonce}\r\n` +
            osc("133;D;0") +
            (input.featureId === "extensions.osc133-c" ? osc("133;A") : ""),
        )
        const initialOutput = output()
        const unknown = await phase("unknown", osc("133;Z"))
        const unknownOutput = output()
        const handled = await phase("handled", "", `terminfo-control-${nonce}`)
        let before: string
        let after: string
        let expected: string
        if (input.featureId === "extensions.osc133-a") {
          before = String(handled.prompt)
          after = String((await phase("target", osc("133;A"))).prompt)
          expected = "true"
        } else if (input.featureId === "extensions.osc133-c") {
          before = output()
          await phase("target", osc("133;C") + commandOutput + "\r\n" + osc("133;D;0"))
          after = output()
          expected = commandOutput
        } else if (input.featureId === "extensions.osc133-d") {
          before = String(handled.exit)
          after = String((await phase("target", osc("133;C") + commandOutput + "\r\n" + osc("133;D;17"))).exit)
          expected = "17"
        } else {
          before = JSON.stringify([initial.prompt, initial.prompt, initial.exit, output()])
          const prompt = await phase("prompt", osc("133;A"))
          const running = await phase("output", osc("133;C") + commandOutput + "\r\n")
          const ended = await phase("end", osc("133;D;17"))
          after = JSON.stringify([prompt.prompt, running.prompt, ended.exit, output()])
          expected = JSON.stringify([true, false, 17, commandOutput])
        }
        return {
          status: "measured",
          reader: "state",
          runId: input.runId,
          unknown: {
            before: JSON.stringify([initial.prompt, initial.exit, initialOutput]),
            after: JSON.stringify([unknown.prompt, unknown.exit, unknownOutput]),
          },
          handled: { before: unknown.title, after: handled.title, expected: `terminfo-control-${nonce}` },
          target: { before, after, expected },
          detail,
        }
      } finally {
        await phase(
          "restored",
          osc("133;C") + osc(`133;D;${original.exit}`) + (original.prompt ? osc("133;A") : "") + "\x1b[2J\x1b[3J\x1b[H",
          original.title,
        )
      }
    }
    const namespace = input.featureId.includes("633") ? "633" : "133"
    const letter = input.featureId.slice(-1).toUpperCase()
    if (row.reader === "report") {
      const controls = row.reportControls
      const unhandled = unhandledOscLog[subject.id]
      if (subject.id === "wezterm") {
        const before = readFileSync(join(dirname(capture), "owner-executable.sha256"), "utf8")
        const expected = `${input.executable.sha256}  ${input.executable.path}\n`
        if (before !== expected) throw new Error("App report owner differs from its prelaunch executable digest")
        const config = readFileSync(join(dirname(capture), "target-config.txt"), "utf8")
        if (!config.includes("--config log_unknown_escape_sequences=true ")) {
          throw new Error("App report has no recorded unknown-escape logging launch argument")
        }
      }
      let title: (() => string) | undefined
      let original: string | undefined
      if (!controls) {
        const windows = run(["xdotool", "search", "--onlyvisible", "--pid", String(appPid)])
          .trim()
          .split(/\s+/)
        const window = windows[0]
        if (windows.length !== 1 || !window || !/^\d+$/.test(window)) {
          throw new Error(`App semantic reader has no unique owned ${subject.id} window`)
        }
        title = () => run(["xdotool", "getwindowname", window]).trimEnd()
        original = title()
        if (/[\x00-\x1f\x7f]/.test(original)) throw new Error("App semantic reader cannot restore owned title")
      }
      const log = openAppCommandLog(capture)
      let phase = 0
      const handledBody = controls?.handled.body ?? `2;Q-${nonce}`
      const readPhase = async (name: string, feed: string, targetBody = row.command?.body) => {
        const offset = log.mark()
        const sentinel = controls?.sentinel.body ?? `7655;${nonce}-${phase++}`
        input.write(feed + osc(sentinel))
        const completionLine =
          controls?.sentinel.line ?? unhandled?.line(sentinel) ?? `Unknown OSC escape code: ${sentinel}`
        const completion = `${completionLine}\n`
        const reading = await log.read(offset, `app-semantic-${nonce}-${name}.log`, (text) => {
          const end = text.indexOf(completion)
          return end < 0 ? undefined : end + completion.length
        })
        if (!reading.complete) {
          detail.phases.push({ name, incomplete: reading.text, path: reading.path, offset })
          throw new Error(`App semantic reader did not observe ${name} OSC ${sentinel} completion`)
        }
        detail.phases.push({
          name,
          offset,
          endOffset: reading.endOffset,
          feed,
          sentinel,
          path: reading.path,
          appended: reading.text,
        })
        return reading.text
          .split("\n")
          .filter((value) =>
            unhandled
              ? value.includes(unhandled.start) && !value.endsWith(completionLine)
              : controls
                ? value.includes("resetting dynamic color ") && !value.endsWith(controls.sentinel.line)
                : value.includes("[PARSE ERROR]") && !value.endsWith(`Unknown OSC escape code: ${sentinel}`),
          )
          .map((value) => {
            if (unhandled) {
              const report = value.slice(value.indexOf(unhandled.start))
              if (report === unhandled.line(handledBody)) throw new Error("App handled OSC 2 reported a refusal")
              if (row.command && targetBody !== undefined && report === unhandled.line(targetBody))
                return row.command.code
              if (report === unhandled.line(`7654;${nonce}`)) return "7654"
              throw new Error(`Unrecognized App command-report format: ${value}`)
            }
            if (controls && value.endsWith(controls.handled.line)) {
              throw new Error(`App handled OSC ${controls.handled.code} reported a refusal`)
            }
            const code = controls
              ? value.endsWith(controls.targetLine)
                ? row.command?.code
                : undefined
              : /\[PARSE ERROR\] (?:Unknown OSC escape code: |Ignoring OSC )(\d+)(?:[;, ]|$)/.exec(value)?.[1]
            if (!code) throw new Error(`Unrecognized App command-report format: ${value}`)
            return code
          })
      }
      try {
        const unknown = controls ? [] : await readPhase("unknown", osc(`7654;${nonce}`))
        const handled = await readPhase("handled", osc(handledBody))
        if (controls && handled.length) throw new Error(`App handled OSC ${controls.handled.code} reported a refusal`)
        if (title) await until(title, (value) => value === `Q-${nonce}`, "handled title")
        const contextStart = row.command?.code === "3008"
        const body = row.command
          ? contextStart
            ? `\x1b]${row.command.body}\x1b\\`
            : osc(row.command.body)
          : input.featureId === "extensions.osc-633-vscode"
            ? osc("633;A") + osc("633;C") + osc("633;D;17")
            : osc(
                `633;${letter}${letter === "D" ? ";17" : letter === "E" ? ";echo terminfo" : letter === "P" ? ";Cwd=/terminfo-target" : ""}`,
              )
        const target = await (async () => {
          try {
            return await readPhase("target", body)
          } finally {
            if (contextStart) {
              await readPhase("cleanup", `\x1b]3008;end=${OSC3008_CONTEXT_ID}\x1b\\`, `3008;end=${OSC3008_CONTEXT_ID}`)
            }
          }
        })()
        return {
          status: "measured",
          reader: "report",
          runId: input.runId,
          unknown: {
            code: controls ? controls.sentinel.code : "7654",
            reports: controls ? [controls.sentinel.code] : unknown,
          },
          handled: { applied: true, reports: handled },
          target: { code: row.command?.code ?? "633", reports: target },
          detail,
        }
      } finally {
        if (original !== undefined) input.write(osc(`2;${original}`))
        if (unhandled && title && original !== undefined) {
          await until(title, (value) => value === original, "restored title")
        }
      }
    }
    if (row.reader === "osc8" && ((tmux && pane) || subject.id === "wezterm" || subject.id === "kitty")) {
      const command = tmux
      const targetPane = pane
      const readRows = (escapes: boolean) => {
        if (subject.id === "kitty") {
          // A 0.51.1 text export: the end mark comes back as ST and the id unchanged, and the lines carry no CR, so the
          // only thing to take away is the SGR colour reset at the start of every line — after that both expected
          // strings match as the declaration has them.
          const { remote } = kittyRemote("Kitty OSC 8")
          return remote("get-text", "--extent", "screen", ...(escapes ? ["--ansi"] : [])).replace(/\x1b\[[0-9;]*m/g, "")
        }
        if (command && targetPane) {
          return command("capture-pane", "-p", ...(escapes ? ["-e"] : []), "-t", targetPane)
        }
        const read = readWindowsWezTermRows({
          executable: join(dirname(input.executable.path), "wezterm"),
          pane: env.WEZTERM_PANE,
          socket: env.WEZTERM_UNIX_SOCKET,
          rows: 3,
          startLine: 0,
          escapes,
        })
        if (read.status === "refused") throw new Error(read.reason)
        detail.phases.push({ wezterm: JSON.parse(read.receipt) })
        return weztermHyperlinkText(read.rows)
      }
      return await readOsc8(readRows)
    }
    if (!tmux || !pane) throw new Error("App state reader has no bound tmux command")
    const command = tmux
    const targetPane = pane
    const format = () => {
      const fields = command("display-message", "-p", "-t", targetPane, "#{pane_command_status}\t#{pane_path}")
        .replace(/\n$/, "")
        .split("\t")
      const [status, cwd] = fields
      if (fields.length !== 2 || status === undefined || cwd === undefined) {
        throw new Error(`tmux state field count: expected 2, received ${fields.length}`)
      }
      return [status, cwd] as const
    }
    let serial = 0
    const sample = async (number: number, feed: string) => {
      const marker = `Q-${nonce}-${serial++}`
      input.write(`\x1b[${number};1H${feed}${marker}`)
      await until(
        () => command("capture-pane", "-p", "-t", targetPane),
        (value) => value.split("\n")[number - 1]?.includes(marker) === true,
        "tmux marker",
      )
      const grid = command("capture-pane", "-p", "-R", "-t", targetPane)
      const line = grid.split("\n").find((value) => new RegExp(`^\\s*L \\d+ \\(${number - 1}\\) flags=`).test(value))
      if (!line || !/flags=[A-Z_|,]+\[[0-9a-f]+\]/.test(line)) {
        throw new Error(`Unreadable tmux diagnostic row${number}`)
      }
      const data = /osc133=(\d+),(\d+),(\d+),(\d+),(\d+)/.exec(line)
      const [status, cwd] = format()
      const flags = ["START_PROMPT", "START_COMMAND", "START_OUTPUT", "END_OUTPUT"].filter((flag) =>
        line.includes(flag),
      )
      if (flags.length && !data) throw new Error("tmux semantic flags have no diagnostic fields")
      const value =
        flags
          .map((flag) => {
            const indices: Record<string, number> = {
              START_PROMPT: 1,
              START_COMMAND: 2,
              START_OUTPUT: 3,
              END_OUTPUT: 4,
            }
            const index = indices[flag]
            if (index === undefined || !data || data[index] === undefined || data[5] === undefined) {
              throw new Error(`tmux diagnostic lacks ${flag} fields`)
            }
            return `${flag}@${data[index]}${flag === "END_OUTPUT" ? `:${data[5]};status=${status}` : ""}`
          })
          .join("|") || "NONE"
      const reading = { value, status, cwd }
      detail.phases.push({ number, feed, marker, line, grid, reading })
      return reading
    }
    input.write("\x1b[2J\x1b[3J\x1b[H")
    const initial = await sample(1, "")
    if (row.reader === "cwd") {
      if (/[\x00-\x1f\x7f]/.test(initial.cwd)) throw new Error("tmux pane_path cannot be restored")
      if (!initial.cwd) {
        detail.phases.push({ note: "tmux's pane_path cannot tell an unset path from an empty one" })
      }
      return await readCwdPhases(initial, sample, async () => {
        input.write(osc(`7;${initial.cwd}`))
        await until(
          () => format()[1],
          (value) => value === initial.cwd,
          "tmux pane_path restoration",
        )
      })
    }
    const unknown = await sample(1, osc("133;Z"))
    const unknownReading = { before: JSON.stringify(initial), after: JSON.stringify(unknown) }
    if (row.reader === "cycle") {
      const beforeCycle = async (start: number) => [
        (await sample(start, "")).value,
        (await sample(start + 1, "")).value,
        (await sample(start + 2, "")).value,
      ]
      const cycle = async (ns: string, start: number, status: number) => [
        (await sample(start, osc(`${ns};A`))).value,
        (await sample(start + 1, osc(`${ns};C`))).value,
        (await sample(start + 2, osc(`${ns};D;${status}`))).value,
      ]
      const handledBefore = await beforeCycle(2)
      const handled = await cycle("133", 2, 0)
      const targetBefore = await beforeCycle(5)
      const target = await cycle(namespace, 5, 17)
      return {
        status: "measured",
        reader: "state",
        runId: input.runId,
        unknown: unknownReading,
        handled: {
          before: JSON.stringify(handledBefore),
          after: JSON.stringify(handled),
          expected: JSON.stringify(["START_PROMPT@0", "START_OUTPUT@0", "END_OUTPUT@0:0;status=0"]),
        },
        target: {
          before: JSON.stringify(targetBefore),
          after: JSON.stringify(target),
          expected: JSON.stringify(["START_PROMPT@0", "START_OUTPUT@0", "END_OUTPUT@0:17;status=17"]),
        },
        detail,
      }
    }
    const flag = { A: "START_PROMPT", B: "START_COMMAND", C: "START_OUTPUT", D: "END_OUTPUT", P: "START_PROMPT" }[
      letter
    ]
    if (!flag) throw new Error(`No tmux semantic fixture for ${input.featureId}`)
    const handledLetter = namespace === "133" && letter !== "D" ? (letter === "A" ? "C" : "A") : letter
    const handledFlag = {
      A: "START_PROMPT",
      B: "START_COMMAND",
      C: "START_OUTPUT",
      D: "END_OUTPUT",
      P: "START_PROMPT",
    }[handledLetter]
    if (!handledFlag) throw new Error(`No tmux semantic control for ${handledLetter}`)
    const handledBefore = await sample(2, "")
    const handled = await sample(2, osc(`133;${handledLetter}${handledLetter === "D" ? ";0" : ""}`))
    const targetBefore = await sample(3, "")
    const target = await sample(3, osc(`${namespace};${letter}${letter === "D" ? ";17" : ""}`))
    return {
      status: "measured",
      reader: "state",
      runId: input.runId,
      unknown: unknownReading,
      handled: {
        before: handledBefore.value,
        after: handled.value,
        expected: `${handledFlag}@0${handledLetter === "D" ? ":0;status=0" : ""}`,
      },
      target: {
        before: targetBefore.value,
        after: target.value,
        expected: `${flag}@0${letter === "D" ? ":17;status=17" : ""}`,
      },
      detail,
    }
  } catch (error) {
    return {
      status: "invalid",
      reason: `App semantic read failed: ${error instanceof Error ? error.message : String(error)}`,
      detail,
    }
  }
}
