/**
 * Two readings a Windows terminal offers where a test alone finds nothing (#34529):
 *
 * - The classic console's parser writes a trace event for each sequence, "OK" when it handled it and "FAIL" when it had
 *   nothing to call. The run's collector traces only that console, on a machine that is thrown away afterwards.
 * - A window on Windows has one title and no icon name, so the title is all that OSC 0 and OSC 1 can set there.
 */
import { decidedOn } from "./deciding-calls.ts"
import { isDeclaredUntestable, notTestedResult, parserStateResult, replyFailure, reportsDecidedOutcome } from "./helpers.ts"
import { settledTitle } from "./title-settle.ts"
import type { ParserTraceReading, ProbeCallbackResult, ProbeDefinition, TermProbeSource } from "./types.ts"

/** Why the title is all there is to read, as Microsoft documents a window. It goes into the result's record. */
export const ONE_WINDOW_TITLE =
  "A window name is a text string that identifies a window for the user; a main window displays it in its title bar " +
  "(https://learn.microsoft.com/en-us/windows/win32/winmsg/about-windows#window-name)"

const LIFECYCLE = ["A", "B", "C", "D;0"]

/** The commands the console's trace can decide, without OSC's own start and end. A group row needs all of its own. */
export const TRACED_COMMANDS: Readonly<Record<string, readonly string[]>> = {
  "extensions.osc133-a": ["133;A"],
  "extensions.osc133-b": ["133;B"],
  "extensions.osc133-c": ["133;C"],
  "extensions.osc133-d": ["133;D;0"],
  "extensions.osc133-p": ["133;P"],
  "extensions.semantic-prompts": LIFECYCLE.map((mark) => `133;${mark}`),
  "extensions.osc633-a": ["633;A"],
  "extensions.osc633-b": ["633;B"],
  "extensions.osc633-c": ["633;C"],
  "extensions.osc633-d": ["633;D;0"],
  "extensions.osc633-e": ["633;E;ls -la;nonce123"],
  "extensions.osc633-p": ["633;P;Cwd=/tmp"],
  "extensions.osc-633-vscode": LIFECYCLE.map((mark) => `633;${mark}`),
  "extensions.osc7-cwd": ["7;file://localhost/terminfo-cwd"],
  "extensions.osc8": ["8;;https://example.com/terminfo-osc8"],
  "extensions.osc1-icon": ["1;terminfo-icon-name"],
  "extensions.osc22-pointer": ["22;pointer"],
  "extensions.osc52-read": ["52;c;?"],
  // Kitty OSC 5522 MIME-list query (base64 "."): asks only for available MIME types, writes nothing to the clipboard.
  "extensions.osc5522-clipboard": ["5522;type=read;Lg=="],
  "extensions.osc111-reset-bg": ["111"],
  // #34529 Piece 139: classic conhost drops bare-number OSCs (no `;`) in `_EventOscParam` (v1.18–v1.20)
  // before dispatch, leaving only a single `StateMachine_Sequence_OK` `"\\"` entry from `ESC \`.
  // Graded via the fixed 4-row bare-number rule (`CONHOST_BARE_OSC_COMMANDS`) against bare `OSC 7779` with `lost === 0`.
  "extensions.osc113-reset-pointer-fg": ["113"],
  "extensions.osc114-reset-pointer-bg": ["114"],
  "extensions.osc117-reset-highlight-bg": ["117"],
  "extensions.osc119-reset-highlight-fg": ["119"],
  "extensions.osc176-app-id": ["176;terminfo-test"],
  "extensions.osc440-audio": ["440;bell.wav"],
  "extensions.osc555-flash": ["555"],
  "extensions.osc666-termprop": ["666;test-prop=value"],
  "extensions.osc777-notify": ["777;notify;terminfo-title;terminfo-body"],
  "extensions.osc3008-context": ["3008;start=terminfo-probe;type=command"],
  "extensions.notifications": ["9;terminfo-notification"],
  "extensions.osc9-progress": ["9;4;0"],
  // #34529 Piece 133: Warp & classic conhost parser-log coverage for silent OSC queries.
  "extensions.osc17-highlight-bg": ["17;?"],
  "extensions.osc19-highlight-fg": ["19;?"],
  "extensions.osc21-kitty-color": ["21;foreground=?"],
  "extensions.osc99-kitty-notify": ["99;i=terminfo:p=?;"],
  "extensions.osc701-locale": ["701;?"],
  "extensions.osc7770-font-size": ["7770;?"],
  "extensions.osc7777-font-window-size": ["7777;?"],
  // #34529 Piece 129 C11 & C12: CSI commands traced via Warp / VS Code / Cursor parser debug logs.
  // Prefix "CSI " keeps CSI commands distinct from OSC commands (which are numeric-headed and tested with BEL + ESC \).
  "editing.decsace": ["CSI 2 * x"],
  "sgr.underline-color-reset": ["CSI 59 m"],
}

