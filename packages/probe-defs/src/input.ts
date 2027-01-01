import { sourceNow } from "./source-clock.ts"
import type {
  DecidedOn,
  LibProbeSource,
  LibKeyEvent,
  LibMouseEvent,
  MeasuredProbeCallbackResult,
  ProbeDefinition,
  ProbeCallbackResult,
  TermProbeSource,
} from "./types.ts"
import {
  HEADLESS_OBSERVABLE_REVIEW,
  activeScreenRow,
  auditedAdapterSources,
  auditedKittyIdentity,
  headlessDecrpmArm,
  declaredUntestableResult,
  decrpmResult,
  noEffectRoute,
  queryDecrpm,
  notTestedResult,
  osInputReviewResult,
  NO_SAME_PATH_CONTROL,
  probe,
  reportsDecidedOutcome,
  replyFailure,
  methodUnavailable,
  validSize,
  withUnhandledModeReport,
  NO_INPUT_ROUTE,
  libraryModeAnswer,
  parserStateResult,
  restoreRefused,
} from "./helpers.ts"
import { DECIDED_ON } from "./deciding-calls.ts"
import { hasAuditedOscInterfaceAbsence, unhandledOscReportResult } from "./extensions.ts"
import {
  beginCaptureLifecycle,
  captureRegionGeometry,
  collectorRegionRead,
  queryPixelGeometry,
  type PixelGeometry,
} from "./region-readback.ts"
import { graphemeModeQualifier } from "./grapheme-mode-qualifier.ts"
import {
  MUX_ALT_SCROLL_ROW,
  MUX_COLOR_STACK_ROWS,
  MUX_FOCUS_ROW,
  waitingForOuterLog,
  writeMuxOuterControls,
  writeMuxOuterRow,
} from "./mux-outer-rows.ts"

const inputDefinitions: ProbeDefinition[] = [
  {
    ...probe("input.modify-other-keys", (ctx) => modifyOtherKeysLib(ctx, 2), modifyOtherKeys2, "input_bytes"),
    libAssertionType: "input_bytes",
  },

  csiUProbe(),

  {
    ...probe("input.pixel-mouse", (ctx) => mouseEncodingLib(ctx, "pixel"), pixelMouse, "input_bytes"),
    termNeedsGeometry: true,
  },
  probe("input.urxvt-mouse", (ctx) => mouseEncodingLib(ctx, "urxvt"), urxvtMouse, "input_bytes"),
  probe("input.x10-mouse", (ctx) => mouseEncodingLib(ctx, "x10"), x10Mouse, "input_bytes"),

  {
    ...probe("input.modify-other-keys-3", (ctx) => modifyOtherKeysLib(ctx, 3), modifyOtherKeys3, "input_bytes"),
    libAssertionType: "input_bytes",
  },

  probe("input.button-event-mouse", (ctx) => mouseEncodingLib(ctx, "button"), buttonEventMouse, "input_bytes"),

  {
    ...probe(
      "input.xtest-key",
      (ctx) => {
        const declared = NO_LIBRARY_KEY_ENCODER[ctx.backendName]
        if (declared) return declaredUntestableResult(`OS-level XTEST key injection: ${declared}`, { input: false })
        if (ctx.encodeKey) return xtestKeyLib(ctx.encodeKey)
        return headlessXtestReview("key injection", true)
      },
      xtestKey,
      "input_bytes",
    ),
    libAssertionType: "input_bytes",
  },
  probe("input.xtest-click", (ctx) => mouseEncodingLib(ctx, "click"), xtestClick, "input_bytes"),
  probe("input.xtest-wheel", (ctx) => mouseEncodingLib(ctx, "wheel"), xtestWheel, "input_bytes"),
  {
    ...probe("input.kitty-click-events", kittyClickEventsLib, kittyClickEvents, "input_bytes"),
    libAssertionType: "input_bytes",
  },
]

export const inputProbes: ProbeDefinition[] = inputDefinitions.map(withUnhandledModeReport)