/** The macOS editor rows decided from VS Code's and Cursor's own parser log (#34529). */
export const EDITOR_LOG_TRACED_PROBES: readonly string[] = [
  "extensions.osc22-pointer",
  "extensions.osc176-app-id",
  "extensions.osc440-audio",
  "extensions.osc555-flash",
  "extensions.osc666-termprop",
  "extensions.osc777-notify",
  "extensions.osc3008-context",
  // #34529 Piece 129 C12: xterm.js logs Unknown CSI code for DECSACE (CSI 2 * x).
  "editing.decsace",
]

/**
 * The fixed 4 bare-number OSC commands graded on classic Windows conhost via the single-OK-backslash drop shape
 * against a made-up bare `OSC 7779` (#34529 Piece 139). Other bare-number commands (`111`, `555`) are excluded.
 */
export const CONHOST_BARE_OSC_COMMANDS: readonly string[] = ["113", "114", "117", "119"]

export const NOT_HANDLED = "The console itself reports this command as not handled."
export const BARE_NUMBER_IGNORED = "The console ignores this command, exactly as it ignores a made-up number."
export const EDITOR_LOG_NOT_HANDLED = "The editor's own log lists the command as unknown."
export const ITERM2_LOG_NOT_HANDLED = "iTerm2's own debug log lists the command as not supported."
export const WARP_LOG_SWITCH = "RUST_LOG=warp_terminal::model::ansi=debug"
export const WARP_LOG_NOT_HANDLED = `Warp's own debug log (${WARP_LOG_SWITCH}) lists the command as unhandled.`
export const WARP_SEMANTIC_PROMPTS_NOT_HANDLED = `Warp reads the marks for the prompt, but not the ones for a command's output. Read from Warp's own debug log (${WARP_LOG_SWITCH}).`
export const ALACRITTY_LOG_SWITCH = "-vv ALACRITTY_EXTRA_LOG_TARGETS=vte"
export const ALACRITTY_LOG_NOT_HANDLED = `Alacritty's own debug log (${ALACRITTY_LOG_SWITCH}) lists the command as unhandled.`

/**
 * The macOS Alacritty rows observed through Alacritty's own VTE debug log (`-vv` with
 * `ALACRITTY_EXTRA_LOG_TARGETS=vte`, #34529 Piece 129).
 */
export const ALACRITTY_MACOS_DEBUG_LOG_PROBES: readonly string[] = [
  "extensions.osc113-reset-pointer-fg",
  "extensions.osc114-reset-pointer-bg",
  "extensions.osc117-reset-highlight-bg",
  "extensions.osc119-reset-highlight-fg",
]

/** The macOS iTerm2 rows decided from iTerm2's own debug log (#34529 Piece 45 points 3 & 9b). */
export const ITERM2_DEBUG_LOG_PROBES: readonly string[] = [
  "extensions.osc176-app-id",
  "extensions.osc440-audio",
  "extensions.osc666-termprop",
  "extensions.osc777-notify",
  "extensions.osc3008-context",
]

/**
 * The macOS Warp rows observed through Warp's own ANSI debug log (`RUST_LOG=warp_terminal::model::ansi=debug`,
 * #34529 Piece 62). Excludes `extensions.osc7-cwd` because Warp's `osc_dispatch` has a `b"7"` arm of its own
 * (`crates/warp_terminal/src/model/ansi/mod.rs:845-858`). `extensions.osc133-a`, `extensions.osc133-b`, and
 * `extensions.osc133-p` stay Open when Warp logs `Received prompt marker` while recording what the log says.
 */
export const WARP_DEBUG_LOG_PROBES: readonly string[] = [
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
  "extensions.osc440-audio",
  "extensions.osc555-flash",
  "extensions.osc5522-clipboard",
  // #34529 Piece 128 B2: Warp's osc_dispatch has no arm for 176, 3008, or 666 (hits _ => unhandled).
  "extensions.osc176-app-id",
  "extensions.osc3008-context",
  "extensions.osc666-termprop",
  // #34529 Piece 129 C11: Warp's csi_dispatch logs [Unhandled CSI] for DECSACE (CSI 2 * x) and SGR 59 (CSI 59 m).
  "editing.decsace",
  "sgr.underline-color-reset",
  // #34529 Piece 133: Warp's osc_dispatch has no arm for 17, 19, 21, 99, 701, 7770, or 7777 (hits _ => unhandled).
  "extensions.osc17-highlight-bg",
  "extensions.osc19-highlight-fg",
  "extensions.osc21-kitty-color",
  "extensions.osc99-kitty-notify",
  "extensions.osc701-locale",
  "extensions.osc7770-font-size",
  "extensions.osc7777-font-window-size",
]

/**
 * Only a FAIL decides, and only as Unsupported: OK says that the parser called something, not that anything follows.
 * OSC commands end with BEL or with ESC \, so both forms are needed and have to agree; CSI commands have one form.
 */
export function gradeParserTrace(reading: ParserTraceReading): ProbeCallbackResult {
  const open = (reason: string) => notTestedResult(`Open: ${reason}`, reading)
  if ("unavailable" in reading) return open(reading.unavailable)
  const { source, cardNote, known, unknown, commands, lost, bareControl } = reading
  const subject = source ?? "the console"
  const record = source ? `${source}'s own log` : "the console's trace"
  const isCsi = (command: (typeof commands)[number]) => command.body.startsWith("CSI ")
  const isConhostBareOsc = (body: string) => !source && CONHOST_BARE_OSC_COMMANDS.includes(body)
  const isSingleBackslashOk = (
    trace: readonly { readonly handled: boolean; readonly text: string }[] | undefined,
  ): boolean => trace !== undefined && trace.length === 1 && trace[0]!.handled === true && trace[0]!.text === "\\"
  const matches = (command: (typeof commands)[number], verdict: "OK" | "FAIL") =>
    isCsi(command) ? command.csi === verdict : command.bel === verdict && command.st === verdict
  if (!matches(known, "OK") || !known.effect) {
    return open(`${record} doesn't show its known command ${known.body} as handled and in effect`)
  }
  if (!matches(unknown, "FAIL")) {
    return open(`${record} doesn't report a made-up command as not handled, so it can't decide this one`)
  }
  if (commands.length === 0) return open(`${subject} was sent no command of this row`)
  let usedBareTrace = false
  for (const command of commands) {
    if (isCsi(command)) {
      if (!command.csi) return open(`${record} lacks ${command.body}`)
      if (command.csi === "OK")
        return open(`${subject} handles ${command.body}, which doesn't show that it has an effect`)
      continue
    }
    if (isConhostBareOsc(command.body)) {
      if (command.bel !== undefined || command.st !== undefined) {
        return open(
          `${record} reported OSC ${command.body} directly (${command.bel ?? "-"}/${command.st ?? "-"}), contradicting classic conhost's bare-number drop`,
        )
      }
      if (lost !== 0) {
        return open(
          lost === undefined
            ? `${record} did not report its lost-event count, so bare-number OSC ${command.body} can't be decided`
            : `${record} lost ${lost} events, so bare-number OSC ${command.body} can't be decided`,
        )
      }
      if (!bareControl) {
        return open(`${record} lacks the made-up bare-number control OSC 7779`)
      }
      if (!isSingleBackslashOk(bareControl.trace)) {
        return open(
          `${record} for the made-up bare-number control OSC ${bareControl.body} is not the single OK backslash entry`,
        )
      }
      if (!command.trace) {
        return open(`${record} lacks OSC ${command.body}`)
      }
      if (!isSingleBackslashOk(command.trace)) {
        return open(`${record} for OSC ${command.body} is not the single OK backslash entry`)
      }
      usedBareTrace = true
      continue
    }
    const { body, bel, st } = command
    if (!bel || !st) return open(`${record} lacks OSC ${body}`)
    if (bel !== st) return open(`${record} says ${bel} for OSC ${body} with BEL and ${st} with ESC \\`)
    if (bel === "OK") return open(`${subject} handles OSC ${body}, which doesn't show that it has an effect`)
  }
  const expected = source
    ? `${source}'s own log does not list the command as unknown`
    : usedBareTrace
      ? "The console's parser handles the command differently from a made-up bare number"
      : "The console's parser reports the command as handled"
  const defaultNote = usedBareTrace ? BARE_NUMBER_IGNORED : NOT_HANDLED
  return parserStateResult(false, expected, reading, cardNote ?? defaultNote)
}