const MOUSE_SET = "\x1b[?1000h\x1b[?1006h"
const MOUSE_RESET = "\x1b[?1000l\x1b[?1006l"
const PLAIN_A = /^a/
// input.xtest-key injects ctrl+e, which is neither tmux's nor Screen's prefix (#32569, @cto b9dd747c): ctrl+a is
// Screen's command key, so Screen consumed it. The modifyOtherKeys controls below still read ctrl+a.
const MODIFIED_KEY = /\x05|\x1b\[(?:27;\d+;\d+~|\d+;\d+u)/
const CTRL_E_ENCODING = /^(?:\x05|\x1b\[(?:27;5;101~|101;5u))$/
const CTRL_A_ENCODING = /^(?:\x01|\x1b\[(?:27;5;97~|97;5u))$/
const SGR_MOUSE = /\x1b\[<\d+;\d+;\d+[Mm]/
const MODIFY_OTHER_KEYS_2 = "\x1b[>4;2m"
const MODIFY_OTHER_KEYS_3 = "\x1b[>4;3m"
const MODIFY_OTHER_KEYS_RESET = "\x1b[>4;0m"
/** xterm's own commands for CSI u (#45888): XTFMTKEYS formatOtherKeys 1 beside modifyOtherKeys 2. */
const FORMAT_OTHER_KEYS_1 = "\x1b[>4;1f"
const FORMAT_OTHER_KEYS_RESET = "\x1b[>4;0f"
const MODIFY_OTHER_KEYS_REPORT = /\t|\x1b\[(?:27;\d+;\d+~|\d+;\d+u)/
const MODIFY_OTHER_KEYS_3_REPORT = /\x1b\[(?:27;\d+;\d+~|\d+;\d+u)|i/
const MODIFY_OTHER_KEYS_2_ENCODING = /^\x1b\[(?:27;5;105~|105;5u)$/
const MODIFY_OTHER_KEYS_3_ENCODING = /^\x1b\[(?:27;1;105~|105;1u)$/
const DECKPAM = "\x1b="
const DECKPNM = "\x1b>"
// KP_Add has no NumLock level (#32582): SS3 k under DECKPAM, + under DECKPNM. SS3 may be mixed with other replies;
// only a standalone + is the numeric keypad's answer.
// SS3 k is xterm's code for the keypad's plus. A VT100 keypad has a comma there, SS3 l, and Terminal.app sends that.
const KEYPAD_ADD_REPORT = /\x1bO[kl]|^\+$/
const KEYPAD_ADD_APPLICATION = "\x1bOk"
const KEYPAD_ADD_CHANGED = /^\x1bO[kl]$/
const KEYPAD_ADD_NUMERIC = "+"
const KEYPAD_NUMLOCK_SET = "\x1b[?1035h"
const KEYPAD_NUMLOCK_RESET = "\x1b[?1035l"
const PIXEL_MOUSE_SET = "\x1b[?1016h"
const PIXEL_MOUSE_RESET = "\x1b[?1016l"
const URXVT_MOUSE_RESET = "\x1b[?1015l"
/** SGR off before 1015 on: a terminal that prefers 1006 would answer this click as SGR (#45557). */
export const URXVT_CLICK_SETUP = "\x1b[?1006l\x1b[?1015h"
/** A terminal that ignores 1015 answers in X10 form, now that 1006 is off. */
const URXVT_X10_OR_SGR_MOUSE = /\x1b\[(?:<\d+;\d+;\d+[Mm]|\d+;\d+;\d+M|M[\s\S]{3})/
const URXVT_MOUSE = /^\x1b\[(\d+);\d+;\d+M/
const X10_MOUSE_SET = "\x1b[?9h"
const X10_MOUSE_RESET = "\x1b[?9l"
const X10_OR_SGR_MOUSE = /\x1b\[(?:<\d+;\d+;\d+[Mm]|M[\s\S]{3})/
const X10_MOUSE = /^\x1b\[M[\s\S]{3}/
// #44175 row 4: a click read that can end in "no" closes on a key pressed after the click, never on a quiet second.
// The X10 form carries three free bytes, so only whole reports may stand before the key.
const CLICK_THEN_KEY = new RegExp(`^(?:${X10_OR_SGR_MOUSE.source})*a$`)
// A click inside a prompt may also arrive as cursor keys, which are no mouse reports and hold no "a".
const ANYTHING_THEN_KEY = /^[\s\S]*a$/
const KEY_AFTER_CLICK_MISSING =
  "The key pressed after the click did not arrive, so nothing shows whether the click was reported"
const BUTTON_EVENT_MOUSE_SET = "\x1b[?1002h"
const BUTTON_EVENT_MOUSE_RESET = "\x1b[?1002l"
const ALT_SCREEN_SET = "\x1b[?1049h"
const ALT_SCREEN_RESET = "\x1b[?1049l"
const ALT_SCROLL_SET = "\x1b[?1007h"
const ALT_SCROLL_RESET = "\x1b[?1007l"
const ALT_SCROLL_OR_SGR = /\x1b(?:\[(?:<\d+;\d+;\d+[Mm]|[AB])|O[AB])/
const KITTY_CLICK_START = "\x1b]133;A;click_events=1\x07"
const KITTY_CLICK_END = "\x1b]133;B\x07"
// Kitty holds a single click until its click interval has passed and sends no single click at all when a
// second lands inside it (0.49.2 mouse.c: dispatch_possible_click -> timer -> send_pending_click_to_window),
// so a prompt click is given this much quiet on both sides and the read's own second is counted from the key
// that ends it (#44175).
const KITTY_CLICK_INTERVAL_MS = 1000
// The Mac key route sleeps 0.3 s after every key and proves the window before each one, so a read that covers two
// keys cannot fit in one key's second: it timed out on GitHub's Macs in every arm (#44175, @cpo/term 2026-12-24).
// Each extra key gets its own room. A read still ends at the last key, so a terminal that answers at once pays nothing.
const KEY_READ_MS = 1000
const EXTRA_KEY_READ_MS = 1500
export const keysReadMs = (keys: number): number => KEY_READ_MS + Math.max(0, keys - 1) * EXTRA_KEY_READ_MS
const SGR_MOUSE_PRESS = /\x1b\[<\d+;\d+;\d+M/
// A drag opens with its press under 1000 as under 1002, so button-event tracking reads past it (#32582): a motion report
// (SGR Pb with bit 32 set, every such Pb in 0-255) or a release (final m), whichever comes first.
const SGR_MOTION_OR_RELEASE =
  /\x1b\[<(?:(?:3[2-9]|[45]\d|6[0-3]|9[6-9]|1[01]\d|12[0-7]|1[6-8]\d|19[01]|22[4-9]|2[34]\d|25[0-5]);\d+;\d+M|\d+;\d+;\d+m)/
const SGR_MOUSE_RELEASE = /\x1b\[<\d+;\d+;\d+m/

function xtestCoverage(kind?: string, mechanism = "XTEST"): ProbeCallbackResult {
  // No installed route is the named PROBE TODO (NO_INPUT_ROUTE), never a declared Untestable.
  if (!kind) return notTestedResult(NO_INPUT_ROUTE, { input: false }, "no-owned-input-route")
  return notTestedResult(`OS-level ${mechanism} ${kind}`, { input: false })
}

/**
 * Modes a terminal calls "always off" and keeps off in its own source. The answer alone is no proof: iTerm2 3.7.10 gives
 * it for pixel mouse mode, which it can do (VT100Terminal.m switches it under `case 1016`, answers under `case 10016`).
 * iTerm2: VT100Terminal.m 3.7.10, case 9 does nothing. xterm.js 6.0.0 InputHandler.ts: 1005 and 1015, removed in #2507.
 */
const OFF_IN_SOURCE: Readonly<Record<string, readonly number[]>> = {
  iterm2: [9],
  "com.microsoft.VSCode": [1005, 1015],
  cursor: [1005, 1015],
}

/**
 * #39371: a skipped-probe DEC mode queries DECRPM before falling back to a missing-route TODO.
 * Recognition (Ps 1/2/3) grades a recognized PROBE TODO (RECOGNIZED_NOT_TESTED_PREFIX, #44175);
 * Ps 4 grades Unsupported only where OFF_IN_SOURCE has it (#45888, @cto b265a4eb);
 * Ps 0 or no reply keeps the named missing-route PROBE TODO (@cto 1870a1b3).
 */
async function skippedDecModeFallback(
  ctx: TermProbeSource,
  modeNum: number,
  missingEffect: string,
  options: { xtestKind?: string } = {},
): Promise<ProbeCallbackResult> {
  const decrpm = await queryDecrpm(ctx, modeNum)
  if (decrpm === 4 && OFF_IN_SOURCE[ctx.backendName ?? ""]?.includes(modeNum)) return decrpmResult(decrpm, modeNum)
  if (decrpm) return noEffectRoute(decrpm, modeNum, missingEffect)
  return xtestCoverage(options.xtestKind, inputMechanism(ctx))
}

/** The run's own input mechanism: the installed adapter's label, else the platform's route (#31741). */
export function inputMechanism(ctx: TermProbeSource): string {
  return ctx.input?.mechanism ?? ctx.inputMechanism ?? "XTEST"
}

/**
 * Declared Untestable (operator Nov 4 16:55): these libraries export no public key-event encoder, so a key event has
 * no library interface to reach. Each reason names the checked public surface (@dev/7 export audit, CTO 47010d76).
 * Backend/criterion entries declare a missing public parsed-state route or requested-level selector only for that
 * MOK criterion. Their public encoder still exists; XTEST's backend-only lookup does not select these entries.
 */
const NO_LIBRARY_KEY_ENCODER: Readonly<Record<string, string>> = {
  vt100:
    "vt100.js exports createVt100Screen and its Screen byte parser and state readers, and no key-event-to-byte encoder",
  vt220:
    "vt220.js exports createVt220Screen and its Screen byte parser and state readers, and no key-event-to-byte encoder",
  vterm:
    "vterm.js exports createVtermScreen and its Screen byte parser and state readers, and no key-event-to-byte encoder",
  xterm: "@xterm/headless exports Terminal, whose input() takes already encoded bytes, and no public key-event encoder",
  alacritty:
    "alacritty_terminal exposes terminal state and byte-oriented PTY notification, and no public key-event encoder",
  "vt100-rust":
    "The vt100 crate exposes Parser and Screen state and mode serialization, and no public key-event encoder",
  "ghostty/input.modify-other-keys":
    "ghostty-web's public KeyEncoder exposes a modifyOtherKeys state-2 option but no public route from GhosttyTerminal's parsed modifyOtherKeys state to that option",
  "ghostty/input.modify-other-keys-3":
    "ghostty-web's public KeyEncoder exposes only a state-2 option, with no modifyOtherKeys level-3 selector",
  "ghostty-native/input.modify-other-keys-3":
    "Ghostty's public input.KeyEncodeOptions carries only modify_other_keys_state_2: bool, and fromTerminal copies it from the terminal's flags. No public field or route selects modifyOtherKeys level 3",
  "kitty/input.modify-other-keys":
    "Kitty's public kitty.fast_data_types Screen exposes cursor_key_mode and current_key_encoding_flags(); encode_key_for_tty has no modifyOtherKeys state or level selector",
  "kitty/input.modify-other-keys-3":
    "Kitty's public kitty.fast_data_types Screen exposes cursor_key_mode and current_key_encoding_flags(); encode_key_for_tty has no modifyOtherKeys state or level selector",
}

/** The headless arm of an XTEST criterion: the same coverage, with the required review selected. */
function headlessXtestReview(kind: string, byDesign = false): ProbeCallbackResult {
  return osInputReviewResult(
    `OS-level XTEST ${kind}`,
    { input: false },
    byDesign
      ? "Lib arm: the engine consumes bytes and has no input surface; host input encoding is measured in the terminal arm."
      : undefined,
  )
}

/** Checked library-interface absences, not protocol support claims (#32309, CTO47010d76). */
function modifyOtherKeysLib(ctx: LibProbeSource, level: 2 | 3): ProbeCallbackResult {
  const featureId = level === 2 ? "input.modify-other-keys" : "input.modify-other-keys-3"
  const reason = NO_LIBRARY_KEY_ENCODER[`${ctx.backendName}/${featureId}`] ?? NO_LIBRARY_KEY_ENCODER[ctx.backendName]
  if (reason) {
    return declaredUntestableResult(reason, { keyEncoder: ctx.encodeKey !== undefined, requestedLevel: level })
  }
  const encode = ctx.encodeKey
  if (!encode) {
    return notTestedResult("Native key-encoding route is not qualified for this library", { keyEncoder: false })
  }
  const events = {
    a: { key: "a" },
    ctrlA: { key: "a", ctrl: true },
    ctrlI: { key: "i", ctrl: true },
    i: { key: "i" },
    arrow: { key: "ArrowUp" },
  } satisfies Record<string, LibKeyEvent>
  const sampleKey = (event: LibKeyEvent) => {
    const bytes = Array.from(encode.call(ctx, event))
    return { event, bytes, text: String.fromCharCode(...bytes) }
  }
  const sample = () => ({
    a: sampleKey(events.a),
    ctrlA: sampleKey(events.ctrlA),
    ctrlI: sampleKey(events.ctrlI),
    i: sampleKey(events.i),
    arrow: sampleKey(events.arrow),
  })
  const cursorControl = () => {
    let on: ReturnType<typeof sampleKey>
    try {
      ctx.feed("\x1b[?1h")
      on = sampleKey(events.arrow)
    } finally {
      ctx.feed("\x1b[?1l")
    }
    return { on, off: sampleKey(events.arrow) }
  }
  let cursorBefore: ReturnType<typeof cursorControl>
  let off: ReturnType<typeof sample>, on: ReturnType<typeof sample>
  try {
    cursorBefore = cursorControl()
    ctx.feed(MODIFY_OTHER_KEYS_RESET)
    off = sample()
    ctx.feed(level === 2 ? MODIFY_OTHER_KEYS_2 : MODIFY_OTHER_KEYS_3)
    on = sample()
  } finally {
    ctx.feed(MODIFY_OTHER_KEYS_RESET)
  }
  const reset = sample()
  let cursorAfter: ReturnType<typeof cursorControl>
  try {
    cursorAfter = cursorControl()
  } finally {
    ctx.feed(MODIFY_OTHER_KEYS_RESET)
  }
  const recovery = ctx.feedCapture("\x1b[6n")
  const observed = { level, off, on, reset, recovery, cursorModeControl: { before: cursorBefore, after: cursorAfter } }
  const controls = (phase: ReturnType<typeof sample>) =>
    phase.a.text === "a" && CTRL_A_ENCODING.test(phase.ctrlA.text) && /^(?:\x1b\[A|\x1bOA)$/.test(phase.arrow.text)
  if (![off, on, reset].every(controls)) return notTestedResult("Native key delivery control failed", observed)
  const logical = (text: string) => {
    const tilde = text.match(/^\x1b\[27;(\d+);(\d+)~$/)
    if (tilde) return `${Number(tilde[2])}:${Number(tilde[1])}`
    const u = text.match(/^\x1b\[(\d+);(\d+)u$/)
    return u ? `${Number(u[1])}:${Number(u[2])}` : text
  }
  const target = level === 2 ? "ctrlI" : "i"
  const before = logical(off[target].text),
    active = logical(on[target].text),
    after = logical(reset[target].text)
  const discriminator =
    (off[target].text !== on[target].text && off[target].text === reset[target].text) ||
    (["ctrlA", "ctrlI", "i"] as const).some(
      (name) =>
        logical(off[name].text) !== logical(on[name].text) && logical(off[name].text) === logical(reset[name].text),
    )
  if (!discriminator) {
    const cursorPasses = (control: ReturnType<typeof cursorControl>) =>
      control.on.text === "\x1bOA" && control.off.text === "\x1b[A"
    if (!cursorPasses(cursorBefore) || !cursorPasses(cursorAfter)) {
      return notTestedResult(
        `Native cursor-mode control failed ${!cursorPasses(cursorBefore) ? "before MOK" : "after reset"}`,
        observed,
      )
    }
    if (!/^\x1b\[\d+;\d+R$/.test(recovery)) {
      return notTestedResult("Native DSR recovery control failed after MOK reset", observed)
    }
    // xterm ctlseqs: level 2 encodes keys "including the exceptions listed" (Control-letter).
    // https://invisible-island.net/xterm/ctlseqs/ctlseqs.html (modifyOtherKeys)
    // Level 3: content/features.json input.modify-other-keys-3 cites the same source
    // and requires an encoded unmodified i (codepoint 105, modifier 1).
    const absenceKey =
      level === 2
        ? logical(off.ctrlA.text) !== "97:5"
          ? "ctrlA"
          : logical(off.ctrlI.text) !== "105:5"
            ? "ctrlI"
            : undefined
        : logical(off.i.text) !== "105:1"
          ? "i"
          : undefined
    const unchanged = (["a", "ctrlA", "ctrlI", "i", "arrow"] as const).every(
      (name) => off[name].text === on[name].text && off[name].text === reset[name].text,
    )
    if (absenceKey && unchanged) {
      const bytes = JSON.stringify(off[absenceKey].bytes)
      return unsupportedInteraction(
        `modify-other-keys-${level}:native`,
        `Native modifyOtherKeys ${level}: ${absenceKey} remains ${bytes} off/on/reset despite passing cursor-mode controls and DSR recovery`,
        { ...observed, absenceKey },
      )
    }
  }
  if (!on[target].bytes.length || !discriminator || before !== after) {
    const reason = !on[target].bytes.length
      ? "Open: with modify-other-keys on (the setting that makes keys like Ctrl+Enter send their own codes), the test key sent no bytes, so there is nothing to compare with the setting off."
      : !discriminator
        ? "Open: our test has no key that sends different codes with modify-other-keys (the setting that makes keys like Ctrl+Enter send their own codes) on and off, so it cannot tell a reset from no change."
        : "Open: after resetting modify-other-keys, the target key bytes differed from those with the mode off."
    return notTestedResult(reason, observed)
  }
  const expected = `Native modifyOtherKeys ${level} codepoint 105 modifier ${level === 2 ? 5 : 1} after same-path controls`
  const result =
    active === `105:${level === 2 ? 5 : 1}`
      ? interactionResult(`modify-other-keys-${level}:native`, expected, observed)
      : unsupportedInteraction(`modify-other-keys-${level}:native`, expected, observed)
  return {
    ...result,
    observation: {
      ...result.observation,
      ...(level === 2 && off.ctrlA.text === on.ctrlA.text && off.ctrlA.text === reset.ctrlA.text
        ? { note: `Ctrl+a stays ${JSON.stringify(off.ctrlA.bytes)} off/on/reset; xterm's level 2 changes it.` }
        : {}),
    },
    assertions: [
      {
        assertionType: "input_bytes" as const,
        kind: result.observation.outcome === "supported" ? ("positive" as const) : ("negative" as const),
        action: "native-key-controls:off/on/reset",
        expected: "criterion after plain a, Ctrl+a and ArrowUp controls on the same native path in every phase",
        observed: JSON.stringify(observed),
      },
      ...(result.assertions ?? []),
    ],
  }
}

async function deliveryControl(
  inject: () => Promise<void>,
  read: NonNullable<TermProbeSource["readInput"]>,
  pattern: RegExp,
  message: string,
): Promise<string> {
  const report = (await read(pattern, 1000, inject))?.[0]
  if (!report) throw new Error(message)
  return report
}

/**
 * Reads a pressed key. `other` is what arrived in its place when no form the test reads did, "" for silence: a
 * hosted Mac's Ctrl+I reached Alacritty as a plain i, and the reason said that nothing had arrived (#44175).
 */
async function pressedKey(
  ctx: TermProbeSource,
  until: RegExp,
  press: () => Promise<void>,
  /** How many keys this read presses: the second key of a read needs its own room after the first. */
  keys = 1,
): Promise<{ report: string | undefined; other: string; read: object | null | undefined }> {
  const timeoutMs = keysReadMs(keys)
  if (!ctx.readInjected) {
    const read = await ctx.readInput?.(until, timeoutMs, press)
    return { report: read?.[0], other: "", read }
  }
  const read = await ctx.readInjected(until, timeoutMs, press)
  return { report: read.match?.[0], other: read.match ? "" : read.raw, read }
}

/** The setting a verdict is about and the reading that decided it; without a reading there is no pair to name. */
const after = (sent: string, read: object | null | undefined): DecidedOn | undefined =>
  read ? { sent, read } : undefined

/** Why a key press gave no report, for the reads that stop the test there. */
const noKeyReport = (key: string, other: string): Error =>
  new Error(
    other
      ? `${key} arrived as ${JSON.stringify(other)}, a form this test does not read, after a successful delivery control`
      : `${key} did not reach the app after a successful delivery control`,
  )

/**
 * Clicks, presses plain a and reads up to that key. Undefined: the key did not arrive in time. A switch written
 * before this is read by then: the collector presses only after the terminal has answered a position question
 * (POSITION_UNANSWERED, #44175 A).
 * `quietMs` is time the terminal needs on either side of the click before it sends the click at all, so the
 * read's own limit starts at the key, not at the click.
 */
async function clickThenKey(
  input: NonNullable<TermProbeSource["input"]>,
  read: NonNullable<TermProbeSource["readInput"]>,
  until = CLICK_THEN_KEY,
  quietMs = 0,
): ReturnType<typeof read> {
  const pause = async () => {
    if (quietMs > 0) await new Promise<void>((resolve) => setTimeout(resolve, quietMs))
  }
  return read(until, 1000 + 2 * quietMs, async () => {
    await pause()
    await input.injectClick(1)
    await pause()
    await input.injectKey("a")
  })
}

function interactionResult(
  action: string,
  expected: string,
  observed: Record<string, unknown>,
  decided?: DecidedOn,
): MeasuredProbeCallbackResult {
  return {
    pass: true,
    response: JSON.stringify(observed),
    observation: { outcome: "supported", assertionType: "input_bytes" },
    assertions: [
      {
        assertionType: "input_bytes" as const,
        kind: "positive",
        expected,
        observed: JSON.stringify(observed),
        action,
        [DECIDED_ON]: decided,
      },
    ],
  }
}

function unsupportedInteraction(
  action: string,
  expected: string,
  observed: Record<string, unknown>,
  decided?: DecidedOn,
): MeasuredProbeCallbackResult {
  return {
    pass: false,
    response: JSON.stringify(observed),
    observation: { outcome: "unsupported", assertionType: "input_bytes" },
    assertions: [
      {
        assertionType: "input_bytes" as const,
        kind: "negative",
        expected,
        observed: JSON.stringify(observed),
        action,
        [DECIDED_ON]: decided,
      },
    ],
  }
}

/** A report the row's criterion names as no reading: PROBE INVALID by name, with the observed bytes kept (#32582). */
function invalidInteraction(reason: string, observed: Record<string, unknown>): ProbeCallbackResult {
  return {
    pass: false,
    note: reason,
    response: JSON.stringify(observed),
    tests: [{ id: "criterion", status: "probe-invalid", reason }],
  }
}

/** A Kitty keyboard setting the terminal stored, in a run that cannot press the key that shows its effect. */
export const KITTY_STORED_NO_KEY = "The terminal stored the setting; no key was pressed."
const KEY_AFTER_SETTING_MISSING =
  "The key pressed after the setting did not arrive, so nothing shows how the terminal sends it"

/**
 * #44175 row 9 (@cto ef86f327): a flags reply shows only that the terminal stored a Kitty keyboard setting. Each
 * setting has one key whose bytes show its own effect, and only those bytes read Supported.
 */
export interface KittyKeyCheck {
  /** Pushed with CSI > flags u before the key and popped after it. */
  readonly flags: number
  /** The key, as the input route names it. */
  readonly key: string
  /** The key's bytes with the setting in effect, in words for the record and as a pattern over the whole read. */
  readonly changedForm: string
  readonly changed: RegExp
  /** The same key as it arrives without the setting. */
  readonly old: RegExp
  /** A release report comes after its press, so this read ends on Enter pressed after the key, never on a quiet
   * moment. The protocol keeps Enter's byte under flag 1 and gives Enter no release report without flag 8; a
   * letter can bring a release report of its own. */
  readonly thenEnter?: true
  /** The key for an app that keeps `key` for itself. */
  readonly instead?: Pick<KittyKeyCheck, "key" | "changedForm" | "changed" | "old">
}

/** Everything up to Enter, which a raw terminal line delivers as CR or as LF. */
const ANYTHING_THEN_ENTER = /^[\s\S]*[\r\n]$/

/**
 * By pushed flags. Flags 1 here is input.csi-u's own key; the protocol and its "disambiguate" setting press Escape
 * (DISAMBIGUATE_CHECK).
 *
 * A changed form is every right way to send the key, not one terminal's way (@dev/36 0514864a). The protocol's
 * modifier field defaults to 1, "no modifiers", so a terminal may write it out: Alacritty sends CSI 97;1;97u where
 * Kitty sends CSI 97;;97u. A release names the modifiers held at that moment: the Linux key route lets go of Ctrl
 * before the letter (xdotool releases in the order it pressed), the Mac route after it. The alternate-key test
 * presses Ctrl+Shift+D because Kitty and Ghostty keep Ctrl+Shift+A for themselves, and because its old form would be
 * Ctrl+A, GNU Screen's command key. Windows Terminal opens a tab on Ctrl+Shift+D, so Ctrl+Shift+G is pressed there.
 */
export const KITTY_KEY_CHECKS = {
  1: {
    flags: 1,
    key: "ctrl+i",
    changedForm: "CSI 105;5u",
    changed: /^\x1b\[105;5u$/,
    old: /^(?:\x09|\x1b\[27;5;105~)$/,
  },
  3: {
    flags: 3,
    key: "ctrl+i",
    changedForm: "CSI 105;5u followed by its release, CSI 105;1:3u or CSI 105;5:3u",
    changed: /^\x1b\[105;5(?::1)?u\x1b\[105;[15]:3u$/,
    old: /^(?:\x09|\x1b\[27;5;105~|\x1b\[105;5(?::1)?u)$/,
    thenEnter: true,
  },
  5: {
    flags: 5,
    key: "ctrl+shift+d",
    changedForm: "CSI 100:68;6u",
    changed: /^\x1b\[100:68(?::\d+)?;6u$/,
    old: /^(?:\x04|\x1b\[27;6;\d+~|\x1b\[\d+;6u)$/,
    instead: {
      key: "ctrl+shift+g",
      changedForm: "CSI 103:71;6u",
      changed: /^\x1b\[103:71(?::\d+)?;6u$/,
      old: /^(?:\x07|\x1b\[27;6;\d+~|\x1b\[\d+;6u)$/,
    },
  },
  9: { flags: 9, key: "a", changedForm: "CSI 97u or CSI 97;1u", changed: /^\x1b\[97(?:;1)?u$/, old: /^a$/ },
  25: {
    flags: 25,
    key: "a",
    changedForm: "CSI 97;;97u or CSI 97;1;97u",
    changed: /^\x1b\[97;1?;97u$/,
    old: /^(?:a|\x1b\[97(?:;1)?u)$/,
  },
} as const satisfies Record<number, KittyKeyCheck>

/** Any whole key report in CSI form, so a form this check does not know ends the read and is named. */
const CSI_KEY_REPORT = /^\x1b\[[\d:;]*[u~]$/

/**
 * Ghostty sends CSI 105;5u for Ctrl+I without any setting, so flags 1 is shown with Escape (@dev/37 8a0a3447). In an app
 * the read ends on Enter: the old form is the first byte of the changed one, so a quiet moment could cut it in two.
 */
const DISAMBIGUATE_CHECK: KittyKeyCheck = {
  flags: 1,
  key: "Escape",
  changedForm: "CSI 27u or CSI 27;1u",
  changed: /^\x1b\[27(?:;1)?u$/,
  old: /^\x1b$/,
  thenEnter: true,
}
const APP_KEY_SAME_WITHOUT_SETTING =
  "The app sends this key the same way without the setting, so the key does not show what the setting does"

/**
 * Presses the check's key before its flags and under them, and reads how it arrives. Plain a comes first as the control
 * on the same path; under flags 9 and 25 it is the key that changes, so it is the reading before the push too. Changed
 * form only after the push: Supported. Changed form both times: no result. Old form after the push: Unsupported.
 * Nothing after the push: no result. Undefined: this run has no key route.
 */
export async function keyUnderKittyFlags(
  ctx: TermProbeSource,
  asked: KittyKeyCheck,
): Promise<ProbeCallbackResult | undefined> {
  const input = ctx.input
  const readInput = ctx.readInput
  if (!input || !readInput) return undefined
  const usual = asked.flags === 1 ? DISAMBIGUATE_CHECK : asked
  const check = usual.instead && input.keepsForItself?.(usual.key) ? { ...usual, ...usual.instead } : usual
  const control = await deliveryControl(
    () => input.injectKey("a"),
    readInput,
    PLAIN_A,
    "XTEST delivery control failed: plain a did not reach the app",
  )
  const until = check.thenEnter
    ? ANYTHING_THEN_ENTER
    : new RegExp(`${check.changed.source}|${check.old.source}|${CSI_KEY_REPORT.source}`)
  const press = () =>
    pressedKey(
      ctx,
      until,
      async () => {
        await input.injectKey(check.key)
        if (check.thenEnter) await input.injectKey("Return")
      },
      check.thenEnter ? 2 : 1,
    )
  const whole = (read: string) => (check.thenEnter ? read.slice(0, -1) : read)
  /** The key without the setting; null when two presses brought nothing. */
  const pressBefore = async (): Promise<string | null> => {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const { report, other } = await press()
      if (report !== undefined) return whole(report)
      if (other) return other
    }
    return null
  }
  const before = check.key === "a" ? control : await pressBefore()
  const setting = `\x1b[>${check.flags}u`
  ctx.write(setting)
  try {
    const key = await press()
    const { report: read, other } = key
    if (read === undefined) {
      const missing = other
        ? `The key pressed after the setting arrived as ${JSON.stringify(other)}, a form this test does not read`
        : KEY_AFTER_SETTING_MISSING
      return {
        ...methodUnavailable(missing),
        response: JSON.stringify({
          flags: check.flags,
          key: check.key,
          control,
          before,
          report: null,
          ...(other && { other }),
        }),
      }
    }
    const report = whole(read)
    const observed = { flags: check.flags, key: check.key, control, before, report }
    const action = `kitty-keys:${check.flags}:${check.key}`
    const expected = `OS ${inputMechanism(ctx)} ${check.key} arrives as ${check.changedForm} after CSI > ${check.flags} u and a plain-a delivery control`
    const decided = after(setting, key.read)
    if (check.changed.test(report)) {
      if (before !== null && check.changed.test(before)) {
        return { ...methodUnavailable(APP_KEY_SAME_WITHOUT_SETTING), response: JSON.stringify(observed) }
      }
      return interactionResult(action, expected, observed, decided)
    }
    if (check.old.test(report)) return unsupportedInteraction(action, expected, observed, decided)
    return invalidInteraction(
      `${check.key} arrived as ${JSON.stringify(report)}, which is neither its old form nor its changed form, ${check.changedForm}`,
      observed,
    )
  } finally {
    ctx.write("\x1b[<u")
  }
}

/**
 * #45888 (@cto 48e073eb): a terminal may answer CSI u only when asked in xterm's own way — formatOtherKeys 1
 * (CSI > 4 ; 1 f, XTFMTKEYS) with modifyOtherKeys 2 (CSI > 4 ; 2 m),
 * https://invisible-island.net/xterm/ctlseqs/ctlseqs.html. Kitty's flags push is asked first; a key that does not
 * arrive ends the row with no result rather than asking xterm's commands under Kitty's flags, and a form other than
 * CSI u goes on to the xterm pair and another Ctrl+I. The result names the command that brought the answer, and a
 * terminal that still sends ESC [ 27 ; 5 ; 105 ~ is Unsupported. Ctrl+I is pressed before any command too: a terminal
 * that sends CSI u already, as Ghostty does, is Supported and no command is named.
 */
async function csiUByFlagsOrXterm(ctx: TermProbeSource): Promise<ProbeCallbackResult> {
  const input = ctx.input
  const readInput = ctx.readInput
  if (!input || !readInput) return xtestCoverage(undefined, inputMechanism(ctx))
  const control = await deliveryControl(
    () => input.injectKey("a"),
    readInput,
    PLAIN_A,
    "XTEST delivery control failed: plain a did not reach the app",
  )
  const check = KITTY_KEY_CHECKS[1]
  const mechanism = inputMechanism(ctx)
  const until = new RegExp(`${check.changed.source}|${check.old.source}|${CSI_KEY_REPORT.source}`)
  const press = () => pressedKey(ctx, until, () => input.injectKey(check.key))
  const action = "csi-u:ctrl+i"
  const expected = (asked: string) => `OS ${mechanism} ${check.key} arrives as ${check.changedForm} after ${asked}`
  const kittyCommand = `Kitty's command CSI > ${check.flags} u`
  const xtermCommand = "xterm's commands CSI > 4 ; 1 f and CSI > 4 ; 2 m"
  const setting = "\x1b[>" + check.flags + "u"
  const unasked = await press()
  const before = unasked.report ?? (unasked.other || null)
  if (before !== null && check.changed.test(before)) {
    return interactionResult(
      action,
      expected("no command, only a plain-a delivery control"),
      { command: null, key: check.key, control, report: before },
      unasked.read ? { read: unasked.read } : undefined,
    )
  }
  ctx.write(setting)
  let sentXterm = false
  try {
    const kitty = await press()
    if (kitty.report === undefined) {
      const missing = kitty.other
        ? `The key pressed after the setting arrived as ${JSON.stringify(kitty.other)}, a form this test does not read`
        : KEY_AFTER_SETTING_MISSING
      const observed = {
        command: null,
        key: check.key,
        control,
        before,
        report: null,
        ...(kitty.other && { other: kitty.other }),
      }
      return { ...methodUnavailable(missing), response: JSON.stringify(observed) }
    }
    if (check.changed.test(kitty.report)) {
      return interactionResult(
        action,
        expected(`${kittyCommand} and a plain-a delivery control`),
        { command: "Kitty's", key: check.key, control, before, report: kitty.report },
        after(setting, kitty.read),
      )
    }
    sentXterm = true
    ctx.write(FORMAT_OTHER_KEYS_1)
    ctx.write(MODIFY_OTHER_KEYS_2)
    const xterm = await press()
    const observed = {
      command: xterm.report !== undefined && check.changed.test(xterm.report) ? "xterm's" : null,
      key: check.key,
      control,
      before,
      report: xterm.report ?? null,
      kittyReport: kitty.report ?? null,
    }
    if (xterm.report === undefined) {
      const missing = xterm.other
        ? `The key pressed after the setting arrived as ${JSON.stringify(xterm.other)}, a form this test does not read`
        : KEY_AFTER_SETTING_MISSING
      return { ...methodUnavailable(missing), response: JSON.stringify(observed) }
    }
    if (check.changed.test(xterm.report))
      return interactionResult(
        action,
        expected(`${xtermCommand} and a plain-a delivery control`),
        observed,
        after(MODIFY_OTHER_KEYS_2, xterm.read),
      )
    if (check.old.test(xterm.report)) {
      return unsupportedInteraction(
        action,
        expected(`${kittyCommand}, then ${xtermCommand}, and a plain-a delivery control`),
        observed,
      )
    }
    return invalidInteraction(
      `${check.key} arrived as ${JSON.stringify(xterm.report)}, which is neither its old form nor its changed form, ${check.changedForm}`,
      observed,
    )
  } finally {
    if (sentXterm) {
      ctx.write(MODIFY_OTHER_KEYS_RESET)
      ctx.write(FORMAT_OTHER_KEYS_RESET)
    }
    ctx.write("\x1b[<u")
  }
}

const KEY_SAME_WITHOUT_SETTING =
  "The library sends this key the same way without the setting, so the key does not show what the setting does."

export function libraryKeyUnderFlags(
  ctx: LibProbeSource,
  asked: KittyKeyCheck,
  stored?: ProbeCallbackResult,
): ProbeCallbackResult {
  const check = stored && asked.flags === 1 ? { ...DISAMBIGUATE_CHECK, key: "escape" } : asked
  const encode = ctx.encodeKey
  const flags = stored ? { flags: check.flags, flagsReply: stored.response } : undefined
  if (stored && ctx.backendName === "ghostty") {
    return declaredUntestableResult(
      "The app must copy the keyboard settings to ghostty-web's separate KeyEncoder with setKittyFlags.",
      { ...flags, keyEncoderAvailable: !!encode },
    )
  }
  if (!encode) {
    const reason = NO_LIBRARY_KEY_ENCODER[ctx.backendName]
    const state = { ...flags, keyEncoderAvailable: false }
    return reason
      ? declaredUntestableResult("The app encodes the keys. " + reason, state)
      : notTestedResult(stored ? KITTY_STORED_NO_KEY : "No library key encoder was available in this run", state)
  }
  const send = (event: LibKeyEvent) => String.fromCharCode(...encode.call(ctx, event))
  const control = send({ key: "a" })
  const key = { ...flags, key: check.key, control }
  if (control !== "a") return notTestedResult("Plain a did not reach the library key encoder", key)
  const event: LibKeyEvent =
    check.key === "ctrl+i"
      ? { key: "i", ctrl: true }
      : check.key === "ctrl+shift+d"
        ? { key: "D", ctrl: true, shift: true }
        : check.key === "escape"
          ? { key: "Escape" }
          : { key: "a" }
  const release = () => (check.flags === 3 ? send({ ...event, action: "release" }) : undefined)
  const action = stored ? "kitty-keyboard:" + check.key : "csi-u:ctrl+i"
  const expected = stored
    ? check.key + " sends " + check.changedForm + " under flags " + check.flags
    : "The library encodes Ctrl+I as CSI 105;5u"
  if (!stored) {
    const report = send(event)
    if (check.changed.test(report)) return interactionResult(action, expected, { ...key, command: null, report })
  }
  const before = stored && send(event) + (release() ?? "")
  let sentXterm = false
  ctx.feed("\x1b[>" + check.flags + "u")
  try {
    const kitty = send(event)
    if (!kitty) return notTestedResult(KEY_AFTER_SETTING_MISSING, { ...key, report: kitty })
    if (stored) {
      const released = release()
      const report = kitty + (released ?? "")
      const observed = { ...key, before, press: kitty, release: released, report }
      // A press that already includes the release cannot attest a separate key-up call.
      if (
        check.changed.test(report) &&
        (released === undefined || (CSI_KEY_REPORT.test(kitty) && CSI_KEY_REPORT.test(released)))
      ) {
        return report === before
          ? notTestedResult(KEY_SAME_WITHOUT_SETTING, observed)
          : interactionResult(action, expected, observed)
      }
      if (check.old.test(report)) return unsupportedInteraction(action, expected, observed)
      return notTestedResult("The library returned an unrecognized key report", observed)
    }
    if (check.changed.test(kitty))
      return interactionResult(action, expected, { ...key, command: "Kitty's", report: kitty })
    sentXterm = true
    ctx.feed(FORMAT_OTHER_KEYS_1)
    ctx.feed(MODIFY_OTHER_KEYS_2)
    const report = send(event)
    const observed = { ...key, kittyReport: kitty, report }
    if (check.changed.test(report)) return interactionResult(action, expected, { ...observed, command: "xterm's" })
    if (check.old.test(kitty) && check.old.test(report)) return unsupportedInteraction(action, expected, observed)
    return notTestedResult(
      report ? "The library returned an unrecognized key report" : KEY_AFTER_SETTING_MISSING,
      observed,
    )
  } finally {
    if (sentXterm) {
      ctx.feed(MODIFY_OTHER_KEYS_RESET)
      ctx.feed(FORMAT_OTHER_KEYS_RESET)
    }
    ctx.feed("\x1b[<u")
  }
}

function csiUProbe(): ProbeDefinition {
  return {
    ...probe("input.csi-u", (ctx) => libraryKeyUnderFlags(ctx, KITTY_KEY_CHECKS[1]), csiUByFlagsOrXterm, "input_bytes"),
    libAssertionType: "input_bytes",
  }
}

async function withModifyOtherKeys<T>(ctx: TermProbeSource, enable: string, work: () => Promise<T>): Promise<T> {
  ctx.write(enable)
  try {
    return await work()
  } finally {
    ctx.write(MODIFY_OTHER_KEYS_RESET)
  }
}

async function modifyOtherKeys2(ctx: TermProbeSource): Promise<ProbeCallbackResult> {
  const input = ctx.input
  const readInput = ctx.readInput
  if (!input || !readInput) return xtestCoverage(undefined, inputMechanism(ctx))
  return withModifyOtherKeys(ctx, MODIFY_OTHER_KEYS_2, async () => {
    const control = await deliveryControl(
      () => input.injectKey("a"),
      readInput,
      PLAIN_A,
      "XTEST delivery control failed: plain a did not reach the app",
    )
    const { report, other, read } = await pressedKey(ctx, MODIFY_OTHER_KEYS_REPORT, () => input.injectKey("ctrl+i"))
    if (!report) throw noKeyReport("XTEST modifyOtherKeys ctrl+i", other)
    const observed = { mode: "modifyOtherKeys-2", control, report }
    const expected = "OS XTEST ctrl+i report under modifyOtherKeys 2 after plain-a delivery control"
    const decided = after(MODIFY_OTHER_KEYS_2, read)
    if (MODIFY_OTHER_KEYS_2_ENCODING.test(report)) {
      return interactionResult("modify-other-keys:ctrl+i", expected, observed, decided)
    }
    return unsupportedInteraction("modify-other-keys:ctrl+i", expected, observed, decided)
  })
}

async function modifyOtherKeys3(ctx: TermProbeSource): Promise<ProbeCallbackResult> {
  const input = ctx.input
  const readInput = ctx.readInput
  if (!input || !readInput) return xtestCoverage(undefined, inputMechanism(ctx))
  const control = await deliveryControl(
    () => input.injectKey("a"),
    readInput,
    PLAIN_A,
    "XTEST delivery control failed: plain a did not reach the app",
  )
  return withModifyOtherKeys(ctx, MODIFY_OTHER_KEYS_3, async () => {
    const read = await readInput(MODIFY_OTHER_KEYS_3_REPORT, 1000, () => input.injectKey("i"))
    const report = read?.[0]
    if (!report) {
      throw new Error("XTEST modifyOtherKeys unmodified i did not reach the app after a successful delivery control")
    }
    const observed = { mode: "modifyOtherKeys-3", control, report }
    const expected = "OS XTEST unmodified i report under modifyOtherKeys 3 after plain-a delivery control"
    const decided = after(MODIFY_OTHER_KEYS_3, read)
    if (MODIFY_OTHER_KEYS_3_ENCODING.test(report)) {
      return interactionResult("modify-other-keys-3:i", expected, observed, decided)
    }
    return unsupportedInteraction("modify-other-keys-3:i", expected, observed, decided)
  })
}

// Check both sides of the switch. The collector must also qualify every constant report
// against a direct three-state control on the same terminal before recording a mux negative.
async function muxKeypad(ctx: TermProbeSource): Promise<ProbeCallbackResult> {
  const { input, readInjected } = ctx
  if (!input || !readInjected || inputMechanism(ctx) !== "XTEST") {
    return invalidInteraction("The keypad test needs XTEST and a listener-first byte read", {})
  }
  // Keep the whole window, including bytes that arrive after the boundary key.
  const press = async (...keys: string[]) => {
    const { raw, rawBase64, reason } = await readInjected(/(?!)/, keysReadMs(keys.length), async () => {
      for (const key of keys) await input.injectKey(key)
    })
    return { raw, rawBase64, reason }
  }
  type Reading = Awaited<ReturnType<typeof press>>
  const exact = (r: Reading, bytes: string) => r.reason === "timeout" && r.raw === bytes && r.rawBase64 === btoa(bytes)
  const control = await press("a")
  const plus = await press("plus")
  if (!exact(control, "a") || !exact(plus, "+")) {
    return invalidInteraction("The plain a and ordinary plus keys did not give exactly a and +", { control, plus })
  }

  const keypad = () => press("KP_Add", "a")
  ctx.write(DECKPNM)
  const numeric = await keypad()
  let application: Reading
  try {
    ctx.write(DECKPAM)
    application = await keypad()
  } finally {
    ctx.write(DECKPNM)
  }
  const restored = await keypad()
  const observed = { mode: "application-keypad", control, plus, numeric, application, restored }
  const action = "application-keypad:KP_Add"
  const expected = "KP_Add followed by a yields +a, SS3 k then a, +a in numeric, application and restored numeric modes"
  const n = KEYPAD_ADD_NUMERIC + "a"
  const a = KEYPAD_ADD_APPLICATION + "a"
  if (exact(numeric, n) && exact(application, a) && exact(restored, n)) {
    return interactionResult(action, expected, observed)
  }
  if ([n, a].some((bytes) => [numeric, application, restored].every((r) => exact(r, bytes)))) {
    const note = exact(application, a)
      ? "The keypad always sends application codes. A program cannot switch them off."
      : "The keypad always sends a plus sign. A program cannot switch application codes on."
    const result = unsupportedInteraction(action, expected, observed)
    return { ...result, note, observation: { ...result.observation, note } }
  }
  return invalidInteraction("Missing, mixed or unexpected keypad bytes in the three mode readings", observed)
}

export async function applicationKeypad(ctx: TermProbeSource): Promise<ProbeCallbackResult> {
  if (ctx.insideMultiplexer && ctx.inputMechanism === "XTEST" && ctx.input) return muxKeypad(ctx)
  const input = ctx.input
  const readInput = ctx.readInput
  if (!input || !readInput) {
    return skippedDecModeFallback(ctx, 66, "application keypad effect needs owned key injection and input readback")
  }
  const control = await deliveryControl(
    () => input.injectKey("a"),
    readInput,
    PLAIN_A,
    "XTEST delivery control failed: plain a did not reach the app",
  )
  // #32582 (@cto d590724a): KP_Add, once under DECKPAM and once under DECKPNM. KP_5 was the NumLock level of its key,
  // which xterm reads in numeric mode under DECKPAM too, so its "5" decided nothing.
  const keypadAdd = async (setting: string) => {
    const read = await readInput(KEYPAD_ADD_REPORT, 1000, () => input.injectKey("KP_Add"))
    return { report: read?.[0] ?? null, decided: after(setting, read) }
  }
  ctx.write(DECKPAM)
  let pressed: Awaited<ReturnType<typeof keypadAdd>>
  try {
    pressed = await keypadAdd(DECKPAM)
  } finally {
    ctx.write(DECKPNM)
  }
  const { report: application, decided } = pressed
  const { report: numeric } = await keypadAdd(DECKPNM)
  const observed: Record<string, unknown> = { mode: "application-keypad", control, application, numeric }
  const expected =
    "OS XTEST KP_Add report as SS3 k or SS3 l under DECKPAM, then + under DECKPNM, after plain-a delivery control"
  const changed = (report: string | null) => report !== null && KEYPAD_ADD_CHANGED.test(report)
  if (numeric === KEYPAD_ADD_NUMERIC && changed(application)) {
    return interactionResult("application-keypad:KP_Add", expected, observed, decided)
  }
  // Mode 1035 on means the keypad stays numeric whatever DECKPAM says, and Ghostty ships it on.
  if (
    numeric === KEYPAD_ADD_NUMERIC &&
    application === KEYPAD_ADD_NUMERIC &&
    !ctx.insideMultiplexer &&
    (await ctx.queryMode?.(1035)) === "set"
  ) {
    const withoutNumLock = KEYPAD_NUMLOCK_RESET + DECKPAM
    ctx.write(withoutNumLock)
    let again: Awaited<ReturnType<typeof keypadAdd>>
    try {
      again = await keypadAdd(withoutNumLock)
    } finally {
      ctx.write(DECKPNM + KEYPAD_NUMLOCK_SET)
    }
    Object.assign(observed, { numLockRule: "set", withoutNumLockRule: again.report })
    if (changed(again.report)) {
      const result = interactionResult("application-keypad:KP_Add", expected, observed, again.decided)
      const note = graphemeModeQualifier.keypadNumLock
      return { ...result, note, observation: { ...result.observation, note } }
    }
  }
  if (numeric === KEYPAD_ADD_NUMERIC && application === KEYPAD_ADD_NUMERIC) {
    return unsupportedInteraction("application-keypad:KP_Add", expected, observed, decided)
  }
  const read = (report: string | null) => (report === null ? "no report" : JSON.stringify(report))
  return invalidInteraction(
    `modes.application-keypad: KP_Add read ${read(application)} under DECKPAM and ${read(numeric)} under DECKPNM after plain a reached the app; only SS3 k or SS3 l then +, or + under both, decides this row`,
    observed,
  )
}

export async function focusTracking1004(ctx: TermProbeSource): Promise<ProbeCallbackResult> {
  const input = ctx.input
  const read = ctx.readInjected
  if (!input?.focusRoundTrip || !read) {
    return skippedDecModeFallback(
      ctx,
      1004,
      "focus-tracking effect needs owned focus roundtrip and raw input readback",
      { xtestKind: "owned focus roundtrip with raw input" },
    )
  }
  const focusRoundTrip = input.focusRoundTrip.bind(input)
  const decrpm = await queryDecrpm(ctx, 1004)
  const readEnabledArm = async () => {
    let focus: Awaited<ReturnType<typeof focusRoundTrip>> | undefined
    const reports = await read(/^\x1b\[O\x1b\[I$/, 1000, async () => {
      focus = await focusRoundTrip()
    })
    const key = await read(/^[\s\S]*a/, 1000, () => input.injectKey("a"))
    return { reports: reports.raw, reportsBase64: reports.rawBase64, key: key.raw, keyBase64: key.rawBase64, focus }
  }
  const completeArm = (arm: Awaited<ReturnType<typeof readEnabledArm>>) =>
    Boolean(arm.focus) && arm.reports === "\x1b[O\x1b[I" && arm.key === "a"
  const enabledAttempts: Awaited<ReturnType<typeof readEnabledArm>>[] = []
  let enabledArm: Awaited<ReturnType<typeof readEnabledArm>>
  let enableTimeRaw: string
  try {
    // A full observation window keeps an idle-deferred enable report out of the next roundtrip.
    const enableTime = await read(/(?!)/, 1000, async () => {
      ctx.write("\x1b[?1004h")
      await input.injectKey("a")
    })
    enableTimeRaw = enableTime.raw
    do {
      enabledArm = await readEnabledArm()
      enabledAttempts.push(enabledArm)
    } while (enabledAttempts.length < 3 && !completeArm(enabledArm))
  } finally {
    ctx.write("\x1b[?1004l")
  }
  let resetFocus: Awaited<ReturnType<typeof focusRoundTrip>> | undefined
  // A key echo cannot end the negative proof: retain late reset reports for the whole window.
  const resetArm = await read(/(?!)/, 1000, async () => {
    resetFocus = await focusRoundTrip()
    await input.injectKey("a")
  })
  const enabled = enabledArm.reports + enabledArm.key
  const reset = resetArm.raw
  const enableTime = /^(?:(\x1b\[[IO])a|a(\x1b\[[IO])?)$/.exec(enableTimeRaw)
  const enableTimeReport = enableTime?.[1] ?? enableTime?.[2] ?? null
  const roundTrip = completeArm(enabledArm) ? "\x1b[O\x1b[I" : null
  const observed = {
    decrpm,
    enabled,
    reset,
    enableTimeRaw,
    enableTimeReport,
    roundTrip,
    enabledAttempts,
    focus: { enabled: enabledArm.focus, reset: resetFocus },
  }
  if (!enabledArm.focus || !resetFocus) {
    return invalidInteraction("Focus roundtrip did not retain its owned/helper/owned X focus witness", observed)
  }
  const expected =
    "at most one separate enable-time report; one witnessed attempt reads CSI O then CSI I before a separate plain key; only a throughout the reset observation"
  if (reset === "a" && enableTime && roundTrip === "\x1b[O\x1b[I") {
    return interactionResult("focus-tracking:roundtrip", expected, observed)
  }
  // Three round trips, each seen in the window that was really in front, the key after each arrived, and no report.
  const silent = enabledAttempts.every((arm) => arm.focus && arm.reports === "" && arm.key === "a")
  // Inside a multiplexer the outer terminal may be the silent one, so silence there decides nothing. A terminal that
  // answers that it knows 1004 contradicts its silence, so that decides nothing either.
  const saysItKnows = decrpm === 1 || decrpm === 2 || decrpm === 3
  if (silent && enableTimeRaw === "a" && reset === "a" && !saysItKnows) {
    if (!ctx.insideMultiplexer) return unsupportedInteraction("focus-tracking:roundtrip", expected, observed)
    // The log of the terminal around it shows whether that terminal was ever asked. The mouse mode is the control.
    if (ctx.outerCommandLog === true) {
      ctx.write("\x1b[?1000h\x1b[?1000l")
      writeMuxOuterControls(ctx)
      return waitingForOuterLog(MUX_FOCUS_ROW, observed)
    }
  }
  return invalidInteraction(
    "Focus roundtrip lacked a complete isolated report/key pair within three attempts, had malformed enable-time input, or reported focus during the reset window",
    observed,
  )
}

export async function utf8Mouse1005(ctx: TermProbeSource): Promise<ProbeCallbackResult> {
  const input = ctx.input
  if (!input?.resizeWindow) {
    return skippedDecModeFallback(ctx, 1005, "UTF-8 mouse effect needs owned mouse position and window resize", {
      xtestKind: "owned mouse position and window resize",
    })
  }
  const resizeWindow = input.resizeWindow.bind(input)
  const decrpm = await queryDecrpm(ctx, 1005)
  const size = async (timeout = 1000) => {
    const reply = await ctx.query("\x1b[18t", /\x1b\[8;(\d+);(\d+)t/, timeout)
    const rows = Number(reply?.[1])
    const cols = Number(reply?.[2])
    return Number.isSafeInteger(rows) && rows > 0 && Number.isSafeInteger(cols) && cols > 0 ? { rows, cols } : null
  }
  const poll = async (accept: (reading: { rows: number; cols: number }) => boolean) => {
    const deadline = sourceNow(ctx) + 2000
    let count = 0
    let reading: Awaited<ReturnType<typeof size>> = null
    while (sourceNow(ctx) < deadline) {
      const nextPoll = sourceNow(ctx) + 100
      reading = await size(Math.max(1, Math.min(100, deadline - sourceNow(ctx))))
      count++
      if (reading && accept(reading)) return { reading, count, matched: true }
      const remaining = deadline - sourceNow(ctx)
      const pause = Math.min(nextPoll - sourceNow(ctx), remaining)
      if (pause > 0) {
        await new Promise<void>((resolve) => {
          setTimeout(resolve, pause)
        })
      }
    }
    return { reading, count, matched: false }
  }
  const before = await size()
  if (!before) return invalidInteraction("UTF8 mouse needs the original CSI18t size", { decrpm, before })
  const observed: Record<string, unknown> = { decrpm, before }
  let original: { width: number; height: number } | undefined
  let restored = false
  let sideBarHidden = false
  let result: ProbeCallbackResult
  try {
    original = await resizeWindow(1400, 600)
    let resized = await poll((reading) => reading.cols > 95)
    observed.resized = resized
    // Column 96 at the window's very edge takes no click (cmux, Mac run 52822861469).
    if (resized.reading && resized.reading.cols < 100 && input.toggleSideBar) {
      const narrow = resized.reading.cols
      sideBarHidden = true
      await input.toggleSideBar()
      resized = await poll((reading) => reading.cols > Math.max(95, narrow))
      observed.withoutSideBar = resized
    }
    if (!resized.reading) {
      result = invalidInteraction("UTF8 mouse resized-window CSI18t read is missing or invalid", observed)
    } else if (!resized.matched || resized.reading.cols <= 95) {
      const cols = resized.reading.cols
      result = invalidInteraction(
        `coordinates up to 95 encode identically in both modes and this window is ${cols} columns wide, so no click here can separate them`,
        observed,
      )
    } else {
      const readInjected = ctx.readInjected
      if (!readInjected) {
        result = invalidInteraction("UTF8 mouse needs the listener-first injected read", observed)
      } else {
        const injected = async (pattern: RegExp, timeout: number, inject: () => Promise<void>) => {
          const read = await readInjected(pattern, timeout, inject)
          return { text: read.raw, bytes: Array.from(atob(read.rawBase64), (byte) => byte.charCodeAt(0)) }
        }
        const echoed = await injected(/^a$/, 1000, () => input.injectKey("a"))
        observed.postResizeKey = echoed.text
        if (echoed.text !== "a") {
          result = invalidInteraction("post-resize key did not echo; refusing to judge mouse controls", observed)
        } else {
          result = await withMouseModes(ctx, async () => {
            ctx.write("\x1b[?1002l\x1b[?1003l\x1b[?1005l\x1b[?1015l\x1b[?1016l")
            // A terminal may leave SGR (1006) when a sibling mouse-encoding mode is reset:
            // WezTerm answered this control in legacy X10 form after 1016l although the same
            // run's x10 control read SGR from it. Re-assert the encoding the control is judged in.
            // Ghostty, xterm and kitty also clear mouse tracking outright on 1002l/1003l rather
            // than only their motion arm, so the encoding must be re-asserted WITH normal tracking
            // or every later click is silently unreported (#32915 AC4, all three probe images).
            ctx.write("\x1b[?1000h\x1b[?1006h")
            const sgrClick = (position?: { x: number; y: number }) =>
              injected(/^\x1b\[<0;\d+;\d+M\x1b\[<0;\d+;\d+m$/, 2000, () => input.injectClick(1, position))
            // A click injected right after a resize can be dropped before the App applies the
            // mode write, and a loaded host can answer past the first read window. Retry the
            // SAME control click a bounded number of times and keep every read as evidence, so a
            // dropped click reads as harness noise instead of a terminal that cannot report it.
            const sgrPair = /^\x1b\[<0;(\d+);(\d+)M\x1b\[<0;\1;\2m$/
            const sgrClickControl = async (position?: { x: number; y: number }) => {
              const attempts: string[] = []
              for (let attempt = 1; attempt <= 3; attempt++) {
                const read = await sgrClick(position)
                attempts.push(read.text)
                const matched = sgrPair.exec(read.text)
                if (matched) return { read, matched, attempts }
                if (attempt < 3) {
                  await new Promise<void>((resolve) => {
                    setTimeout(resolve, 150)
                  })
                }
              }
              return { read: { text: "", bytes: [] as number[] }, matched: null, attempts }
            }
            const ordinary = await sgrClickControl()
            observed.ordinaryControl = ordinary.read
            observed.ordinaryAttempts = ordinary.attempts
            const ordinaryX = Number(ordinary.matched?.[1])
            const ordinaryY = Number(ordinary.matched?.[2])
            if (!ordinary.matched || ordinaryX < 1 || ordinaryX > 95 || ordinaryY < 1 || ordinaryY > 223) {
              return invalidInteraction(
                "UTF8 mouse ordinary-position SGR press/release control did not prove coordinates within columns 1 through 95",
                observed,
              )
            }
            // GitHub's Mac screen is 1024 wide, so 1300 lies off it. The ordinary click says which column stands at
            // 400, and the measured cells lead from there to column 96, the first that the two encodings write apart.
            const textWidth = ctx.captureGeometry?.geometry?.textWidth
            const far = {
              x: textWidth ? Math.round(400 + (96.25 - ordinaryX) * (textWidth / before.cols)) : 1300,
              y: 120,
            }
            observed.far = far
            const click = (at?: { x: number; y: number }) =>
              injected(/^[\s\S]*a$/, 1000, async () => {
                await input.injectClick(1, at)
                await input.injectKey("a")
              })
            const sensitive = await sgrClickControl(far)
            const control = sensitive.read
            observed.control = control
            observed.controlAttempts = sensitive.attempts
            const sgr = sensitive.matched
            const x = Number(sgr?.[1])
            const y = Number(sgr?.[2])
            if (!sgr || x <= 95 || x > 223 || y < 1 || y > 223) {
              return invalidInteraction(
                "UTF8 mouse SGR press/release control did not prove a sensitive same-position click after the ordinary click arrived",
                observed,
              )
            }
            ctx.write("\x1b[?1006l\x1b[?1005h")
            const enabled = await click(far)
            ctx.write("\x1b[?1005l")
            const reset = await click(far)
            const same = (actual: number[], expected: number[]) =>
              actual.length === expected.length && actual.every((byte, i) => byte === expected[i])
            const encoded = (utf8: boolean, [col, row] = [x, y]) => {
              const coords = utf8
                ? [...new TextEncoder().encode(String.fromCharCode(col + 32, row + 32))]
                : [col + 32, row + 32]
              return [27, 91, 77, 32, ...coords, 27, 91, 77, 35, ...coords, 97]
            }
            // The classic Windows console sends the old form only up to column 95 and is silent past it. A click at the
            // ordinary spot then has to show that clicks are still reported, in the old form.
            const resetNear = same(reset.bytes, [97]) ? await click() : undefined
            ctx.write("\x1b[?1000l")
            const trackingReset = await click(far)
            Object.assign(observed, { enabled, reset, ...(resetNear && { resetNear }), trackingReset })
            const oldFormStopsBefore =
              resetNear !== undefined && same(resetNear.bytes, encoded(false, [ordinaryX, ordinaryY]))
            const expected =
              "same-position UTF8 bytes only with 1005 set, legacy bytes with it reset, and a key without tracking"
            // A terminal that reports this very click in SGR form and says nothing under 1005 or with it off (Warp).
            const silent = [enabled, reset, trackingReset].every((read) => same(read.bytes, [97]))
            if (silent && !ctx.insideMultiplexer) {
              return unsupportedInteraction("utf8-mouse-1005", expected, observed)
            }
            // Zellij 0.46.1 writes UTF-8 without any form as well, so "off" can't tell. Then 1005 has to replace the SGR
            // form, and a made-up mode in its place has to leave that alone (@cpo/term 7522f0bd). SGR both times stays
            // open: a program may know 1005 and still prefer SGR while both are on.
            if ([enabled, reset].every((read) => same(read.bytes, encoded(true))) && same(trackingReset.bytes, [97])) {
              ctx.write("\x1b[?1000h\x1b[?1006h")
              const sgrForm = await click(far)
              ctx.write("\x1b[?9999h")
              const madeUp = await click(far)
              ctx.write("\x1b[?1005h")
              const replaced = await click(far)
              ctx.write("\x1b[?9999l\x1b[?1000l\x1b[?1005l\x1b[?1006l")
              Object.assign(observed, { sgrForm, madeUp, replaced })
              const isSgr = (read: typeof sgrForm) => read.text === `\x1b[<0;${x};${y}M\x1b[<0;${x};${y}ma`
              if (isSgr(sgrForm) && isSgr(madeUp) && same(replaced.bytes, encoded(true))) {
                const replaces =
                  "SGR form until 1005 is switched on, UTF-8 form after; a made-up mode leaves the SGR form"
                return interactionResult("utf8-mouse-1005", replaces, observed)
              }
              return notTestedResult(
                "Open: the same UTF-8 form came with mode 1005 on and off, and switching it on didn't clearly replace the SGR form",
                observed,
              )
            }
            if (!same(trackingReset.bytes, [97]) || !(oldFormStopsBefore || same(reset.bytes, encoded(false)))) {
              return invalidInteraction("UTF8 mouse reset coordinate/key or tracking-reset control failed", observed)
            }
            if (same(enabled.bytes, encoded(true))) return interactionResult("utf8-mouse-1005", expected, observed)
            if (same(enabled.bytes, encoded(false))) {
              return unsupportedInteraction("utf8-mouse-1005", expected, observed)
            }
            return invalidInteraction(
              "UTF8 mouse enabled/reset encoding pair is neither UTF8/legacy nor legacy/legacy",
              observed,
            )
          })
        }
      }
    }
  } finally {
    ctx.write("\x1b[?1000l\x1b[?1005l\x1b[?1006l")
    if (original) {
      if (sideBarHidden) await input.toggleSideBar?.()
      await resizeWindow(original.width, original.height)
      const restoration = await poll((reading) => reading.cols === before.cols && reading.rows === before.rows)
      observed.restoration = restoration
      restored = restoration.matched
    }
  }
  if (!restored) return invalidInteraction("UTF8 mouse original-size restoration failed", observed)
  return { ...result, response: JSON.stringify(observed) }
}

export async function mouseTracking1000(ctx: TermProbeSource): Promise<ProbeCallbackResult> {
  const { input, readInput } = ctx
  if (!input || !readInput) {
    return methodUnavailable("Mouse tracking effect needs owned click injection and input readback")
  }
  const readClick = async () => (await clickThenKey(input, readInput))?.[0]
  const hasClick = (bytes: string | undefined) =>
    (bytes?.match(new RegExp(X10_OR_SGR_MOUSE.source, "g")) ?? []).some((report) =>
      isX10Mouse(report) ? report.charCodeAt(3) === 32 : sgrMouseButton(report) === 0 && report.endsWith("M"),
    )
  return withMouseModes(ctx, async () => {
    ctx.write("\x1b[?1002l\x1b[?1003l\x1b[?1000l")
    const reset = await readClick()
    ctx.write("\x1b[?1000h")
    const set = await readClick()
    ctx.write("\x1b[?1000l")
    const resetAgain = await readClick()
    const observed: Record<string, unknown> = { reset, set, resetAgain }
    if (!reset || !set || !resetAgain) {
      return {
        ...methodUnavailable("Mouse tracking effect needs plain-a delivery in every arm"),
        response: JSON.stringify(observed),
      }
    }
    if (X10_OR_SGR_MOUSE.test(reset) || X10_OR_SGR_MOUSE.test(resetAgain)) {
      return {
        ...methodUnavailable("Mouse tracking reset arm emitted a report, so the set/reset contrast is unqualified"),
        response: JSON.stringify(observed),
      }
    }
    const expected =
      "left-click reports only with 1000 set, plain a in every arm, and independent click delivery for a negative"
    if (hasClick(set)) return interactionResult("mouse-tracking-1000", expected, observed)
    // An absent target report is negative only when another tracking mode
    // demonstrates the same owned click path in this callback.
    ctx.write("\x1b[?1003h")
    let control: string | undefined
    try {
      control = await readClick()
    } finally {
      ctx.write("\x1b[?1003l")
    }
    observed.control = control
    if (!hasClick(control)) {
      return {
        ...methodUnavailable("Mouse tracking negative lacks an independent 1003 left-click delivery control"),
        response: JSON.stringify(observed),
      }
    }
    return unsupportedInteraction("mouse-tracking-1000", expected, observed)
  })
}

export async function sgrMouse1006(ctx: TermProbeSource): Promise<ProbeCallbackResult> {
  const { input, readInput } = ctx
  if (!input || !readInput) return methodUnavailable("SGR mouse effect needs owned click injection and input readback")
  const untilKey = new RegExp(`^(?:${X10_OR_SGR_MOUSE.source})*a$`)
  // The 1002/1003 resets go BEFORE 1000 is set, as allMotion1003 does (#33058): Screen keeps one mouse mode,
  // so resetting 1002 after 1000h switched click reports off and every arm read a bare "a".
  ctx.write("\x1b[?1002l\x1b[?1003l")
  return withMouseModes(ctx, async () => {
    const readClick = async (enabled: boolean) => {
      ctx.write(`\x1b[?1006${enabled ? "h" : "l"}`)
      return (
        await readInput(untilKey, 1000, async () => {
          await input.injectClick(1)
          await input.injectKey("a")
        })
      )?.[0]
    }
    const reset = await readClick(false)
    const set = await readClick(true)
    const resetAgain = await readClick(false)
    const observed = { reset, set, resetAgain }
    const response = JSON.stringify(observed)
    const [offReports, onReports, restoredReports] = [reset, set, resetAgain].map((bytes) =>
      bytes?.match(new RegExp(X10_OR_SGR_MOUSE.source, "g")),
    )
    const expected = "X10 click reports with 1006 reset, SGR with it set, then X10 again; plain a in every arm"
    // Warp reports a click only in SGR form: nothing with 1006 off, SGR with it on, nothing once it is off again.
    if (reset === "a" && resetAgain === "a" && onReports?.length && onReports.every((one) => SGR_MOUSE.test(one))) {
      return ctx.insideMultiplexer
        ? { ...methodUnavailable("Inside a multiplexer a click without a report decides nothing"), response }
        : interactionResult("sgr-mouse-1006", "SGR click reports only with 1006 set; plain a in every arm", observed)
    }
    if (!offReports?.length || !onReports?.length || !restoredReports?.length) {
      return { ...methodUnavailable("SGR mouse effect needs click reports followed by plain a in every arm"), response }
    }
    if (!offReports.every(isX10Mouse) || !restoredReports.every(isX10Mouse)) {
      return {
        ...methodUnavailable("SGR mouse reset arms did not restore X10 encoding, so the contrast is unqualified"),
        response,
      }
    }
    return onReports.every((report) => SGR_MOUSE.test(report))
      ? interactionResult("sgr-mouse-1006", expected, observed)
      : unsupportedInteraction("sgr-mouse-1006", expected, observed)
  })
}

export async function allMotion1003(ctx: TermProbeSource): Promise<ProbeCallbackResult> {
  if (ctx.backendName === "warp") return warpDualScreenMouse(ctx, "move")
  const { input, readInput } = ctx
  const injectMove = input?.injectMove
  if (!input || !readInput || !injectMove) {
    return methodUnavailable("All-motion effect needs owned buttonless movement and input readback")
  }
  const geometry = ctx.captureGeometry?.geometry
  if (
    !geometry ||
    !validSize(geometry.cellWidth, 1) ||
    !validSize(geometry.cellHeight, 1) ||
    !validSize(geometry.textWidth, 3 * geometry.cellWidth) ||
    !validSize(geometry.textHeight, geometry.cellHeight)
  ) {
    return replyFailure("All-motion effect needs measured window geometry with room for two different cells")
  }
  const y = Math.floor(geometry.textHeight / 2)
  const points = [
    Math.floor(geometry.textWidth / 2 - geometry.cellWidth),
    Math.floor(geometry.textWidth / 2 + geometry.cellWidth),
  ]
  const untilKey = new RegExp(`^(?:${SGR_MOUSE.source})*a$`)
  const read = async (inject: () => Promise<void>) =>
    (
      await readInput(untilKey, 1000, async () => {
        await inject()
        await input.injectKey("a")
      })
    )?.[0]
  ctx.write("\x1b[?1002l\x1b[?1003l")
  try {
    const control = await withMouseModes(ctx, () => read(() => input.injectClick(1)))
    if (!control || !SGR_MOUSE.test(control)) {
      return methodUnavailable("All-motion click control did not read a 1000 mouse report followed by injected plain a")
    }
    ctx.write("\x1b[?1006h")
    const readMotion = async (enabled: boolean) => {
      ctx.write(`\x1b[?1003${enabled ? "h" : "l"}`)
      return read(async () => {
        for (const x of points) await injectMove(x, y)
      })
    }
    const readDrag = async (): Promise<{ reports?: string | undefined; error?: string }> => {
      const { injectDrag } = input
      if (!injectDrag) return { error: "this run cannot move the pointer with a button held" }
      ctx.write("\x1b[?1002h")
      try {
        return { reports: await read(() => injectDrag(1)) }
      } catch (error) {
        return { error: String(error) }
      }
    }
    const reset = await readMotion(false)
    const set = await readMotion(true)
    const resetAgain = await readMotion(false)
    const observed = { control, points, y, reset, set, resetAgain }
    const response = JSON.stringify(observed)
    if (!reset || !set || !resetAgain) {
      return {
        ...methodUnavailable("All-motion effect did not read the ending plain-a delivery control in every arm"),
        response,
      }
    }
    if (SGR_MOUSE.test(reset) || SGR_MOUSE.test(resetAgain)) {
      return {
        ...methodUnavailable("All-motion reset arm emitted a mouse report, so the set/reset contrast is unqualified"),
        response,
      }
    }
    const reports = set.match(new RegExp(SGR_MOUSE.source, "g")) ?? []
    if (reports.some((report) => !isButtonEventMotion(report))) {
      return { ...methodUnavailable("Buttonless all-motion injection emitted a non-motion mouse report"), response }
    }
    const expected =
      "buttonless movement reports only with 1003 set, after a measured 1000 click and with plain-a delivery in every arm"
    if (reports.length) return interactionResult("all-motion-1003", expected, observed)
    // Silence is a No only when this row has seen the pointer move: a click proves the button, not the movement.
    // Mode 1002 reports movement while a button is held (#34529, one rule on every system).
    const drag = await readDrag()
    const withDrag = { ...observed, drag }
    if (!drag.reports?.match(new RegExp(SGR_MOUSE.source, "g"))?.some(isButtonEventMotion)) {
      return {
        ...methodUnavailable("No movement was reported with 1003 set, and none with a button held under 1002 either"),
        response: JSON.stringify(withDrag),
      }
    }
    return unsupportedInteraction("all-motion-1003", `${expected}; a drag under 1002 reports movement`, withDrag)
  } finally {
    ctx.write("\x1b[?1000l\x1b[?1002l\x1b[?1003l\x1b[?1006l")
  }
}

const altScrollMode = headlessDecrpmArm(1007, "altScroll", { requireReadback: true })
export function libraryAltScroll1007(ctx: LibProbeSource): ProbeCallbackResult {
  const stored = altScrollMode(ctx)
  if (reportsDecidedOutcome(stored) || !ctx.encodeMouse || !ctx.capabilities.extensions.has("mouse-encoding"))
    return stored
  const encode = ctx.encodeMouse.bind(ctx)
  const wheel = () => {
    const bytes = encode({ x: 4, y: 2, button: "wheelUp", action: "press" })
    return bytes === null ? null : String.fromCharCode(...bytes)
  }
  const cell = () => ctx.getCell(activeScreenRow(ctx, 0), 0).char
  const mouseOff = "\x1b[?1000l\x1b[?1006l"
  ctx.feed("\x1b[HM")
  const main = cell()
  let trial
  try {
    ctx.feed(ALT_SCREEN_SET + ALT_SCROLL_RESET)
    const entered = cell()
    ctx.feed("\x1b[HA")
    const alternate = cell()
    ctx.feed("\x1b[?1000h\x1b[?1006h")
    const control = wheel()
    ctx.feed(mouseOff)
    const reset = wheel()
    ctx.feed(ALT_SCROLL_SET)
    const set = wheel()
    ctx.feed(ALT_SCROLL_RESET)
    const again = wheel()
    trial = { entered, alternate, control, reset, set, again }
  } finally {
    ctx.feed(mouseOff + ALT_SCROLL_RESET + ALT_SCREEN_RESET)
  }
  const restored = cell()
  const observed = { main, ...trial, restored, mode: stored.response }
  const { control, reset, set, again } = trial
  if (control !== "\x1b[<64;5;3M") return notTestedResult("The wheel control did not report row 3, column 5", observed)
  const identity = ctx.runtimeIdentity
  const quiet = reset === null && set === null && again === null
  if (main !== "M" || trial.alternate !== "A" || restored !== "M") {
    return notTestedResult("The alternate screen did not preserve the main screen marker", observed)
  }
  const expected = "The wheel sends up arrows only when mode 1007 is on in the alternate screen"
  if (set && /^(?:\x1b\[A|\x1bOA)+$/.test(set)) {
    if (!reset && !again) return interactionResult("alt-scroll-1007:4", expected, observed)
    if (reset === set && again === set) return unsupportedInteraction("alt-scroll-1007:4", expected, observed)
  }
  // A mouse-report encoder cannot exercise the app's wheel handler. Require the control, both buffers
  // and all three calls above before attributing that boundary to a reviewed library.
  if (quiet && trial.entered !== "M") {
    if (
      ctx.backendName === "xterm" &&
      identity?.engineVersion === "6.0.0" &&
      auditedAdapterSources(identity, "xtermjsR0151")
    )
      return declaredUntestableResult(
        "The headless xterm.js package sends mouse reports. With tracking off the app handles the wheel and would have to send arrow keys.",
        observed,
      )
    if (ctx.backendName === "kitty" && identity?.engineVersion === "0.51.1" && auditedKittyIdentity(identity))
      return declaredUntestableResult(
        "Kitty’s screen library sends mouse reports. The app handles the wheel when mouse tracking is off.",
        observed,
      )
  }
  return notTestedResult("The wheel did not show a repeatable switch to up arrows", observed)
}

const ALT_SCROLL_NOTCHES = 5

/** Pictures of twelve cells in the third row, or undefined where this run can't take any. */
async function linePictures(ctx: TermProbeSource, id: string) {
  const read = collectorRegionRead(ctx)
  if (!read || ctx.captureKind === "text-cells") return undefined
  const region = { top: 3, left: 1, bottom: 3, right: 12 }
  const measured = await captureRegionGeometry(ctx, id, { region, sentinel: { row: 1, col: 1 }, cursorRow: 2 }, true)
  if ("pass" in measured) return undefined
  return async (label: string, otherBackground?: readonly [number, number, number]) =>
    (
      await read({
        role: "control",
        label: `${id}: ${label}`,
        region,
        ...(otherBackground && { otherBackground }),
        ...(measured.geometry && { pixelGeometry: measured.geometry }),
      })
    ).regionDigest
}

const BACKGROUND_QUERY = "\x1b]11;?\x07"
const BACKGROUND_REPLY = /\x1b\]11;rgb:([0-9a-f]{1,4}\/[0-9a-f]{1,4}\/[0-9a-f]{1,4})(?:\x07|\x1b\\)/i

/** The color stack in a multiplexer whose outer log is read: does a background set after the push stay after the pop? */
export async function muxColorStack(ctx: TermProbeSource, operation: "push" | "pop"): Promise<ProbeCallbackResult> {
  const id = operation === "push" ? "modes.xtpushcolors" : "modes.xtpopcolors"
  const background = async () => (await ctx.queryWithSentinelOutcome(BACKGROUND_QUERY, BACKGROUND_REPLY)).match?.[1]
  const start = await background()
  const picture = start === undefined ? undefined : await linePictures(ctx, id)
  let seen: { start?: string; pictures?: object; answer?: string; afterPop?: string } = {
    ...(start !== undefined && { start }),
  }
  if (start !== undefined && picture) {
    const set = (color: string) => ctx.write(`\x1b]11;rgb:${color}\x07`)
    const [other, rgb] = /^1010\/2a2a\/4343$/i.test(start)
      ? (["4343/1010/2a2a", [0x43, 0x10, 0x2a]] as const)
      : (["1010/2a2a/4343", [0x10, 0x2a, 0x43]] as const)
    ctx.write("\x1b[0m\x1b[2J\x1b[1;1H")
    beginCaptureLifecycle(ctx)
    try {
      const plain = await picture("starting background")
      set(other)
      const colored = await picture("another background", rgb)
      set(start)
      const back = await picture("starting background again")
      ctx.write(MUX_COLOR_STACK_ROWS.push.write)
      set(other)
      ctx.write(MUX_COLOR_STACK_ROWS.pop.write)
      // The answer comes after the pop, so the picture can't be from before it.
      const answer = await background()
      const popped = await picture("push, another background, pop", rgb)
      const works = plain !== undefined && colored !== plain && back === plain
      seen = {
        start,
        pictures: { plain, colored, back, popped },
        ...(answer !== undefined && { answer }),
        afterPop: !works
          ? "the background didn't follow OSC 11"
          : popped === colored && answer?.toLowerCase() === other
            ? "the color stays"
            : popped === plain
              ? "the first color is back"
              : "the picture and the answer don't agree",
      }
    } finally {
      set(start)
    }
  }
  const row = MUX_COLOR_STACK_ROWS[operation]
  writeMuxOuterRow(ctx, row.write)
  return waitingForOuterLog(row, seen)
}

/**
 * Whether this terminal changes to the alternate screen and back, by picture, for one that does not answer the mode 1049
 * question (Terminal.app). Text on the main screen must go away with the switch and come back the same. Called and left
 * on the alternate screen.
 */
async function alternateScreenByPicture(ctx: TermProbeSource, id: string, inMultiplexer = false) {
  if (ctx.insideMultiplexer && !inMultiplexer) return undefined
  ctx.write(ALT_SCREEN_RESET)
  try {
    const picture = await linePictures(ctx, id)
    if (!picture) return undefined
    ctx.write("\x1b[0m\x1b[2J\x1b[3;1HMAIN SCREEN\x1b[1;1H")
    beginCaptureLifecycle(ctx)
    const main = await picture("main screen")
    ctx.write(ALT_SCREEN_SET)
    const alternate = await picture("alternate screen")
    ctx.write(ALT_SCREEN_RESET)
    const restored = await picture("main screen again")
    return {
      main,
      alternate,
      restored,
      switches: main !== undefined && alternate !== undefined && alternate !== main && restored === main,
    }
  } finally {
    ctx.write(ALT_SCREEN_SET)
  }
}

export async function altScroll1007(ctx: TermProbeSource): Promise<ProbeCallbackResult> {
  const input = ctx.input
  const readInput = ctx.readInput
  if (!input || !readInput) {
    return skippedDecModeFallback(ctx, 1007, "alt-scroll effect needs owned wheel injection and input readback")
  }
  const untilKey = new RegExp(`^(?:${ALT_SCROLL_OR_SGR.source})*a$`)
  const wheel = async (notches = 1) =>
    (
      await readInput(untilKey, 1000 + (notches - 1) * 250, async () => {
        for (let notch = 0; notch < notches; notch++) await input.injectClick(4)
        await input.injectKey("a")
      })
    )?.[0]
  const arms = async (notches?: number) => {
    const reset = await wheel(notches)
    ctx.write(ALT_SCROLL_SET)
    const set = await wheel(notches)
    ctx.write(ALT_SCROLL_RESET)
    return { reset, set, again: await wheel(notches) }
  }
  ctx.write(ALT_SCREEN_SET + ALT_SCROLL_RESET)
  let left = false
  try {
    // One notch may be less than a line. It then sends nothing whatever the mode says, and the rest adds to the next.
    const first = await withMouseModes(ctx, () => wheel())
    const partial = first === "a"
    const control = partial ? await withMouseModes(ctx, () => wheel(ALT_SCROLL_NOTCHES)) : first
    const one = partial ? undefined : await arms()
    const quiet = one !== undefined && Object.values(one).every((read) => read === "a")
    const more =
      one && !(quiet && control !== undefined)
        ? one
        : { notches: ALT_SCROLL_NOTCHES, ...(await arms(ALT_SCROLL_NOTCHES)) }
    const { reset, set, again } = more
    const observed = { control, ...more }
    if (!control || !/^(?:\x1b\[<64;\d+;\d+M)+a$/.test(control)) {
      return notTestedResult(
        "The wheel-up control did not reach the pane as mouse reports followed by plain a",
        observed,
      )
    }
    if (reset === undefined || set === undefined || again === undefined) {
      return notTestedResult("An arm missed its ending plain-a control", observed)
    }
    const expected = "Wheel-up emits CSI A or SS3 A only after DECSET 1007 on the alternate screen"
    const arrows = (one: string | undefined) => one !== undefined && /^(?:\x1b\[A|\x1bOA)+a$/.test(one)
    // The mode changes what the wheel sends: quiet with it off, arrows with it on, quiet once it is off again.
    if (arrows(set) && reset === "a" && again === "a") {
      return interactionResult("alt-scroll-1007:4", expected, observed)
    }
    // The same arrows with the mode off, on and off again: 1007 changes nothing. Not inside a multiplexer, where an
    // outer program may make the arrows (Screen inside Kitty).
    // Where notches add up to lines, their number differs from arm to arm while the key stays the same.
    const sent = (read: string) => (partial ? read.replace(/(\x1b\[A|\x1bOA)\1*/, "$1") : read)
    if (sent(reset) === sent(set) && sent(set) === sent(again) && arrows(set) && !ctx.insideMultiplexer) {
      return unsupportedInteraction("alt-scroll-1007:4", expected, observed)
    }
    // Inside a multiplexer the log of the terminal around it decides: with mouse reports on there and no 1007 passed on,
    // that terminal sent reports, and the arrows are the multiplexer's own (@cpo/term 7522f0bd).
    if (sent(reset) === sent(set) && sent(set) === sent(again) && arrows(set) && ctx.outerCommandLog === true) {
      const pictures = await alternateScreenByPicture(ctx, "modes.alt-scroll-1007", true)
      // #34529 Piece 50 step 2 (@cpo/term): GNU Screen as delivered has no second screen, so all three pictures
      // are present and equal; for Screen only, proceed to the outer log when that holds.
      const screenSingleScreen =
        ctx.mux === "screen" &&
        pictures !== undefined &&
        pictures.main !== undefined &&
        pictures.alternate !== undefined &&
        pictures.restored !== undefined &&
        pictures.alternate === pictures.main &&
        pictures.restored === pictures.main
      const seen = {
        ...observed,
        ...(pictures && { pictures }),
        ...(screenSingleScreen && { screenSingleScreen: true }),
      }
      if (!pictures?.switches && !screenSingleScreen) {
        return notTestedResult("The run could not verify that the wheel stimulus ran in the alternate screen", seen)
      }
      // The two controls belong on the main screen: leaving the alternate one could take them away undrawn.
      ctx.write(ALT_SCROLL_RESET + ALT_SCREEN_RESET)
      left = true
      writeMuxOuterControls(ctx)
      return waitingForOuterLog(MUX_ALT_SCROLL_ROW, seen)
    }
    // The same quiet answer every time is what an alternate screen that is not on looks like: the mode question decides.
    if (reset === "a" && set === "a" && again === "a") {
      const alternate = await ctx.queryMode(1049)
      const pictures = alternate === "set" ? undefined : await alternateScreenByPicture(ctx, "modes.alt-scroll-1007")
      const seen = { ...observed, alternate, ...(pictures && { pictures }) }
      return alternate === "set" || pictures?.switches
        ? unsupportedInteraction("alt-scroll-1007:4", expected, seen)
        : notTestedResult("The run could not verify that the wheel stimulus ran in the alternate screen", seen)
    }
    return notTestedResult(
      "The wheel sent the same answer with mode 1007 off, on and off again in a form this test does not decide, or a different answer in one arm",
      observed,
    )
  } finally {
    if (!left) ctx.write(ALT_SCROLL_RESET + ALT_SCREEN_RESET)
  }
}

async function xtestKey(ctx: TermProbeSource): Promise<ProbeCallbackResult> {
  const input = ctx.input
  const readInput = ctx.readInput
  if (!input || !readInput) return xtestCoverage(undefined, inputMechanism(ctx))
  const control = await deliveryControl(
    () => input.injectKey("a"),
    readInput,
    PLAIN_A,
    "XTEST delivery control failed: plain a did not reach the app",
  )
  const { report, other } = await pressedKey(ctx, MODIFIED_KEY, () => input.injectKey("ctrl+e"))
  if (!report) throw noKeyReport("XTEST modified key", other)
  const observed = { control, report }
  const expected = "OS XTEST ctrl+e report after plain-a delivery control"
  return CTRL_E_ENCODING.test(report)
    ? interactionResult("xtest-key:ctrl+e", expected, observed)
    : unsupportedInteraction("xtest-key:ctrl+e", expected, observed)
}

/**
 * Library arm of input.xtest-key (#32308, @cto e4f1c5bd): the library's own key-event encoder, bound only under
 * "key-encoding", must encode plain a as "a" before its ctrl+e bytes are judged by the terminal arm's criterion.
 */
function xtestKeyLib(encodeKey: NonNullable<LibProbeSource["encodeKey"]>): ProbeCallbackResult {
  const decoder = new TextDecoder()
  const controlBytes = encodeKey({ key: "a" })
  const control = decoder.decode(controlBytes)
  if (control !== "a") {
    return notTestedResult("library key-event encoder delivery control: plain a did not encode as a", {
      control,
      controlBytes: [...controlBytes],
    })
  }
  const reportBytes = encodeKey({ key: "e", ctrl: true })
  const report = decoder.decode(reportBytes)
  const observed = { control, controlBytes: [...controlBytes], report, reportBytes: [...reportBytes] }
  const expected = "library key-event encoder ctrl+e report after plain-a control"
  return CTRL_E_ENCODING.test(report)
    ? interactionResult("xtest-key:ctrl+e", expected, observed)
    : unsupportedInteraction("xtest-key:ctrl+e", expected, observed)
}

async function withMouseModes<T>(ctx: TermProbeSource, work: () => Promise<T>): Promise<T> {
  ctx.write(MOUSE_SET)
  try {
    return await work()
  } finally {
    ctx.write(MOUSE_RESET)
  }
}

function sgrMouseCoords(report: string): { x: number; y: number } | undefined {
  const match = /^\x1b\[<\d+;(\d+);(\d+)[Mm]/.exec(report)
  if (!match) return undefined
  return { x: Number(match[1]), y: Number(match[2]) }
}

/**
 * The 1-based cell's pixel span, counted from 0 (kitty) or from 1: a cell of width w at column c covers
 * (c-1)w..cw-1 from 0 and (c-1)w+1..cw from 1, so either origin's report lies in (c-1)w..cw (#38772).
 */
function pixelCoordsWithin(control: string, report: string, geometry: PixelGeometry): boolean {
  const cell = sgrMouseCoords(control)
  const pixel = sgrMouseCoords(report)
  return (
    cell !== undefined &&
    pixel !== undefined &&
    pixel.x >= (cell.x - 1) * geometry.cellWidth &&
    pixel.x <= cell.x * geometry.cellWidth &&
    pixel.y >= (cell.y - 1) * geometry.cellHeight &&
    pixel.y <= cell.y * geometry.cellHeight
  )
}

export function isUrxvtMouse(report: string): boolean {
  // urxvt's encoding adds 32 to the button code; a bare ESC[0;x;yM is a different encoding that happens to share
  // this shape (#45557, LIST-C input.urxvt-mouse).
  const match = URXVT_MOUSE.exec(report)
  return match !== null && Number(match[1]) >= 32
}

function isX10Mouse(report: string): boolean {
  return X10_MOUSE.test(report)
}

function sgrMouseButton(report: string): number | undefined {
  const match = /^\x1b\[<(\d+);\d+;\d+[Mm]/.exec(report)
  if (!match) return undefined
  return Number(match[1])
}

function isButtonEventMotion(report: string): boolean {
  const button = sgrMouseButton(report)
  return button !== undefined && (button & 32) !== 0
}

async function urxvtMouse(ctx: TermProbeSource): Promise<ProbeCallbackResult> {
  const input = ctx.input
  const readInput = ctx.readInput
  if (!input || !readInput) {
    return skippedDecModeFallback(ctx, 1015, "urxvt mouse effect needs owned click injection and input readback")
  }
  return withMouseModes(ctx, async () => {
    const control = await deliveryControl(
      () => input.injectClick(1),
      readInput,
      SGR_MOUSE,
      "XTEST delivery control failed: click under 1000+1006 did not reach the app",
    )
    ctx.write(URXVT_CLICK_SETUP)
    try {
      const clicked = await readInput(URXVT_X10_OR_SGR_MOUSE, 1000, () => input.injectClick(1))
      const report = clicked?.[0]
      const expected =
        "OS XTEST click report under 1015 as CSI btn;x;yM without < and with the 32 button offset, after a successful 1000+1006 delivery control"
      if (!report) {
        // The same click once more with a key behind it: the key alone says the click went unreported, not lost.
        const again = ctx.insideMultiplexer ? undefined : await clickThenKey(input, readInput)
        const read = again?.[0]
        if (read === "a") {
          const observed = { mode: "1015", control, report: null, read }
          return unsupportedInteraction("urxvt-mouse:1", expected, observed, after(URXVT_CLICK_SETUP, again))
        }
        throw new Error(
          "XTEST 1015 urxvt-mouse click did not reach the app after a successful 1000+1006 delivery control",
        )
      }
      const observed = { mode: "1015", control, report }
      const decided = after(URXVT_CLICK_SETUP, clicked)
      if (isUrxvtMouse(report)) {
        return interactionResult("urxvt-mouse:1", expected, observed, decided)
      }
      return unsupportedInteraction("urxvt-mouse:1", expected, observed, decided)
    } finally {
      ctx.write(URXVT_MOUSE_RESET)
    }
  })
}

async function x10Mouse(ctx: TermProbeSource): Promise<ProbeCallbackResult> {
  const input = ctx.input
  const readInput = ctx.readInput
  if (!input || !readInput) {
    return skippedDecModeFallback(ctx, 9, "X10 mouse effect needs owned click injection and input readback")
  }
  // #32582 (@cto d590724a): the control leaves 1000 and 1006 before mode 9 is set; with 1006 still on, a terminal
  // honouring 9 answers in SGR form.
  const control = await withMouseModes(ctx, () =>
    deliveryControl(
      () => input.injectClick(1),
      readInput,
      SGR_MOUSE,
      "XTEST delivery control failed: click under 1000+1006 did not reach the app",
    ),
  )
  ctx.write(X10_MOUSE_SET)
  try {
    const key = await clickThenKey(input, readInput)
    const read = key?.[0]
    const expected = "OS XTEST click report under 9 alone as CSI M plus three bytes after 1000+1006 delivery control"
    if (read === undefined) {
      return {
        ...methodUnavailable(KEY_AFTER_CLICK_MISSING),
        response: JSON.stringify({ mode: "9", control, read: null }),
      }
    }
    // A late release of the control click is in SGR form; it does not hide the report under mode 9.
    const reports = read.match(new RegExp(X10_OR_SGR_MOUSE.source, "g")) ?? []
    const report = reports.find(isX10Mouse) ?? reports[0] ?? null
    const observed = { mode: "9", control, read, report }
    // #32569 (@cto third-table ruling 2026-11-06): the delivery control passed, so a click with no report is
    // Unsupported. The key pressed after the click arrived, so the report is absent and not late (#44175 row 4).
    const decided = after(X10_MOUSE_SET, key)
    if (report === null) return unsupportedInteraction("x10-mouse:1", expected, observed, decided)
    if (isX10Mouse(report)) {
      return interactionResult("x10-mouse:1", expected, observed, decided)
    }
    return invalidInteraction(
      "input.x10-mouse: the click under mode 9 got an SGR report with 1000 and 1006 reset, which is neither the X10 report nor its absence",
      observed,
    )
  } finally {
    ctx.write(X10_MOUSE_RESET)
  }
}

const WARP_ALT_SCREEN_ONLY_NOTE = "Warp reports these moves only while a program uses the second screen."

/**
 * #34529 Piece 97: Warp's AltScreenElement reports 1002 drags and 1003 moves, whereas normal-screen BlockListElement
 * drops buttonless moves and traps LeftDrag inside is_terminal_selecting. Prove delivery on the second screen first,
 * clear any open selection on the normal screen, then measure 3 normal gestures and mode-off silence on both screens.
 */
async function warpDualScreenMouse(ctx: TermProbeSource, kind: "drag" | "move"): Promise<ProbeCallbackResult> {
  const { input, readInput } = ctx
  const mode = kind === "drag" ? "1002" : "1003"
  const injectDrag = input?.injectDrag
  const injectMove = input?.injectMove
  if (!input || !readInput || !injectDrag || (kind === "move" && !injectMove)) {
    return methodUnavailable(`Warp ${mode} dual-screen read needs owned drag, move, key injection and input readback`)
  }
  const geom = kind === "move" ? ctx.captureGeometry?.geometry : undefined
  if (
    kind === "move" &&
    (!geom ||
      !validSize(geom.cellWidth, 1) ||
      !validSize(geom.cellHeight, 1) ||
      !validSize(geom.textWidth, 3 * geom.cellWidth) ||
      !validSize(geom.textHeight, geom.cellHeight))
  ) {
    return replyFailure("All-motion effect needs measured window geometry with room for two different cells")
  }
  const moveY = geom ? Math.floor(geom.textHeight / 2) : 0
  const moveXs = geom
    ? [Math.floor(geom.textWidth / 2 - geom.cellWidth), Math.floor(geom.textWidth / 2 + geom.cellWidth)]
    : [0, 0]
  const querySize = async (): Promise<{ rows: number; cols: number } | null> => {
    const match = await ctx.query("\x1b[18t", /\x1b\[8;(\d+);(\d+)t/)
    if (!match) return null
    const rows = Number(match[1])
    const cols = Number(match[2])
    return Number.isInteger(rows) && rows > 0 && Number.isInteger(cols) && cols > 0 ? { rows, cols } : null
  }
  const record = {
    mode,
    ...(kind === "move" ? { points: moveXs, y: moveY } : {}),
    sizes: {
      before: null as { rows: number; cols: number } | null,
      alt: null as { rows: number; cols: number } | null,
      after: null as { rows: number; cols: number } | null,
    },
    altScreen: { on: [] as string[], off: "" },
    normalScreen: { clearingDrag: "", on: [] as string[], off: "" },
  }
  const open = (reason: string) => notTestedResult(`Open: ${reason}`, record)
  record.sizes.before = await querySize()
  if (!record.sizes.before) return open("window size question (CSI 18 t) unanswered before mouse test")
  let onAltScreen = false
  let fail: string | undefined
  const syncPos = async (where: string) => {
    if ((await ctx.queryCursorPosition()) !== null) return true
    fail ??= `position question unanswered ${where}`
    return false
  }
  // A report from a cell the screen doesn't have means that its own size answer is wrong, so nothing is decided by it.
  const capture = async (
    where: string,
    act: () => Promise<void>,
    size = record.sizes.before!,
  ): Promise<string | undefined> => {
    if (!(await syncPos(`before ${where}`))) return undefined
    const raw = ctx.readInjected
      ? await ctx.readInjected(/a$/, 2000, act).then((out) => (out.raw.endsWith("a") ? out.raw : undefined))
      : (await readInput(/[\s\S]*a$/, 2000, act))?.[0]
    if (raw === undefined) fail = `${where} did not end with key a`
    const cells = (raw?.match(new RegExp(SGR_MOUSE.source, "g")) ?? []).map(sgrMouseCoords)
    if (cells.some((cell) => cell && (cell.x < 1 || cell.x > size.cols || cell.y < 1 || cell.y > size.rows))) {
      fail ??= `${where} came from a cell outside the ${size.cols}x${size.rows} the screen gave as its size`
    }
    return raw
  }
  const dragAct = async () => {
    await injectDrag(1)
    await input.injectKey("a")
  }
  const gestureAct = (i: number) =>
    kind === "drag"
      ? dragAct
      : async () => {
          await injectMove!(moveXs[i % 2]!, moveY)
          await input.injectKey("a")
        }
  const modeOn = `\x1b[?1000l\x1b[?1002l\x1b[?1003l\x1b[?${mode}h\x1b[?1006h`
  const modeOff = `\x1b[?1000l\x1b[?1002l\x1b[?1003l\x1b[?1006l`

  try {
    ctx.write("\x1b[?1049h")
    onAltScreen = true
    if (await syncPos("after entering the second screen")) {
      const alt = (record.sizes.alt = await querySize())
      if (!alt) fail = "window size question (CSI 18 t) unanswered on the second screen"
      // Two points four cells apart must fit, as in the start-up check (proofPoints).
      else if (alt.cols < 5 || alt.rows < 5) fail = `the second screen gave ${alt.cols}x${alt.rows} as its size`
      else ctx.write(modeOn)
      for (let i = 0; i < 2 && !fail; i++) {
        record.altScreen.on.push((await capture(`second-screen gesture ${i + 1}`, gestureAct(i), alt!)) ?? "")
      }
      if (!fail) {
        ctx.write(modeOff)
        record.altScreen.off = (await capture("second-screen mode-off gesture", gestureAct(0), alt!)) ?? ""
      }
      ctx.write("\x1b[?1049l")
      onAltScreen = false
      if (!fail && (await syncPos("after leaving the second screen"))) {
        ctx.write(modeOn)
        record.normalScreen.clearingDrag = (await capture("normal-screen clearing drag", dragAct)) ?? ""
        for (let i = 0; i < 3 && !fail; i++) {
          record.normalScreen.on.push((await capture(`normal-screen gesture ${i + 1}`, gestureAct(i))) ?? "")
        }
        if (!fail) {
          ctx.write(modeOff)
          record.normalScreen.off = (await capture("normal-screen mode-off gesture", gestureAct(3))) ?? ""
        }
      }
    }
  } finally {
    // A failed write or a missing answer: nobody knows which screen the next test would draw on, so the run ends here.
    let failure: unknown
    const back = await (async () => {
      ctx.write(onAltScreen ? `${modeOff}\x1b[?1049l` : modeOff)
      return ctx.queryCursorPosition()
    })().catch((error: unknown) => ((failure = error), null))
    if (back === null) {
      throw restoreRefused(`Warp ${mode}: the way back to the normal screen wasn't confirmed, so the run stops`, failure)
    }
  }
  if (fail) return open(fail)
  record.sizes.after = await querySize()
  if (!record.sizes.after) return open("window size question (CSI 18 t) unanswered after mouse test")
  if (record.sizes.after.rows !== record.sizes.before.rows || record.sizes.after.cols !== record.sizes.before.cols) {
    return open("window size changed during mouse test")
  }
  if (record.altScreen.off !== "a" || record.normalScreen.off !== "a") {
    return open("mode-off gesture emitted bytes other than key a")
  }

  const sgrPattern = new RegExp(SGR_MOUSE.source, "g")
  const parseSgr = (raw: string): string[] | null => {
    if (!raw.endsWith("a")) return null
    const body = raw.slice(0, -1)
    const parts = body.match(sgrPattern) ?? []
    return parts.join("") === body ? parts : null
  }
  const inspect = (raw: string) => {
    const parts = parseSgr(raw)
    if (!parts) return null
    if (kind === "move") {
      if (parts.some((p) => !p.endsWith("M") || sgrMouseButton(p) !== 35)) return null
      return { moves: parts.length, end: parts.length > 0 ? sgrMouseCoords(parts[parts.length - 1]!) : undefined }
    }
    if (parts.length < 2) return null
    const [first, last] = [parts[0]!, parts[parts.length - 1]!]
    if (!first.endsWith("M") || sgrMouseButton(first) !== 0 || !last.endsWith("m") || sgrMouseButton(last) !== 0) {
      return null
    }
    const [from, to] = [sgrMouseCoords(first), sgrMouseCoords(last)]
    if (!from || !to || (from.x === to.x && from.y === to.y)) return null
    const middle = parts.slice(1, -1)
    if (middle.some((p) => !p.endsWith("M") || sgrMouseButton(p) !== 32)) return null
    return { moves: middle.length, end: to }
  }

  const alt = record.altScreen.on.map(inspect)
  if (alt.some((entry) => !entry || entry.moves < 1)) return open(`second-screen ${mode} control missed moves`)
  if (alt[0]!.end && alt[1]!.end && alt[0]!.end.x === alt[1]!.end.x && alt[0]!.end.y === alt[1]!.end.y) {
    return open(`second-screen ${mode} gestures did not reach two different cells`)
  }
  const normal = record.normalScreen.on.map(inspect)
  if (normal.some((entry) => !entry)) return open(`normal-screen ${mode} gesture did not arrive cleanly`)
  const expected =
    kind === "drag"
      ? "Warp reports button-held drags on both the normal screen and the second screen"
      : "Warp reports buttonless mouse moves on both the normal screen and the second screen"
  const action = kind === "drag" ? "button-event-mouse:warp-dual-screen" : "all-motion-1003:warp-dual-screen"
  if (normal.every((entry) => entry!.moves >= 1)) return interactionResult(action, expected, record)
  if (normal.every((entry) => entry!.moves === 0)) {
    const result = unsupportedInteraction(action, expected, record)
    return {
      ...result,
      note: WARP_ALT_SCREEN_ONLY_NOTE,
      observation: { ...result.observation, note: WARP_ALT_SCREEN_ONLY_NOTE },
    }
  }
  return open(`normal-screen ${mode} gestures disagreed on whether moves arrived`)
}

async function buttonEventMouse(ctx: TermProbeSource): Promise<ProbeCallbackResult> {
  if (ctx.backendName === "warp") return warpDualScreenMouse(ctx, "drag")
  const input = ctx.input
  const readInput = ctx.readInput
  if (!input || !readInput) {
    return skippedDecModeFallback(ctx, 1002, "button-event mouse effect needs owned drag injection and input readback")
  }
  const injectDrag = input.injectDrag
  if (!injectDrag) {
    return skippedDecModeFallback(
      ctx,
      1002,
      "button-event mouse effect needs owned drag injection and input readback",
      {
        xtestKind: "drag injection",
      },
    )
  }
  return withMouseModes(ctx, async () => {
    const control = await deliveryControl(
      () => input.injectClick(1),
      readInput,
      SGR_MOUSE,
      "XTEST delivery control failed: click under 1000+1006 did not reach the app",
    )
    ctx.write(BUTTON_EVENT_MOUSE_SET)
    try {
      const report = (await readInput(SGR_MOTION_OR_RELEASE, 1000, () => injectDrag(1)))?.[0]
      if (!report) {
        throw new Error(
          "XTEST 1002 button-event-mouse drag produced no SGR motion or release report after a successful 1000+1006 delivery control",
        )
      }
      const observed = { mode: "1002", control, report }
      const expected =
        "OS XTEST drag report under 1002 as SGR motion (Pb+32) before the release after 1000+1006 delivery control"
      if (report.endsWith("M") && isButtonEventMotion(report)) {
        return interactionResult("button-event-mouse:1", expected, observed)
      }
      const [from, to] = [sgrMouseCoords(control), sgrMouseCoords(report)]
      if (!from || !to || (from.x === to.x && from.y === to.y)) {
        return notTestedResult("The release came from the cell of the press, so the drag never moved", observed)
      }
      return unsupportedInteraction("button-event-mouse:1", expected, observed)
    } finally {
      ctx.write(BUTTON_EVENT_MOUSE_RESET)
    }
  })
}

async function pixelMouse(ctx: TermProbeSource): Promise<ProbeCallbackResult> {
  const input = ctx.input
  const readInput = ctx.readInput
  if (!input || !readInput) {
    return skippedDecModeFallback(ctx, 1016, "pixel mouse effect needs owned click injection and input readback")
  }
  return withMouseModes(ctx, async () => {
    const control = await deliveryControl(
      () => input.injectClick(1),
      readInput,
      SGR_MOUSE,
      "XTEST delivery control failed: click under 1000+1006 did not reach the app",
    )
    const cell = sgrMouseCoords(control)
    if (
      sgrMouseButton(control) !== 0 ||
      !cell ||
      !Number.isSafeInteger(cell.x) ||
      !Number.isSafeInteger(cell.y) ||
      cell.x < 1 ||
      cell.y < 1 ||
      cell.x > ctx.cols ||
      cell.y > ctx.rows
    ) {
      return notTestedResult("pixel-mouse delivery control is not a button-1 event in a valid screen cell", { control })
    }
    const queried = await queryPixelGeometry(ctx)
    // #32569 (@cto third-table ruling 2026-11-06): a terminal that refuses CSI 16 t and 14 t (Screen) is judged with
    // this run's calibrated raster geometry (#31742), the measurement region readback uses; the refusal is retained.
    const calibrated = "missing" in queried ? ctx.captureGeometry : undefined
    const measured = calibrated ?? queried
    if ("missing" in measured) {
      return notTestedResult(`no cell geometry: ${measured.missing}`, { control, geometry: measured })
    }
    ctx.write(PIXEL_MOUSE_SET)
    try {
      const read = await readInput(SGR_MOUSE, 1000, () => input.injectClick(1))
      const report = read?.[0]
      if (!report) {
        throw new Error(
          "XTEST 1016 pixel-mouse click did not reach the app after a successful 1000+1006 delivery control",
        )
      }
      const observed = {
        mode: "1016",
        control,
        report,
        geometry: measured.geometry,
        geometrySource: measured.source,
        ...(calibrated && "missing" in queried && { queryRefusal: queried.missing }),
      }
      if (sgrMouseButton(report) !== 0) {
        return notTestedResult("pixel-mouse target is not a button-1 event", observed)
      }
      const expected = "OS XTEST click report under 1016 with pixel coordinates after 1000+1006 delivery control"
      const decided = after(PIXEL_MOUSE_SET, read)
      if (pixelCoordsWithin(control, report, measured.geometry)) {
        return interactionResult("pixel-mouse:1", expected, observed, decided)
      }
      return unsupportedInteraction("pixel-mouse:1", expected, observed, decided)
    } finally {
      ctx.write(PIXEL_MOUSE_RESET)
    }
  })
}

async function xtestClick(ctx: TermProbeSource): Promise<ProbeCallbackResult> {
  const input = ctx.input
  const readInput = ctx.readInput
  if (!input || !readInput) return xtestCoverage(undefined, inputMechanism(ctx))
  return withMouseModes(ctx, async () => {
    const control = await deliveryControl(
      () => input.injectClick(1),
      readInput,
      SGR_MOUSE,
      "XTEST delivery control failed: click under 1000+1006 did not reach the app",
    )
    const report = (await readInput(SGR_MOUSE, 1000, () => input.injectClick(1)))?.[0]
    if (!report) {
      throw new Error("XTEST click did not reach the app after a successful 1000+1006 delivery control")
    }
    const expected = "OS XTEST button-1 report under 1000+1006 after same-run control click"
    const observed = {
      mode: "1000+1006",
      control,
      report,
    }
    return /^\x1b\[<0;\d+;\d+[Mm]$/.test(report)
      ? interactionResult("xtest-click:1", expected, observed)
      : unsupportedInteraction("xtest-click:1", expected, observed)
  })
}

/** More than this many notches without a report is a wheel that isn't reported. */
const WHEEL_NOTCHES = 12

async function xtestWheel(ctx: TermProbeSource): Promise<ProbeCallbackResult> {
  const input = ctx.input
  const readInput = ctx.readInput
  if (!input || !readInput) return xtestCoverage(undefined, inputMechanism(ctx))
  return withMouseModes(ctx, async () => {
    const control = await deliveryControl(
      () => input.injectClick(1),
      readInput,
      SGR_MOUSE,
      "XTEST delivery control failed: click under 1000+1006 did not reach the app",
    )
    // One notch may be less than a line: VS Code's terminal adds small steps up and reports once they make one.
    let report: string | undefined
    let notches = 0
    while (!report && notches < WHEEL_NOTCHES) {
      notches++
      report = (await readInput(SGR_MOUSE, notches === 1 ? 1000 : 250, () => input.injectClick(4)))?.[0]
    }
    if (!report) {
      throw new Error("XTEST wheel did not reach the app after a successful 1000+1006 delivery control")
    }
    const expected = "OS XTEST wheel-4 report under 1000+1006 after same-run control click"
    const observed = {
      mode: "1000+1006",
      control,
      report,
      ...(notches > 1 && { notches }),
    }
    return /^\x1b\[<64;\d+;\d+M$/.test(report)
      ? interactionResult("xtest-wheel:4", expected, observed)
      : unsupportedInteraction("xtest-wheel:4", expected, observed)
  })
}

/**
 * Kitty shell-integration click events: mark a prompt with click_events=1 and click inside it.
 * The same-run 1000+1006 delivery control proves the pointer is over the app and records the
 * click cell, so the marker is placed under that exact cell; mouse modes are then off, leaving
 * the click-events path as the only way a report can arrive. Kitty only treats a click as a
 * prompt click on the main linebuf at the current visible prompt (screen.c, mouse.c), so no
 * alternate screen is used and the cursor is left on the prompt; the written row is cleared
 * afterwards. The control click's release is drained and the target report must correlate with
 * the control's button and cell, so an arbitrary SGR report is never read as prompt support.
 */
async function kittyClickEvents(ctx: TermProbeSource): Promise<ProbeCallbackResult> {
  const input = ctx.input
  const readInput = ctx.readInput
  if (!input || !readInput) return xtestCoverage(undefined, inputMechanism(ctx))
  const control = await withMouseModes(ctx, () =>
    deliveryControl(
      () => input.injectClick(1),
      readInput,
      SGR_MOUSE,
      "OS click delivery control failed: click under 1000+1006 did not reach the app",
    ),
  )
  const point = sgrMouseCoords(control)
  if (!point) throw new Error(`click delivery control ${JSON.stringify(control)} carries no SGR cell coordinates`)
  // Attach the listener with a no-op inject so a release already in flight is consumed, not injected.
  await readInput(SGR_MOUSE_RELEASE, 300, async () => {})
  const expected =
    "Click inside a main-screen OSC 133 prompt marked click_events=1 reports SGR mouse while mouse modes are off"
  const observedBase = { marker: "OSC 133;A;click_events=1", control, pointer: point }
  try {
    // End any earlier prompt before checking that ordinary mouse reporting is off.
    ctx.write(`${KITTY_CLICK_END}\x1b[${point.y};1H\x1b[2K`)
    // #44175 row 4: both reads end on a key. The collector clicks only once the terminal has read what we wrote.
    const unmarked = (await clickThenKey(input, readInput, ANYTHING_THEN_KEY, KITTY_CLICK_INTERVAL_MS))?.[0]
    if (unmarked === undefined) {
      return {
        ...methodUnavailable(KEY_AFTER_CLICK_MISSING),
        response: JSON.stringify({ ...observedBase, unmarked: null }),
      }
    }
    const negativeControl = SGR_MOUSE_PRESS.exec(unmarked)?.[0] ?? null
    if (negativeControl !== null) {
      return {
        pass: false,
        response: JSON.stringify({ ...observedBase, unmarked, negativeControl, report: null }),
        observation: {
          outcome: "inconclusive",
          reason: "insufficient-evidence",
          assertionType: "input_bytes",
          note: "An unmarked click still emitted a mouse report with mouse modes off; prompt click support is not isolated",
        },
      }
    }
    // The marker spans the click cell on the click row and leaves the cursor at the prompt end.
    const pad = " ".repeat(Math.max(0, point.x - 2))
    const prompt = `\x1b[${point.y};1H${KITTY_CLICK_START}$ ${pad}`
    ctx.write(prompt)
    const key = await clickThenKey(input, readInput, ANYTHING_THEN_KEY, KITTY_CLICK_INTERVAL_MS)
    const read = key?.[0]
    if (read === undefined) {
      return {
        ...methodUnavailable(KEY_AFTER_CLICK_MISSING),
        response: JSON.stringify({ ...observedBase, unmarked, negativeControl, read: null }),
      }
    }
    const report = SGR_MOUSE_PRESS.exec(read)?.[0] ?? null
    const observed = { ...observedBase, unmarked, negativeControl, read, report }
    const decided = after(prompt, key)
    if (!report) return unsupportedInteraction("kitty-click-events:1", expected, observed, decided)
    const reported = sgrMouseCoords(report)
    if (sgrMouseButton(report) !== 0 || !reported || reported.x !== point.x || reported.y !== point.y) {
      return {
        pass: false,
        response: JSON.stringify(observed),
        observation: {
          outcome: "inconclusive",
          reason: "insufficient-evidence",
          assertionType: "input_bytes",
          note: "A click report arrived but did not correlate with the control click's button and cell",
        },
      }
    }
    return interactionResult("kitty-click-events:1", expected, observed)
  } finally {
    ctx.write(`${KITTY_CLICK_END}\x1b[${point.y};1H\x1b[2K\x1b[H`)
  }
}

function decodeMouseReport(bytes: Uint8Array | null): string | null {
  return bytes === null ? null : new TextDecoder().decode(bytes)
}

/** The private mode each mouse test turns on; a plain click and the wheel have no mode of their own. */
const MOUSE_MODE: Readonly<Partial<Record<string, number>>> = { pixel: 1016, urxvt: 1015, x10: 9, button: 1002 }

type LibraryMouseKind = "pixel" | "urxvt" | "x10" | "button" | "click" | "wheel"

/**
 * What a library does with a mouse mode (@cto 38ce2aac). Where it writes the report itself, the report decides. Where
 * the app writes it, the library's part is to keep the mode. "Unknown mode" is a no only without a report: Kitty calls
 * mode 1015 unknown and still writes clicks in urxvt's format.
 */
function mouseEncodingLib(ctx: LibProbeSource, kind: LibraryMouseKind): ProbeCallbackResult {
  // As shipped, a library without the extension has no encoder; the vt100 crate's would be ours.
  const appWrites = !ctx.capabilities.extensions.has("mouse-encoding") || ctx.backendName === "vt100-rust"
  const click = appWrites ? undefined : mouseReportLib(ctx, kind)
  if (click?.pass) return click
  const mode = MOUSE_MODE[kind]
  const answer = mode === undefined ? undefined : libraryModeAnswer(ctx, mode)
  if (!answer) return click ?? mouseReportLib(ctx, kind)
  if (click && answer.says === "keeps") return click
  const keeps = answer.says === "keeps"
  return parserStateResult(
    keeps,
    `mouse mode ${mode} kept by the library`,
    { ...answer.observed, ...(click?.response && { click: click.response }) },
    keeps
      ? `The library keeps mouse mode ${mode}: off, on and off again; the app sends the clicks`
      : `The library calls mouse mode ${mode} unknown, as it does the made-up mode 9999; it knows mode 1006`,
    undefined,
    answer.how,
  )
}

/** Library criteria measure the same event's report encoding; OS injection stays in the terminal arm. */
function mouseReportLib(ctx: LibProbeSource, kind: LibraryMouseKind): ProbeCallbackResult {
  if (!ctx.capabilities.extensions.has("mouse-encoding") || typeof ctx.encodeMouse !== "function") {
    return notTestedResult(
      ctx.backendName === "ghostty-native"
        ? "Open: our adapter for Ghostty's native library has no hook for sending mouse events yet."
        : `Open: our ${ctx.backendName} adapter has no hook for sending mouse events yet.`,
      {
        mouseEncoding: false,
      },
    )
  }
  const encodeMouse = ctx.encodeMouse.bind(ctx)
  const reset = "\x1b[?9;1000;1002;1003;1005;1006;1015;1016l"
  const tracking = kind === "x10" ? 9 : kind === "button" ? 1002 : 1000
  const encoding = kind === "x10" ? "" : `\x1b[?${kind === "pixel" ? 1016 : kind === "urxvt" ? 1015 : 1006}h`
  const event = {
    x: 4,
    y: 2,
    ...(kind === "pixel" ? { pixel: { x: 40, y: 24 } } : {}),
    button: kind === "wheel" ? "wheelUp" : "left",
    action: kind === "button" ? "move" : "press",
  } as const
  const expected =
    kind === "x10"
      ? "\x1b[M %#"
      : kind === "pixel"
        ? "\x1b[<0;41;25M"
        : kind === "urxvt"
          ? "\x1b[32;5;3M"
          : `\x1b[<${kind === "button" ? 32 : kind === "wheel" ? 64 : 0};5;3M`
  let held: LibMouseEvent | undefined
  let failed = false
  let primary: unknown
  const release = () => {
    if (!held) return null
    const pressed = held
    held = undefined
    return decodeMouseReport(encodeMouse({ ...pressed, action: "release" }))
  }
  const encode = (input: LibMouseEvent) => {
    if (input.button === "left" && input.action === "press") held = input
    return encodeMouse(input)
  }
  ctx.feed(reset)
  try {
    const negativeControl = decodeMouseReport(encode(event))
    if (negativeControl !== null) throw new Error("Mouse encoding emitted a report with tracking reset")
    if (release() !== null) throw new Error("Mouse encoding emitted a report with tracking reset")
    const setting = `\x1b[?${tracking}h${encoding}`
    ctx.feed(setting)
    const enabled = ctx.getMode("mouseTracking")
    if (enabled === null) {
      return notTestedResult(`adapter binding ${ctx.backendName}: mouseTracking unavailable`, { tracking: null })
    }
    if (kind === "button") encode({ ...event, x: 3, action: "press" })
    const bytes = encode(event)
    const report = decodeMouseReport(bytes)
    const decided = after(setting, bytes)
    const observed = { tracking: enabled, negativeControl, report }
    if ((kind === "pixel" || kind === "urxvt") && ctx.backendName === "vt100-rust") {
      // A former source-negative site: shared encoder bytes are instrument output, not engine evidence (#32246).
      return notTestedResult(NO_SAME_PATH_CONTROL, observed)
    }
    if (enabled && report === expected) return interactionResult(`mouse-encoding:${kind}`, expected, observed, decided)
    release()
    ctx.feed(reset)
    ctx.feed("\x1b[?1000h\x1b[?1006h")
    const controlTracking = ctx.getMode("mouseTracking")
    const controlReport = decodeMouseReport(encode({ x: 4, y: 2, button: "left", action: "press" }))
    release()
    ctx.feed(reset)
    const controlled = { ...observed, controlTracking, controlReport }
    if (controlTracking !== true || controlReport !== "\x1b[<0;5;3M") {
      return notTestedResult(NO_SAME_PATH_CONTROL, controlled)
    }
    return unsupportedInteraction(`mouse-encoding:${kind}`, expected, controlled, decided)
  } catch (error) {
    failed = true
    primary = error
    if (
      error instanceof Error &&
      (error.message.startsWith("mouse encoding unavailable:") ||
        // Termless packages/libvterm/src/backend.ts rejects pixel coordinates before native input.
        error.message === "libvterm mouse API has no native encoding for pixel coordinates")
    ) {
      // Named binding refusals reject the gesture before native button input is accepted.
      held = undefined
      return notTestedResult(
        kind === "pixel" &&
          ctx.backendName === "kitty" &&
          error.message === "mouse encoding unavailable: Kitty pixel-coordinate path is not bound"
          ? "Open: our Kitty adapter does not connect Kitty's function for mouse positions in pixels."
          : kind === "pixel" &&
              ctx.backendName === "wezterm" &&
              error.message === "mouse encoding unavailable: WezTerm pixel-coordinate path is not bound"
            ? "Open: our WezTerm adapter does not connect WezTerm's function for mouse positions in pixels."
            : `Open: our ${ctx.backendName} adapter cannot use the library's mouse-event encoder. [${error.message}; #31297]`,
        {
          mouseEncoding: true,
          unavailable: error.message,
        },
      )
    }
    throw error
  } finally {
    const failures: unknown[] = failed ? [primary] : []
    try {
      release()
    } catch (cleanup) {
      failures.push(cleanup)
    }
    try {
      ctx.feed(reset)
    } catch (cleanup) {
      failures.push(cleanup)
    }
    if (failures.length > 1) throw new AggregateError(failures, "Mouse encoding and cleanup failed")
    if (!failed && failures.length) throw failures[0]
  }
}

/**
 * @cto ce2d3969 K2 / @chief 4d98c1c0: adapters whose termless mouse-encoding path uses the shared
 * encodeMouseReport (no prompt or click_events state). Each engine carries its own verified citation
 * and review branch rather than inheriting another engine's classification:
 * - ghostty core parses OSC 133;A;click_events=1, while its WASM binding does not forward click_events
 *   and a headless library run has no pointer surface -> HEADLESS_OBSERVABLE_REVIEW (Untestable-only).
 * alacritty and vt100-rust, the former source-negative sites, return PROBE TODO with no same-path control (#32246).
 */
const SHARED_ENCODER_CLICK_EVENTS_LIMITS = new Map<
  string,
  {
    readonly branch: typeof HEADLESS_OBSERVABLE_REVIEW
    readonly limit: string
    readonly noObservable: string
  }
>([
  [
    "ghostty",
    {
      branch: HEADLESS_OBSERVABLE_REVIEW,
      limit:
        'Open: two things block this. Our test has no mouse pointer to click with, and the web build of Ghostty we test does not pass on the "click to move the cursor in a prompt" setting, though Ghostty\'s native library reads it.',
      noObservable:
        "WASM binding does not forward OSC 133 click_events and headless library context has no pointer surface",
    },
  ],
])

function kittyClickEventsLib(ctx: LibProbeSource): ProbeCallbackResult {
  const expected =
    "Click inside a main-screen OSC 133 prompt marked click_events=1 reports SGR mouse while mouse modes are off"
  // @cto routes-32 sections 3 and 4: both DEC engines list OSC 133 in their own report.
  if (ctx.backendName === "vt100" || ctx.backendName === "vt220") {
    const report = unhandledOscReportResult(
      ctx,
      KITTY_CLICK_START,
      notTestedResult(NO_SAME_PATH_CONTROL, { storedClickEvents: false }),
    )
    if (reportsDecidedOutcome(report)) return report
  }
  if (ctx.backendName === "kitty") {
    if (hasAuditedOscInterfaceAbsence(ctx, "host-effect-h4")) {
      return declaredUntestableResult(
        "Untestable: Kitty keeps click_events in its C screen state and handles the click in Window, which a library run does not have.",
        { backend: ctx.backendName, storedClickEvents: false },
      )
    }
    return notTestedResult(
      "Open: our test sends clicks through Kitty's mouse-event function, which never reaches the code that handles clicks in a shell prompt, so the test cannot click a prompt.",
      {
        storedClickEvents: false,
      },
    )
  }
  if (ctx.backendName === "ghostty-native") {
    // Its mouse encoder reads the mouse modes only, so its silence says nothing about click_events (#45888). Read in
    // Ghostty's source: Terminal.zig stores the option, Surface.zig, the app's window, sends the click.
    if (hasAuditedOscInterfaceAbsence(ctx, "ghostty-native-d2")) {
      return declaredUntestableResult(
        "Untestable: Ghostty's library stores click_events, but only Surface acts on a click, and Surface is the app.",
        { backend: ctx.backendName, storedClickEvents: true },
      )
    }
    return notTestedResult(NO_SAME_PATH_CONTROL, { storedClickEvents: true })
  }
  if (ctx.backendName === "vterm") {
    return notTestedResult(NO_SAME_PATH_CONTROL, { storedClickEvents: false })
  }
  if (ctx.backendName === "alacritty" || ctx.backendName === "vt100-rust") {
    return notTestedResult(NO_SAME_PATH_CONTROL, { storedClickEvents: false })
  }
  // Adapters whose termless mouse path uses the shared encodeMouseReport return before encodeMouse: PROBE TODO,
  // never a source-qualified review (#32246).
  const sharedEncoderClickEventsLimit = SHARED_ENCODER_CLICK_EVENTS_LIMITS.get(ctx.backendName)
  if (sharedEncoderClickEventsLimit) {
    if (hasAuditedOscInterfaceAbsence(ctx, "ghostty-web-d2")) {
      return declaredUntestableResult(
        "Untestable: the ghostty-web 0.4.0 WASM does not keep click_events, and Surface, which acts on a click, is not in it.",
        { backend: ctx.backendName, storedClickEvents: false },
      )
    }
    return notTestedResult(sharedEncoderClickEventsLimit.limit, { storedClickEvents: false })
  }
  if (!ctx.capabilities.extensions.has("mouse-encoding") || typeof ctx.encodeMouse !== "function") {
    return notTestedResult("Open: our adapter for this library has no declared way to send mouse events.", {
      mouseEncoding: false,
    })
  }
  const encodeMouse = ctx.encodeMouse
  const cell = { x: 4, y: 2 } as const
  const targetPoint = { x: cell.x + 1, y: cell.y + 1 }
  const nonPromptCell = { x: cell.x, y: cell.y + 1 } as const
  const csi = MOUSE_SET.slice(0, 2)
  ctx.feed(MOUSE_SET)
  let control: string | null = null
  let controlCompleted = false
  try {
    control = decodeMouseReport(encodeMouse({ x: cell.x, y: cell.y, button: "left", action: "press" }))
    if (control === null) {
      const observed = { marker: "OSC 133;A;click_events=1", control: null, pointer: targetPoint, report: null }
      return {
        pass: false,
        response: JSON.stringify(observed),
        observation: {
          outcome: "inconclusive",
          reason: "insufficient-evidence",
          assertionType: "input_bytes",
          note: "Library mouse encoding delivery control under 1000+1006 returned null",
        },
      }
    }
    const point = sgrMouseCoords(control)
    if (
      !point ||
      !SGR_MOUSE_PRESS.test(control) ||
      sgrMouseButton(control) !== 0 ||
      point.x !== targetPoint.x ||
      point.y !== targetPoint.y
    ) {
      throw new Error(`click delivery control ${JSON.stringify(control)} carries no SGR cell coordinates`)
    }
    encodeMouse({ x: cell.x, y: cell.y, button: "left", action: "release" })
    controlCompleted = true
  } finally {
    if (!controlCompleted) {
      ctx.feed(MOUSE_RESET)
    }
  }
  try {
    const observedBase = { marker: "OSC 133;A;click_events=1", control, pointer: targetPoint }
    const pad = " ".repeat(Math.max(0, targetPoint.x - 2))
    ctx.feed(`${csi}${String(targetPoint.y)};1H${KITTY_CLICK_START}$ ${pad}`)
    ctx.feed(MOUSE_RESET)
    const negativeControl = decodeMouseReport(
      encodeMouse({ x: nonPromptCell.x, y: nonPromptCell.y, button: "left", action: "press" }),
    )
    if (negativeControl !== null) {
      const observed = { ...observedBase, negativeControl, report: null }
      return {
        pass: false,
        response: JSON.stringify(observed),
        observation: {
          outcome: "inconclusive",
          reason: "insufficient-evidence",
          assertionType: "input_bytes",
          note: "Negative control outside the marked prompt still emitted a mouse report after 1000+1006 reset (mouse modes still active)",
        },
      }
    }
    const report = decodeMouseReport(encodeMouse({ x: cell.x, y: cell.y, button: "left", action: "press" }))
    const observed = { ...observedBase, negativeControl: null, report }
    if (report === null) return unsupportedInteraction("kitty-click-events:1", expected, observed)
    encodeMouse({ x: cell.x, y: cell.y, button: "left", action: "release" })
    const reported = sgrMouseCoords(report)
    if (
      !SGR_MOUSE_PRESS.test(report) ||
      sgrMouseButton(report) !== 0 ||
      !reported ||
      reported.x !== targetPoint.x ||
      reported.y !== targetPoint.y
    ) {
      return {
        pass: false,
        response: JSON.stringify(observed),
        observation: {
          outcome: "inconclusive",
          reason: "insufficient-evidence",
          assertionType: "input_bytes",
          note: "A click report arrived but did not correlate with the control click's button and cell",
        },
      }
    }
    return interactionResult("kitty-click-events:1", expected, observed)
  } finally {
    ctx.feed(`${KITTY_CLICK_END}${csi}${String(targetPoint.y)};1H${csi}2K${csi}H${MOUSE_RESET}`)
  }
}