/**
 * True only when the log/trace was readable, its known and unknown controls both passed, every command of the row
 * appeared in the trace, and at least one was reported as handled (`OK`). Used so a declared "can't be tested"
 * stays "can't be tested" when the log simply says the command is handled, while an unreadable log, missing control,
 * or missing command becomes Open (#34529 Piece 139).
 */
function traceShowedCommandHandled(reading: ParserTraceReading): boolean {
  if ("unavailable" in reading) return false
  const { source, known, unknown, commands } = reading
  const isCsi = (command: (typeof commands)[number]) => command.body.startsWith("CSI ")
  const matches = (command: (typeof commands)[number], verdict: "OK" | "FAIL") =>
    isCsi(command) ? command.csi === verdict : command.bel === verdict && command.st === verdict
  if (!matches(known, "OK") || !known.effect) return false
  if (!matches(unknown, "FAIL")) return false
  if (commands.length === 0) return false
  let sawHandled = false
  for (const command of commands) {
    // For the fixed 4 bare-number OSCs on classic conhost, a direct OK line contradicts this console and stays Open.
    if (!source && CONHOST_BARE_OSC_COMMANDS.includes(command.body)) return false
    if (matches(command, "OK")) {
      sawHandled = true
    } else if (!matches(command, "FAIL")) {
      return false
    }
  }
  return sawHandled
}

const TITLE_A = "terminfo-title-a"
const TITLE_B = "terminfo-title-b"

/** OSC 2 sets title A, a made-up command leaves it, then OSC 0 or OSC 1 sends B. The window title is read each time. */
async function oneTitleResult(
  ctx: TermProbeSource,
  read: NonNullable<TermProbeSource["readTitle"]>,
  selector: 0 | 1,
): Promise<ProbeCallbackResult> {
  const before = await read()
  const send = async (text: string, expected: string, previous: string) => {
    ctx.write(text)
    return (await settledTitle(read, expected, previous, ctx.titleRereads ?? 20)).value
  }
  const seen = { basis: ctx.oneWindowTitle, before, control: "", unknown: "", title: "", restored: "" }
  // Graded after the title is put back, so the record says that too.
  let result: () => ProbeCallbackResult
  try {
    seen.control = await send(`\x1b]2;${TITLE_A}\x07`, TITLE_A, before)
    if (seen.control === TITLE_A) {
      seen.unknown = await send("\x1b]7999;terminfo-title-unknown\x07", "terminfo-title-unknown", TITLE_A)
    }
    if (seen.control !== TITLE_A || seen.unknown !== TITLE_A) {
      result = () =>
        replyFailure("The window title failed its controls: OSC 2 has to set it and a made-up command to leave it")
    } else {
      seen.title = await send(`\x1b]${selector};${TITLE_B}\x07`, TITLE_B, TITLE_A)
      if (seen.title !== TITLE_A && seen.title !== TITLE_B) {
        result = () => replyFailure(`OSC ${selector} changed the window title to an unexpected value`)
      } else if (selector === 0) {
        result = () =>
          parserStateResult(
            seen.title === TITLE_B,
            "OSC 0 sets the window title",
            seen,
            "Windows has one title per window and no icon name.",
          )
      } else if (seen.title === TITLE_B) {
        result = () =>
          parserStateResult(
            false,
            "OSC 1 leaves the window title alone",
            seen,
            "The command changes the window title instead.",
          )
      } else {
        result = () =>
          notTestedResult("Open: OSC 1 left the window title alone, and Windows keeps no icon name to read", seen)
      }
    }
  } finally {
    seen.restored = await send(`\x1b]2;${before}\x07`, before, seen.title || TITLE_A)
  }
  return seen.restored === before
    ? result()
    : notTestedResult(`Open: the window title was not put back: ${JSON.stringify(seen)}`, seen)
}

/** Ends the collector's message when a picture's background isn't the calibrated one, as after OSC 11 in a console. */
export const BACKGROUND_NOT_CALIBRATED = "differs from calibrated background anchor"

/** An Open of ours keeps its own reason and stored answer; what the console's log said follows as a second sentence. */
function keepOwnOpenWithTrace(own: ProbeCallbackResult, traced: ProbeCallbackResult): ProbeCallbackResult {
  const ownReason = own.note ?? own.tests?.find((t) => t.status === "probe-todo")?.reason ?? own.notTested?.noObservable
  const traceReason = (traced.note ?? traced.notTested?.noObservable ?? "").replace(/^Open:\s*/, "")
  if (!ownReason) return traced
  if (!traceReason) return own
  const sentence = (text: string) => `${text[0]!.toUpperCase()}${text.slice(1).replace(/\.$/, "")}.`
  const note = `${sentence(ownReason)} ${sentence(traceReason)}`
  return {
    ...own,
    // A row that stays Open keeps both: the log's reading and, under "own", what our test read itself.
    ...(traced.response !== undefined &&
      (own.response === undefined
        ? { response: traced.response }
        : own.notTested && {
            response: JSON.stringify({ ...(JSON.parse(traced.response) as object), own: own.response }),
          })),
    note,
    ...(own.tests && {
      tests: own.tests.map((test) => (test.status === "probe-todo" ? { ...test, reason: note } : test)),
    }),
    ...(own.observation && { observation: { ...own.observation, note } }),
    ...(own.notTested && { notTested: { ...own.notTested, noObservable: note } }),
  } as ProbeCallbackResult
}

/** An App's own test comes first. The trace then decides a row it left open, and never one whose effect was seen. */
export function withConsoleFacts(definition: ProbeDefinition): ProbeDefinition {
  const { id, term } = definition
  const selector = id === "extensions.osc0-icon-title" ? 0 : id === "extensions.osc1-icon" ? 1 : undefined
  if (!term || (selector === undefined && !Object.hasOwn(TRACED_COMMANDS, id))) return definition
  const ownResult = async (ctx: TermProbeSource) =>
    selector !== undefined && ctx.oneWindowTitle !== undefined && ctx.readTitle
      ? oneTitleResult(ctx, ctx.readTitle, selector)
      : term(ctx)
  return {
    ...definition,
    term: async (ctx) => {
      const commands = TRACED_COMMANDS[id]
      const { readParserTrace } = ctx
      if (!readParserTrace || !commands) return ownResult(ctx)
      const trace = async () => {
        const reading = await readParserTrace(commands)
        const traced = decidedOn({ read: reading }, gradeParserTrace(reading))
        return { reading, traced, notHandled: traced.observation?.outcome === "unsupported" }
      }
      let own: ProbeCallbackResult
      try {
        own = await ownResult(ctx)
      } catch (error) {
        // A picture with another background says nothing either way; the trace has controls of its own.
        if (!(error instanceof Error && error.message.includes(BACKGROUND_NOT_CALIBRATED))) throw error
        const { traced, notHandled } = await trace()
        if (notHandled) return traced
        throw error
      }
      const supported = own.pass === true || own.observation?.outcome === "supported"
      if (reportsDecidedOutcome(own) && !supported) return own
      const { reading, traced, notHandled } = await trace()
      if (!notHandled) {
        if (supported) return own
        // Keep "can't be tested" when this app's log wasn't asked about this row, or when the log was
        // readable, controls were good, and the command was shown as handled; become Open only when the
        // log was asked and couldn't be read, a control is missing/failed, or the command is missing
        // from the trace (#34529 Piece 139).
        if (isDeclaredUntestable(own)) {
          if ("unavailable" in reading && reading.asked === false) return own
          return traceShowedCommandHandled(reading) ? own : traced
        }
        return "unavailable" in reading ? own : keepOwnOpenWithTrace(own, traced)
      }
      const reporter = "unavailable" in reading ? "the console" : (reading.source ?? "the console")
      return supported
        ? notTestedResult(`Open: this run saw the command work, but ${reporter} reports it as not handled`, {
            own: own.response,
            reading,
          })
        : // The log is asked about OSC 9;4;0 alone; what the taskbar left open stays open (@dev/43, 1573e8cb).
          ctx.conhostTaskbarProgress
          ? own
          : traced
    },
  }
}
