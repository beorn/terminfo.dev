import { notTestedResult } from "./helpers.ts"
import { sourceNow, sourceRandomUUID } from "./source-clock.ts"
import type {
  HeldViewportCandidate,
  HeldViewportFrame,
  HeldViewportReading,
  ObservationFrame,
  ProbeCallbackResult,
  ProbeSubject,
  ReadHeldViewport,
  ReadHeldViewportOptions,
  ReadViewportReference,
  TermProbeSource,
} from "./types.ts"

/** Two hosted editor launches still need an owned OSC 720 viewport observer (#44175). */
export function isEditorOsc720ObserverGap(
  featureId: string,
  reason: string | undefined,
  subject: (Pick<ProbeSubject, "kind" | "id" | "os"> & Partial<Pick<ProbeSubject, "version">>) | undefined,
): boolean {
  return (
    featureId === "extensions.osc720-scroll-up" &&
    reason === "no pane read on this app" &&
    subject?.kind === "term" &&
    subject.os === "macos" &&
    ((subject.id === "com.microsoft.VSCode" && subject.version === "1.147.0") ||
      (subject.id === "cursor" && subject.version === "3.32.4"))
  )
}

/**
 * Hosted macOS Alacritty 0.17.0's default ScrollToTop / ScrollPageUp bindings, the first route whose endpoint
 * behaviour is bound (@cto 1154). owned-terminal.ts installs exactly this string.
 */
export const ALACRITTY_0_17_VIEWPORT_ROUTE =
  "hosted alacritty 0.17.0 default bindings (shift+Page_Up/Page_Down/Home/End), keys-only CGEvent"

export const WINDOWS_CONHOST_VIEWPORT_ROUTE =
  "hosted conhost 10.0.26100.34029 vertical scrollbar (WM_VSCROLL, owned console window)"

/** The Linux xterm 411/412 route: its launch declares the two steps xterm leaves unbound (34632). */
export const XTERM_411_VIEWPORT_ROUTE =
  "xterm container launch viewport keys (XTerm*VT100.Translations #override Shift<Key>Home/End)"

export const HOSTED_PAGE_ROUTES = {
  vscode: "hosted VS Code 1.151.0 Page_Up/Page_Down and cmd+Home/End, keys-only CGEvent",
  cursor: "hosted Cursor 3.35.4 Page_Up/Page_Down and cmd+Home/End, keys-only CGEvent",
  iterm2: "hosted iTerm2 3.7.10 shift+Page_Up/Page_Down and cmd+Home/End, keys-only CGEvent",
  terminalApp: "hosted Terminal.app 2.15 cmd+Page_Up/Page_Down and cmd+Home/End, keys-only CGEvent",
  cmux: "hosted cmux 0.65.2 cmd+Page_Up/Page_Down and cmd+Home/End, keys-only CGEvent",
} as const

/**
 * Hosted macOS Warp v0.2026.12.09.08.19.stable_01: Warp hands Page Up/Down/Home/End to the running program
 * (Piece 58), so history is read through the mouse wheel over the owned window (button 4/5 CGEvent, no keys,
 * no clicks; proved in runs 52887884103 and 52899731722, #34529 Piece 68). Never in ENDPOINT_BOUND_ROUTES.
 */
export const WARP_WHEEL_VIEWPORT_ROUTE =
  "hosted warp v0.2026.12.09.08.19.stable_01 mouse wheel over owned window (button 4/5 CGEvent, no keys, no clicks)"

/**
 * How long an app's own passing hint can lie over the grid. A held view that matches no shift is then pressed and read
 * once more after this wait: Cursor shows "Some keybindings don't go to the terminal by default" the first time a key
 * goes to the editor, and it still lay there 12.9 seconds later and was gone after 14.7 (run 52833783073).
 */
const PASSING_HINT_MS: Readonly<Record<string, number>> = { [HOSTED_PAGE_ROUTES.cursor]: 16_000 }

/** How long a posted menu key may take to empty the history before the row writes its first line. */
const CLEAR_SETTLE_MS = 500

export function monitoredViewportKey(route: string): boolean {
  return (
    route === LINUX_KITTY_HOLD_ROUTE ||
    route === LINUX_WEZTERM_HOLD_ROUTE ||
    route === WARP_WHEEL_VIEWPORT_ROUTE ||
    Object.values(HOSTED_PAGE_ROUTES).some((candidate) => candidate === route)
  )
}

/** Linux Alacritty 0.17.0's own default bindings, pressed through the container's XTEST adapter (34278). */
export const LINUX_ALACRITTY_0_17_VIEWPORT_ROUTE =
  "linux alacritty 0.17.0 default bindings (shift+Page_Up/Page_Down/Home/End), XTEST"

/**
 * Hosted macOS Ghostty 1.4.0: each step is the app's own action through its AppleScript `perform action`, so the
 * view moves by the app's action API, not a key press. The literal name stays in every cell's evidence
 * (#37249, @cto f584ccea 1).
 */
export const GHOSTTY_1_4_VIEWPORT_ROUTE =
  "hosted ghostty 1.4.0 AppleScript perform action, no keys (scroll_page_up/scroll_page_down/scroll_to_top/scroll_to_bottom on the TTY-matched terminal)"

/** Linux Ghostty 1.4.0's own default bindings through the container's XTEST adapter (#37249, @cto f584ccea 2). */
export const LINUX_GHOSTTY_1_4_VIEWPORT_ROUTE =
  "linux ghostty 1.4.0 default bindings (shift+Page_Up/Page_Down/Home/End), XTEST"

// These two routes take one page up and verify the return by its pixels. Neither
// qualifies an endpoint for the line-count or history-clearing probes.
export const LINUX_KITTY_HOLD_ROUTE = "linux kitty 0.51.1 Ctrl+Shift+PageUp and Ctrl+Shift+End, XTEST"
export const LINUX_WEZTERM_HOLD_ROUTE = "linux wezterm 0-unstable-2026-12-10 Shift+PageUp and Shift+PageDown, XTEST"

/**
 * The routes whose endpoint behaviour is bound, by exact identity (@cto 1154; the two Linux routes @cto a6ed9b08,
 * 34278; the two Ghostty routes @cto f584ccea, #37249). An endpoint claim on any other route, including one whose
 * name merely resembles these, stays TODO. New hosted routes (Terminal.app 2.15, cmux 0.65.2 — #34529 Piece 58)
 * stay out of this set until a live run proves `top` shows the first line written and `bottom` the last.
 */
const ENDPOINT_BOUND_ROUTES: ReadonlySet<string> = new Set([
  HOSTED_PAGE_ROUTES.vscode,
  HOSTED_PAGE_ROUTES.cursor,
  HOSTED_PAGE_ROUTES.iterm2,
  ALACRITTY_0_17_VIEWPORT_ROUTE,
  WINDOWS_CONHOST_VIEWPORT_ROUTE,
  XTERM_411_VIEWPORT_ROUTE,
  LINUX_ALACRITTY_0_17_VIEWPORT_ROUTE,
  GHOSTTY_1_4_VIEWPORT_ROUTE,
  LINUX_GHOSTTY_1_4_VIEWPORT_ROUTE,
])

/** Rows the fixture needs: 10 lines of growth plus the empty-history line must stay below one screen. */
export const HELD_ROWS_MIN = 13
/** Lines of history a row writes beyond the empty-history line; at least this many retained is Supported. */
const GROWTH = 10
// rxvt-unicode takes a positive line count. An explicit zero clears scrollback.
export const OSC720_SCROLL_UP = "\x1b]720;3\x07"
/** total-lines and ED3 take about 18 raw frames and 10 key posts; the 30 s default wall is too short for them. */
export const HELD_VIEWPORT_WALL_MS = 90_000

type Hold = Parameters<ReadHeldViewport>[0]

interface Reader {
  readonly read: ReadHeldViewport
  readonly reference: ReadViewportReference
  readonly route: string
}

/** The lines the fixture wrote, oldest first, and where the last ED3 cut history: the model a reference paints. */
class Fixture {
  readonly lines: string[] = []
  historyStart = 0
  private next = 0

  constructor(
    private readonly ctx: TermProbeSource,
    private readonly nonce: string,
    private readonly warpWheel = false,
  ) {}

  private line(tag: string) {
    const text = `${this.nonce}-${tag}${String(this.next++).padStart(3, "0")}`
    this.lines.push(text)
    return text
  }

  /** RIS and ED3, and the program's own command where ED3 leaves the history alone. The reads that follow judge it. */
  private async clear() {
    this.lines.length = 0
    this.historyStart = 0
    if (this.warpWheel) {
      // Piece 68 Rule 1: mouse modes off; no RIS (RIS shifts Warp's block layout by 35 px mid-row, 33774) and no ED3 assumption.
      this.ctx.write("\x1b[0m\x1b[?1000l\x1b[?1002l\x1b[?1003l\x1b[?1006l\x1b[?25l\x1b[2J\x1b[H")
      return
    }
    this.ctx.write("\x1bc\x1b[3J\x1b[?25l\x1b[H")
    const clearHistory = this.ctx.viewportScroll?.clearHistory
    if (!clearHistory) return
    // RIS itself moves the screen into the history, so the key goes out only after the program has read it.
    await this.ctx.queryCursorPosition()
    await clearHistory()
    await new Promise<void>((resolve) => {
      setTimeout(resolve, CLEAR_SETTLE_MS)
    })
  }

  /** A clear terminal, cursor hidden for every frame, then one full screen of unique lines and no scroll. */
  async prepare() {
    await this.clear()
    for (let row = 0; row < this.ctx.rows; row++) this.ctx.write(`${row === 0 ? "" : "\r\n"}${this.line("s")}`)
  }

  /** One more line at the bottom: the top screen line moves into history. */
  displace(tag: string) {
    const text = this.line(tag)
    this.ctx.write(`\r\n${text}`)
    return text
  }

  /** Reconstruct a previously observed fixture, including its history, before triggering a hold. */
  async rebuild(lines: readonly string[]) {
    await this.clear()
    this.lines.push(...lines)
    lines.forEach((text, index) => this.ctx.write(`${index === 0 ? "" : "\r\n"}${text}`))
  }

  /** Replay the one output line whose bottom view was observed before the hold, in exactly one write. */
  output(text: string, synchronized: boolean) {
    this.lines.push(text)
    this.ctx.write(`${synchronized ? "\x1b[?2026h" : ""}\r\n${text}${synchronized ? "\x1b[?2026l" : ""}`)
  }

  /** ED3: the model forgets every line above the screen. */
  eraseHistory() {
    this.ctx.write("\x1b[3J")
    this.historyStart = this.lines.length - this.ctx.rows
  }

  /** Lines in history now, per the model. */
  get history() {
    return this.lines.length - this.ctx.rows - this.historyStart
  }

  /** The screen a view `shift` rows above the bottom shows, given `length` lines written (the model at a bracket). */
  view(length: number, shift: number) {
    return this.lines.slice(length - this.ctx.rows - shift, length - shift)
  }
}

interface Bracket {
  readonly name: string
  readonly reading: HeldViewportReading
  /** Lines written when the bracket ran: its reference is painted from the model at that point. */
  readonly length: number
  readonly history: number
}

type Qualified = { readonly candidate: HeldViewportCandidate; readonly reference: HeldViewportFrame }

/** Two pictures of the same place: the same measured region, with the same digest of its characters. */
const sameView = (a: HeldViewportFrame, b: HeldViewportFrame) =>
  a.regionDigest === b.regionDigest && JSON.stringify(a.regionRectangle) === JSON.stringify(b.regionRectangle)

// The reader also reports no-unique-shift for a moving view. Only two stable targets can prove no movement.
function unchangedTargets(reading: HeldViewportReading, bottom: HeldViewportFrame) {
  if (
    reading.status !== "unavailable" ||
    reading.reason !== "no-unique-shift" ||
    reading.restored !== "bottom-pressed"
  ) {
    return undefined
  }
  const targets = reading.frames.filter((frame) => frame.recorded.role === "target").slice(-2)
  return targets.length === 2 && targets.every((frame) => sameView(frame, bottom)) ? targets : undefined
}

/** The heldViewportReadTodo branch's replacement: the reader, when this source installed one. */
export function heldViewportReader(ctx: TermProbeSource): Reader | undefined {
  const read = ctx.readHeldViewport
  const reference = ctx.readViewportReference
  const route = ctx.viewportScroll?.route
  return read && reference && route !== undefined ? { read, reference, route } : undefined
}

const todo = (reason: string, state: object): ProbeCallbackResult => ({
  ...notTestedResult(reason, state),
  tests: [{ id: "criterion", status: "probe-todo", reason }],
})

function decided(
  outcome: "supported" | "unsupported",
  note: string,
  expected: string,
  evidence: readonly Qualified[],
  state: object,
): ProbeCallbackResult {
  // Two brackets at the same point share one painted reference, and an already-held read's b0 is the reference
  // it bound to: each frame is cited once.
  const target = evidence.at(-1)?.candidate.held[0]
  return decidedFrames(
    outcome,
    note,
    expected,
    evidence.flatMap(({ candidate, reference }) =>
      [candidate.b0, ...candidate.held, candidate.b1, reference].map((frame) => frame.recorded),
    ),
    target?.recorded,
    { ...state, held: target?.ref, reference: evidence.at(-1)?.reference.ref },
  )
}

/** One assertion/citation path for both a qualified held candidate and an observed snap to the bottom. */
function decidedFrames(
  outcome: "supported" | "unsupported",
  note: string,
  expected: string,
  observedFrames: readonly ObservationFrame[],
  target: ObservationFrame | undefined,
  state: object,
): ProbeCallbackResult {
  // Identical pictures can be separate captures, including a control and the target it matches.
  const byCapture = new Map(observedFrames.map((frame) => [`${frame.ref}:${frame.capturedAt}`, frame]))
  const frames = [...byCapture.values()].sort((a, b) => a.capturedAt - b.capturedAt)
  // #34632: a decided screenshot has to cite the frame digests it decided on (run-parser's
  // requireCitedFrameDigests). The held crop and the observed reference it was compared against are exactly the two
  // frames this grade rests on, so they travel in the assertion's own evidence; the plain state alone left a
  // decided held row unreadable, and the whole run with it.
  const response = JSON.stringify(state)
  return {
    pass: outcome === "supported",
    note,
    response,
    tests: [{ id: "criterion", status: outcome, assertionRefs: [0] }],
    observation: {
      outcome,
      assertionType: "screenshot",
      ...(target ? { screenshotRef: target.ref } : {}),
      frames,
      note,
    },
    assertions: [
      {
        assertionType: "screenshot",
        kind: outcome === "supported" ? "positive" : "negative",
        expected,
        observed: response,
      },
    ],
  }
}

/**
 * One held-viewport row: fixture writes, brackets, then the observed references painted at the bottom AFTER the
 * last bracket (painting can add history), and the row's own grade over what was seen. Every unmet check is a
 * named TODO, never a grade. The cursor is shown again on every exit.
 */
async function heldRow(
  ctx: TermProbeSource,
  reader: Reader,
  label: string,
  run: (
    fixture: Fixture,
    bracket: (
      name: string,
      hold: Hold,
      bottom?: HeldViewportFrame,
      ask?: () => Promise<void>,
      readOptions?: ReadHeldViewportOptions,
    ) => Promise<Bracket>,
    qualify: (bracket: Bracket) => Promise<Qualified | string>,
  ) => Promise<(qualify: (bracket: Bracket) => Promise<Qualified | string>) => Promise<ProbeCallbackResult>>,
): Promise<ProbeCallbackResult> {
  if (!Number.isSafeInteger(ctx.rows) || ctx.rows < HELD_ROWS_MIN || !Number.isSafeInteger(ctx.cols) || ctx.cols < 12) {
    return todo(`held-viewport fixture needs at least ${HELD_ROWS_MIN}x12, measured ${ctx.rows}x${ctx.cols}`, {})
  }
  const warpWheel = reader.route === WARP_WHEEL_VIEWPORT_ROUTE
  const fixture = new Fixture(ctx, sourceRandomUUID(ctx).replaceAll("-", "").slice(0, 4), warpWheel)
  let hintMs = PASSING_HINT_MS[reader.route]
  try {
    // Listening for a leaked key is itself a TTY operation. Complete it before
    // the two raw crops and bind the hold to this reader's original bottom.
    const read = async (
      hold: Hold,
      name: string,
      bottom?: HeldViewportFrame,
      ask?: () => Promise<void>,
      readOptions?: ReadHeldViewportOptions,
    ) => {
      if (hold === "already-held" || !(ask || monitoredViewportKey(reader.route))) {
        return reader.read(hold, name, bottom, readOptions)
      }
      const route = ctx.viewportScroll
      if (!route?.returnToBottom || !route.adoptHold) {
        return {
          status: "unavailable" as const,
          reason: "route-missing" as const,
          detail: "key hold needs owned restoration",
          frames: [],
          restored: "not-held" as const,
        }
      }
      const { press, returnToBottom } = route
      const pressed = async () => {
        if (warpWheel && !(await ctx.queryCursorPosition())) {
          return {
            status: "unavailable" as const,
            reason: "trace-unsettled" as const,
            detail: "no cursor-position reply before the wheel",
            frames: [],
            restored: "not-held" as const,
          }
        }
        // A guarded read has seen its bottom already. Any other picture here is dropped before it's stored.
        const initial = await reader.reference(
          name + ": bottom before the key",
          readOptions?.allowedHeldDigests && {
            allowedHeldDigests: bottom ? [bottom.regionDigest] : readOptions.allowedHeldDigests,
          },
        )
        if (initial.status !== "reference") return { ...initial, frames: [], restored: "not-held" as const }
        try {
          await press.call(route, hold)
          await ask?.()
        } catch (cause) {
          const detail = cause instanceof Error ? cause.message : String(cause)
          return {
            status: "unavailable" as const,
            reason: "route-rejected" as const,
            detail,
            frames: [initial.frame],
            restored: await returnToBottom.call(route),
          }
        }
        return reader.read("already-held", name, initial.frame, readOptions)
      }
      const first = await pressed()
      if (hintMs === undefined || first.status !== "unavailable" || first.reason !== "no-unique-shift") return first
      if (first.restored !== "bottom-pressed") return first
      const wait = hintMs
      hintMs = undefined
      await new Promise<void>((resolve) => {
        setTimeout(resolve, wait)
      })
      const second = await pressed()
      if (second.status !== "unavailable") return second
      return { ...second, frames: [...first.frames, ...second.frames], detail: second.detail + "; read twice" }
    }
    const bracket = async (
      name: string,
      hold: Hold,
      bottom?: HeldViewportFrame,
      ask?: () => Promise<void>,
      readOptions?: ReadHeldViewportOptions,
    ): Promise<Bracket> => ({
      name,
      reading: await read(hold, `${label}: ${name}`, bottom, ask, readOptions),
      length: fixture.lines.length,
      history: fixture.history,
    })
    const painted = new Map<string, HeldViewportFrame | string>()
    /** Paint the model's view for this bracket at the bottom, read it, and compare the held crop to it. */
    const qualify = async (seen: Bracket): Promise<Qualified | string> => {
      if (seen.reading.status !== "candidate") {
        return `${seen.name}: ${seen.reading.reason} (${seen.reading.detail}; restored ${seen.reading.restored})`
      }
      const { candidate } = seen.reading
      // The model can paint only lines this row wrote: a shift past them is not a view of this fixture, and a
      // negative slice start would paint a short reference from the end (@dev/18 638ae628 note 1).
      const above = seen.length - ctx.rows
      if (candidate.shift > above) {
        return `${seen.name}: the view moved ${candidate.shift} lines up, past the ${above} this row wrote above the screen`
      }
      const view = fixture.view(seen.length, candidate.shift)
      const key = JSON.stringify(view)
      let reference = painted.get(key)
      if (reference === undefined) {
        ctx.write("\x1b[H\x1b[2J")
        view.forEach((text, row) => ctx.write(`\x1b[${row + 1};1H${text}`))
        if (warpWheel && !(await ctx.queryCursorPosition())) {
          reference = "no cursor-position reply after painting reference"
        } else {
          // On Warp a picture that isn't the held view could show the person's earlier shell lines: never stored.
          const read = await reader.reference(
            `${label}: reference for ${seen.name} at ${candidate.shift}`,
            warpWheel ? { allowedHeldDigests: [candidate.held[0].regionDigest] } : undefined,
          )
          reference = read.status === "reference" ? read.frame : `reference read ${read.reason}: ${read.detail}`
        }
        painted.set(key, reference)
      }
      if (typeof reference === "string") return `${seen.name}: ${reference}`
      if (JSON.stringify(reference.regionRectangle) !== JSON.stringify(candidate.held[0].regionRectangle)) {
        return `${seen.name}: the reference was read on another grid`
      }
      if (reference.regionDigest !== candidate.held[0].regionDigest) {
        return `${seen.name}: the held view at shift ${candidate.shift} is not the observed reference for those lines`
      }
      return { candidate, reference }
    }
    const grade = await run(fixture, bracket, qualify)
    return await grade(qualify)
  } finally {
    ctx.write("\x1b[?25h")
  }
}

/**
 * An endpoint claim (empty history, a count, ED3's single line) needs the bound route, both routes landing on the
 * same s, and that s being every line the model wrote since the last proven-empty point: row 0 of the qualified
 * view is then the oldest line written, observed. Two routes agreeing on a smaller s prove nothing (@cto 1154).
 */
async function endpoint(
  reader: Reader,
  top: Bracket,
  page: Bracket,
  qualify: (bracket: Bracket) => Promise<Qualified | string>,
): Promise<{ s: number; evidence: Qualified[] } | string> {
  if (!ENDPOINT_BOUND_ROUTES.has(reader.route)) {
    return `endpoint behaviour is not bound for route "${reader.route}"`
  }
  const a = await qualify(top)
  if (typeof a === "string") return a
  const b = await qualify(page)
  if (typeof b === "string") return b
  if (a.candidate.shift !== b.candidate.shift) {
    return `top shows ${a.candidate.shift} lines and pageUp ${b.candidate.shift}: the routes disagree`
  }
  if (a.candidate.shift !== top.history) {
    return `both routes stop ${a.candidate.shift} lines up, but ${top.history} were written since the last empty point`
  }
  return { s: a.candidate.shift, evidence: [a, b] }
}

/** Prepare, displace one line, and prove history holds exactly that line through both routes. */
async function emptyHistory(
  fixture: Fixture,
  bracket: (name: string, hold: Hold) => Promise<Bracket>,
): Promise<[Bracket, Bracket]> {
  await fixture.prepare()
  fixture.displace("p")
  return [await bracket("empty check, top", "top"), await bracket("empty check, pageUp", "pageUp")]
}

/**
 * Piece 68 Rule 4: accumulate on Warp's hosted wheel route. Yes = a line written more than one screen above
 * the bottom is seen again after the wheel, verified pixel-for-pixel against its painted reference.
 */
function heldWarpHistoryReadBack(
  ctx: TermProbeSource,
  reader: Reader,
  label: "scrollback.accumulate",
): Promise<ProbeCallbackResult> {
  return heldRow(ctx, reader, label, async (fixture, bracket) => {
    await fixture.prepare()
    for (let index = 0; index < GROWTH; index++) fixture.displace("g")
    const page = await bracket("after growth, pageUp", "pageUp")
    return async (qualify) => {
      const seen = await qualify(page)
      if (typeof seen === "string") return todo(seen, { page: page.reading, route: reader.route })
      if (seen.candidate.shift < 1) {
        return todo(`wheel-up showed ${seen.candidate.shift} lines above the bottom; at least 1 is required`, {
          page: page.reading,
          route: reader.route,
        })
      }
      return decided(
        "supported",
        `history was read back ${seen.candidate.shift} lines; the end of the history was not reached and the total capacity is not claimed`,
        "a line written more than one screen above the bottom is seen again after the wheel",
        [seen],
        {
          shift: seen.candidate.shift,
          readBackLines: seen.candidate.shift,
          endOfHistoryReached: false,
          route: reader.route,
        },
      )
    }
  })
}

export function heldAccumulate(ctx: TermProbeSource, reader: Reader): Promise<ProbeCallbackResult> {
  if (reader.route === WARP_WHEEL_VIEWPORT_ROUTE) {
    return heldWarpHistoryReadBack(ctx, reader, "scrollback.accumulate")
  }
  return heldRow(ctx, reader, "scrollback.accumulate", async (fixture, bracket) => {
    await fixture.prepare()
    for (let index = 0; index < GROWTH; index++) fixture.displace("g")
    const page = await bracket("after growth, pageUp", "pageUp")
    return async (qualify) => {
      const seen = await qualify(page)
      if (typeof seen === "string") return todo(seen, { page: page.reading })
      if (seen.candidate.shift < 2) {
        return todo(`pageUp shows ${seen.candidate.shift} line above the bottom; accumulation needs 2`, {
          page: page.reading,
        })
      }
      return decided(
        "supported",
        `A pageUp hold shows ${seen.candidate.shift} written lines above the bottom, equal to the observed reference`,
        "lines written past the bottom stay readable above it",
        [seen],
        { shift: seen.candidate.shift, route: reader.route },
      )
    }
  })
}

/** Main-screen lines in history before 1049. */
const ALT_MAIN = 6
/** Lines of the second screen pushed off it; ALT_MAIN + ALT_OVER stays below HELD_ROWS_MIN, so no screen holds them. */
const ALT_OVER = 3

/**
 * scrollback.alt-screen where only pictures can read the history (#44175 8). Six main-screen lines sit in history,
 * then the second screen is given ALT_OVER lines more than it holds, so ALT_OVER of its lines leave it. The second
 * screen is photographed twice — as written, and with its last lines redrawn in place — and the two must agree,
 * which is what shows those lines left rather than never arriving. After 1049 l the history is read as it is
 * elsewhere: a shift of ALT_MAIN means it kept only the main screen's lines, a shift of ALT_MAIN + ALT_OVER means
 * it also holds the second screen's. Nothing here asks about mode 1049, which WezTerm answers "unknown" and
 * switches anyway.
 */
/** Lines of the second screen pushed off it on Warp's wheel route (>1 screen overflow). */
const ALT_OVER_WARP = 6

/**
 * Piece 68 Rule 5: alt-screen on Warp's hosted wheel route. Turns mode 1007 off first and restores it,
 * verifies first-screen history before 1049, fills the second screen over more than one screen, exits 1049,
 * and checks whether none of the second screen's lines entered history while the first's stayed intact.
 */
function heldAltScreenWarpWheel(ctx: TermProbeSource, reader: Reader): Promise<ProbeCallbackResult> {
  const label = "scrollback.alt-screen"
  const expected = "ESC [ ? 1049 keeps the alternate screen's scrollback separate from the primary's"
  return heldRow(ctx, reader, label, async (fixture, bracket) => {
    const prior1007 = await ctx.queryMode(1007)
    ctx.write("\x1b[?1007l")
    let settled: unknown = null
    let before: Bracket | undefined
    let main: Awaited<ReturnType<ReadViewportReference>> | undefined
    let scrolled: unknown = null
    let written: Awaited<ReturnType<ReadViewportReference>> | undefined
    let redrawn: Awaited<ReturnType<ReadViewportReference>> | undefined
    let left: unknown = null
    let after: Bracket | undefined
    const alt = Array.from({ length: ctx.rows + ALT_OVER_WARP }, (_, index) => `alt${String(index).padStart(3, "0")}`)
    try {
      await fixture.prepare()
      for (let index = 0; index < ALT_MAIN; index++) fixture.displace("g")
      settled = await ctx.queryCursorPosition()
      before = await bracket("before 1049, pageUp", "pageUp")
      main = await reader.reference(`${label}: main screen before 1049`)
      try {
        ctx.write(`\x1b[?1049h\x1b[H${alt.join("\r\n")}`)
        scrolled = await ctx.queryCursorPosition()
        if (scrolled) written = await reader.reference(`${label}: second screen after its lines`)
        alt.slice(-ctx.rows).forEach((text, row) => ctx.write(`\x1b[${row + 1};1H\x1b[2K${text}`))
        const redrawnFence = scrolled ? await ctx.queryCursorPosition() : null
        if (redrawnFence) redrawn = await reader.reference(`${label}: second screen, its last lines redrawn`)
      } finally {
        ctx.write("\x1b[?1049l")
      }
      left = await ctx.queryCursorPosition()
      after = await bracket("after 1049, pageUp", "pageUp")
    } finally {
      ctx.write(prior1007 === "set" ? "\x1b[?1007h" : "\x1b[?1007l")
    }
    return async (qualify) => {
      const state = {
        route: reader.route,
        prior1007,
        before: before?.reading,
        after: after?.reading,
      }
      if (!settled || !scrolled || !left || !before || !after) {
        return todo("no cursor-position reply around the 1049 crossings", state)
      }
      if (written?.status !== "reference") return todo(`second screen: ${written?.reason ?? "not read"}`, state)
      if (redrawn?.status !== "reference") return todo(`second screen redrawn: ${redrawn?.reason ?? "not read"}`, state)
      if (!sameView(written.frame, redrawn.frame)) {
        return todo("the second screen does not hold its own last lines, so nothing proves that lines left it", state)
      }
      if (main?.status !== "reference") {
        return todo(`main screen before 1049: ${main?.reason ?? "not read"}`, state)
      }
      const beforeSeen = await qualify(before)
      if (typeof beforeSeen === "string") return todo(`first screen history before 1049: ${beforeSeen}`, state)
      if (beforeSeen.candidate.shift < 1) {
        return todo("first screen history was not seen before 1049", state)
      }
      if (after.reading.status !== "candidate") {
        return todo(`after 1049, pageUp: ${after.reading.reason} (${after.reading.detail})`, state)
      }
      if (!sameView(main.frame, after.reading.candidate.b0)) {
        return todo("after 1049 the main screen is not the one it was before it", state)
      }
      const extra = [main, written, redrawn].flatMap((read) =>
        read.status === "reference" ? [read.frame.recorded] : [],
      )
      const afterPrimary = await qualify(after)
      if (
        typeof afterPrimary !== "string" &&
        afterPrimary.candidate.shift === beforeSeen.candidate.shift &&
        sameView(afterPrimary.candidate.held[0], beforeSeen.candidate.held[0])
      ) {
        return decidedFrames(
          "supported",
          `before and after 1049, wheeling up showed the same ${afterPrimary.candidate.shift} lines of the first screen's history with none of the second screen's ${ALT_OVER_WARP} overflow lines, and the main screen came back unchanged`,
          expected,
          [
            ...[beforeSeen, afterPrimary].flatMap(({ candidate: seen, reference }) =>
              [seen.b0, ...seen.held, seen.b1, reference].map((frame) => frame.recorded),
            ),
            ...extra,
          ],
          afterPrimary.candidate.held[0].recorded,
          {
            route: reader.route,
            prior1007,
            shift: afterPrimary.candidate.shift,
            beforeHeld: beforeSeen.candidate.held[0].ref,
            held: afterPrimary.candidate.held[0].ref,
            reference: afterPrimary.reference.ref,
          },
        )
      }
      // If the second screen's overflow lines were appended into history right above the primary screen,
      // splicing them in there lets the same observed-reference qualification prove a negative.
      fixture.lines.splice(fixture.lines.length - ctx.rows, 0, ...alt.slice(0, ALT_OVER_WARP))
      const afterMerged = await qualify({ ...after, length: fixture.lines.length })
      if (typeof afterMerged !== "string") {
        return decidedFrames(
          "unsupported",
          `after 1049, wheeling up showed ${afterMerged.candidate.shift} lines from the second screen in the history`,
          expected,
          [
            ...[beforeSeen, afterMerged].flatMap(({ candidate: seen, reference }) =>
              [seen.b0, ...seen.held, seen.b1, reference].map((frame) => frame.recorded),
            ),
            ...extra,
          ],
          afterMerged.candidate.held[0].recorded,
          {
            route: reader.route,
            prior1007,
            shift: afterMerged.candidate.shift,
            beforeHeld: beforeSeen.candidate.held[0].ref,
            held: afterMerged.candidate.held[0].ref,
            reference: afterMerged.reference.ref,
          },
        )
      }
      return todo(
        `after 1049, wheeling up matched neither the first screen's history (${typeof afterPrimary === "string" ? afterPrimary : `shift ${afterPrimary.candidate.shift} vs ${beforeSeen.candidate.shift}`}) nor the second screen's lines (${afterMerged})`,
        state,
      )
    }
  })
}

export function heldAltScreen(ctx: TermProbeSource, reader: Reader): Promise<ProbeCallbackResult> {
  if (reader.route === WARP_WHEEL_VIEWPORT_ROUTE) {
    return heldAltScreenWarpWheel(ctx, reader)
  }
  const label = "scrollback.alt-screen"
  const expected = "ESC [ ? 1049 keeps the alternate screen's scrollback separate from the primary's"
  return heldRow(ctx, reader, label, async (fixture, bracket) => {
    await fixture.prepare()
    for (let index = 0; index < ALT_MAIN; index++) fixture.displace("g")
    const settled = await ctx.queryCursorPosition()
    const main = await reader.reference(`${label}: main screen before 1049`)
    // The second screen's own lines, written straight to the pane: lines this row keeps out of the fixture's model,
    // so the model still describes the primary's history until a shift says otherwise.
    const alt = Array.from({ length: ctx.rows + ALT_OVER }, (_, index) => `alt${String(index).padStart(3, "0")}`)
    let scrolled: unknown = null
    let written: Awaited<ReturnType<ReadViewportReference>> | undefined
    let redrawn: Awaited<ReturnType<ReadViewportReference>> | undefined
    try {
      ctx.write(`\x1b[?1049h\x1b[H${alt.join("\r\n")}`)
      scrolled = await ctx.queryCursorPosition()
      if (scrolled) written = await reader.reference(`${label}: second screen after its lines`)
      // Redrawn at fixed places, without scrolling: equal pictures mean the screen already held these last lines.
      alt.slice(-ctx.rows).forEach((text, row) => ctx.write(`\x1b[${row + 1};1H\x1b[2K${text}`))
      if (scrolled) redrawn = await reader.reference(`${label}: second screen, its last lines redrawn`)
    } finally {
      ctx.write("\x1b[?1049l")
    }
    const left = await ctx.queryCursorPosition()
    const top = await bracket("after 1049, top", "top")
    const page = await bracket("after 1049, pageUp", "pageUp")
    return async (qualify) => {
      const state = { route: reader.route, top: top.reading, page: page.reading }
      if (!settled || !scrolled || !left) return todo("no cursor-position reply around the three 1049 crossings", state)
      if (written?.status !== "reference") return todo(`second screen: ${written?.reason ?? "not read"}`, state)
      if (redrawn?.status !== "reference") return todo(`second screen redrawn: ${redrawn?.reason ?? "not read"}`, state)
      if (!sameView(written.frame, redrawn.frame)) {
        return todo("the second screen does not hold its own last lines, so nothing proves that lines left it", state)
      }
      const extra = [main, written, redrawn].flatMap((read) =>
        read.status === "reference" ? [read.frame.recorded] : [],
      )
      if (top.reading.status !== "candidate") {
        return todo(`after 1049, top: ${top.reading.reason} (${top.reading.detail})`, state)
      }
      const { candidate } = top.reading
      if (candidate.shift === ALT_MAIN) {
        // The shift alone covers history above the screen: a terminal that blanks the screen's own rows on the way
        // back would still read Supported, so the screen itself is compared with the picture taken before 1049.
        if (main.status !== "reference") return todo(`main screen before 1049: ${main.reason} (${main.detail})`, state)
        if (!sameView(main.frame, candidate.b0)) {
          return todo("after 1049 the main screen is not the one it was before it", state)
        }
        const kept = await endpoint(reader, top, page, qualify)
        if (typeof kept === "string") return todo(kept, state)
        const last = kept.evidence.at(-1)
        return decidedFrames(
          "supported",
          `the history holds only the main screen's ${ALT_MAIN} lines, and the main screen came back`,
          expected,
          [
            ...kept.evidence.flatMap(({ candidate: seen, reference }) =>
              [seen.b0, ...seen.held, seen.b1, reference].map((frame) => frame.recorded),
            ),
            ...extra,
          ],
          last?.candidate.held[0]?.recorded,
          // Only the decided refs travel here: every sha256 in the assertion has to be one of the frames cited
          // above, or run-parser rejects the whole run (requireCitedFrameDigests).
          { route: reader.route, shift: kept.s, held: last?.candidate.held[0]?.ref, reference: last?.reference.ref },
        )
      }
      if (candidate.shift === ALT_MAIN + ALT_OVER) {
        // The shift describes a history that also holds the second screen's lines: put them where it says they went,
        // then the ordinary qualification paints that view and compares the held crop against it.
        fixture.lines.splice(ALT_MAIN, 0, ...alt.slice(0, ALT_OVER))
        const merged = await qualify({ ...top, length: fixture.lines.length })
        if (typeof merged === "string") return todo(merged, state)
        return decidedFrames(
          "unsupported",
          `the history holds the ${ALT_OVER} lines that left the second screen`,
          expected,
          [
            ...[merged.candidate.b0, ...merged.candidate.held, merged.candidate.b1, merged.reference].map(
              (frame) => frame.recorded,
            ),
            ...extra,
          ],
          merged.candidate.held[0]?.recorded,
          {
            route: reader.route,
            shift: merged.candidate.shift,
            held: merged.candidate.held[0]?.ref,
            reference: merged.reference.ref,
          },
        )
      }
      return todo(
        `after 1049 the view moved ${candidate.shift} lines up: neither the ${ALT_MAIN} a separate history gives nor the ${ALT_MAIN + ALT_OVER} a shared one`,
        state,
      )
    }
  })
}

/** The output row reuses the same held reader and observed-model qualification. */
export function heldViewportHoldOutput(ctx: TermProbeSource, reader: Reader): Promise<ProbeCallbackResult> {
  if (
    reader.route !== WINDOWS_CONHOST_VIEWPORT_ROUTE &&
    reader.route !== LINUX_ALACRITTY_0_17_VIEWPORT_ROUTE &&
    reader.route !== XTERM_411_VIEWPORT_ROUTE &&
    reader.route !== LINUX_GHOSTTY_1_4_VIEWPORT_ROUTE &&
    !monitoredViewportKey(reader.route)
  ) {
    return Promise.resolve(
      todo(`viewport output hold has no qualified route: ${reader.route}`, {
        route: reader.route,
      }),
    )
  }
  const route = ctx.viewportScroll
  if (!route?.returnToBottom || !route.adoptHold) {
    return Promise.resolve(
      todo("viewport output hold needs recorded dispatch and owned restoration", {
        route: reader.route,
        returnToBottom: Boolean(route?.returnToBottom),
        adoptHold: Boolean(route?.adoptHold),
      }),
    )
  }
  const restore = route.returnToBottom.bind(route)
  return heldRow(ctx, reader, "scrollback.viewport-hold-output", async (fixture, bracket, qualify) => {
    const frames: ObservationFrame[] = []
    const phases: object[] = []
    const finish = (result: ProbeCallbackResult) => () => Promise.resolve(result)
    const missing = (reason: string) => finish(todo(reason, { route: reader.route, phases }))
    const remember = (...observed: HeldViewportFrame[]) => frames.push(...observed.map((frame) => frame.recorded))
    const expected = "ordinary and synchronized output preserve the held view; snapping or following output does not"
    let failed = false
    let primary: unknown
    try {
      const warpWheel = reader.route === WARP_WHEEL_VIEWPORT_ROUTE
      for (const synchronized of [false, true]) {
        const phase = synchronized ? "synchronized" : "ordinary"
        await fixture.prepare()
        for (let index = 0; index < GROWTH; index++) fixture.displace("g")
        const seed = [...fixture.lines]
        const output = fixture.displace("o")
        if (warpWheel && !(await ctx.queryCursorPosition())) {
          return missing(`${phase}: no cursor-position reply before future bottom reference`)
        }
        const future = await reader.reference(`${phase}: observed post-output bottom before trigger`)
        if (future.status !== "reference") return missing(`${phase}: future bottom ${future.reason}: ${future.detail}`)
        remember(future.frame)

        await fixture.rebuild(seed)
        const control = await bracket(`${phase}: positive pageUp control`, "pageUp")
        const positive = await qualify(control)
        if (typeof positive === "string") return missing(positive)
        remember(positive.candidate.b0, ...positive.candidate.held, positive.candidate.b1, positive.reference)
        if (sameView(positive.candidate.b0, future.frame)) return missing(`${phase}: output did not change the bottom`)

        // Qualification paints a reference: rebuild the exact seed before the actual trigger.
        await fixture.rebuild(seed)
        if (warpWheel && !(await ctx.queryCursorPosition())) {
          return missing(`${phase}: no cursor-position reply before pre-output hold`)
        }
        try {
          await route.press("pageUp")
        } catch (cause) {
          return missing(`${phase}: Page Up failed: ${cause instanceof Error ? cause.message : String(cause)}`)
        }
        // Piece 68 Rule 3: wait up to 6 looks until two consecutive looks agree if look 1 is still settling.
        const firstBefore = await reader.reference(`${phase}: actual held view before output`)
        if (firstBefore.status !== "reference") {
          return missing(`${phase}: pre-output hold ${firstBefore.reason}: ${firstBefore.detail}`)
        }
        let beforeFrame = firstBefore.frame
        if (!sameView(beforeFrame, positive.candidate.held[0])) {
          let settledBefore = false
          for (let look = 2; look <= 6 && !settledBefore; look++) {
            const next = await reader.reference(`${phase}: actual held view before output, look ${look}`)
            if (next.status !== "reference") {
              return missing(`${phase}: pre-output hold look ${look} ${next.reason}: ${next.detail}`)
            }
            settledBefore = sameView(beforeFrame, next.frame)
            beforeFrame = next.frame
          }
          if (!settledBefore) {
            return missing(`${phase}: the actual pre-output hold did not settle within 6 looks`)
          }
        }
        remember(beforeFrame)
        if (!sameView(beforeFrame, positive.candidate.held[0]) || sameView(beforeFrame, future.frame)) {
          return missing(`${phase}: the actual pre-output hold did not reproduce its positive control`)
        }
        const before = { status: "reference" as const, frame: beforeFrame }

        // Conhost can return to the bottom on its own. Take another picture of the
        // actual hold with no writes, queries or input in between, in both phases.
        let quiet: HeldViewportFrame | undefined
        if (reader.route === WINDOWS_CONHOST_VIEWPORT_ROUTE) {
          // Allow at least the time the two control pictures took. The actual comparison
          // below includes the output witness and refuses a slower pair of targets.
          const controlMs = positive.candidate.held[1].capturedAt - positive.candidate.b0.capturedAt
          await new Promise<void>((resolve) => setTimeout(resolve, Math.max(250, controlMs)))
          const check = await reader.reference(`${phase}: held with no output`)
          if (check.status !== "reference") return missing(`${phase}: quiet hold ${check.reason}: ${check.detail}`)
          quiet = check.frame
          remember(quiet)
          if (!(quiet.capturedAt > before.frame.capturedAt) || !sameView(quiet, before.frame)) {
            return missing(`${phase}: two distinct pictures did not confirm a still view without output`)
          }
        }

        const outputAt = quiet && sourceNow(ctx)
        fixture.output(output, synchronized)
        // DSR is an in-order parsed-output witness, before the reader's m0. No TTY I/O occurs inside m0/m1.
        const witness = await ctx.queryCursorPosition()
        if (!witness) return missing(`${phase}: no processed-output status reply before the held bracket`)
        const target = await bracket(`${phase}: held after output`, "already-held", future.frame)
        const restored = await reader.reference(`${phase}: fresh bottom after restoration`)
        if (restored.status !== "reference") {
          return missing(`${phase}: restored bottom ${restored.reason}: ${restored.detail}`)
        }
        remember(restored.frame)
        if (!sameView(restored.frame, future.frame)) {
          return missing(`${phase}: restored bottom differs from the observed output bottom`)
        }

        let timing
        if (quiet && outputAt !== undefined) {
          const targets =
            target.reading.status === "candidate"
              ? target.reading.candidate.held
              : target.reading.frames.filter((frame) => frame.recorded.role === "target")
          const quietMs = quiet.capturedAt - before.frame.capturedAt
          const last = targets[1]
          if (!last || !(outputAt >= quiet.capturedAt && last.capturedAt >= outputAt)) {
            return missing(`${phase}: missing or unordered output and held picture times`)
          }
          const outputMs = last.capturedAt - outputAt
          if (outputMs > quietMs) {
            return missing(`${phase}: quiet interval ${quietMs}ms was shorter than the output check ${outputMs}ms`)
          }
          timing = { quiet: quiet.ref, quietMs, outputMs }
        }
        const state = {
          phase,
          witness,
          controlShift: positive.candidate.shift,
          before: before.frame.ref,
          ...timing,
          bottom: future.frame.ref,
          restored: restored.frame.ref,
        }
        if (target.reading.status === "unavailable") {
          const reading = target.reading
          remember(...reading.frames)
          const held = unchangedTargets(reading, future.frame)
          if (held) {
            phases.push({ ...state, outcome: "snapped", held: held.map((frame) => frame.ref) })
            return finish(
              decidedFrames(
                "unsupported",
                `${phase} output snapped the held view to the bottom`,
                expected,
                frames,
                held[0]?.recorded,
                { route: reader.route, phases },
              ),
            )
          }
          return missing(`${phase}: ${reading.reason} (${reading.detail}; restored ${reading.restored})`)
        }
        const seen = await qualify(target)
        if (typeof seen === "string") return missing(seen)
        remember(seen.candidate.b0, ...seen.candidate.held, seen.candidate.b1, seen.reference)
        phases.push({
          ...state,
          shift: seen.candidate.shift,
          held: seen.candidate.held[0].ref,
          reference: seen.reference.ref,
        })
        if (seen.candidate.shift === positive.candidate.shift) {
          return finish(
            decidedFrames(
              "unsupported",
              `${phase}: view followed output by 1 row`,
              expected,
              frames,
              seen.candidate.held[0].recorded,
              { route: reader.route, phases },
            ),
          )
        }
        if (seen.candidate.shift !== positive.candidate.shift + 1 || !sameView(seen.candidate.held[0], before.frame)) {
          return missing(`${phase}: output produced an unqualified displacement from the pre-output held view`)
        }
      }
      const target = frames.findLast((frame) => frame.role === "target")
      return finish(
        decidedFrames(
          "supported",
          "Ordinary and synchronized output preserved the held view",
          expected,
          frames,
          target,
          { route: reader.route, phases },
        ),
      )
    } catch (error) {
      failed = true
      primary = error
      throw error
    } finally {
      try {
        await restore()
      } catch (cleanup) {
        if (failed) throw new AggregateError([primary, cleanup], "Viewport output measurement and restoration failed")
        throw cleanup
      }
    }
  })
}

/**
 * #45888 Piece 122 pt 3: Warp total-lines holds the same 10-line bar as every other app. Turn the wheel up
 * repeatedly until at least GROWTH (10) lines are read back or the view stops moving; fewer than 10 stays open.
 */
function heldTotalLinesWarpWheel(ctx: TermProbeSource, reader: Reader): Promise<ProbeCallbackResult> {
  return heldRow(ctx, reader, "scrollback.total-lines", async (fixture, bracket) => {
    await fixture.prepare()
    // Displace enough extra lines that a multi-line wheel notch (e.g. 3 lines/turn -> 3, 6, 9, 12) can cross 10
    // without scrolling past our own fixture lines into any earlier Warp shell block.
    const written = Math.max(GROWTH, Math.min(ctx.rows - 3, GROWTH + 5))
    for (let index = 0; index < written; index++) fixture.displace("g")
    let best: Bracket | undefined
    let bestShift = 0
    let bestTurns = 0
    let attempts = 0
    let last: Bracket | undefined
    for (let turns = 1; turns <= GROWTH; turns++) {
      attempts = turns
      const turn = await bracket(
        `after growth, wheel ${turns}`,
        "pageUp",
        undefined,
        turns > 1
          ? async () => {
              const route = ctx.viewportScroll
              if (!route) throw new Error("viewport wheel route unavailable for additional turn")
              for (let extra = 1; extra < turns; extra++) await route.press("pageUp")
            }
          : undefined,
      )
      last = turn
      if (turn.reading.status !== "candidate") break
      const shift = turn.reading.candidate.shift
      if (best !== undefined && shift <= bestShift) break
      best = turn
      bestShift = shift
      bestTurns = turns
      if (shift >= GROWTH) break
    }
    return async (qualify) => {
      if (!best) {
        const failed = last ? await qualify(last) : "wheel-up showed no history lines"
        return todo(typeof failed === "string" ? failed : "wheel-up showed no history lines", {
          page: last?.reading,
          turns: attempts,
          required: GROWTH,
          route: reader.route,
        })
      }
      const seen = await qualify(best)
      if (typeof seen === "string") {
        return todo(seen, { page: best.reading, turns: attempts, required: GROWTH, route: reader.route })
      }
      if (seen.candidate.shift < GROWTH) {
        return todo(
          `wheel-up stopped at ${seen.candidate.shift} lines above the bottom after ${attempts} turn${attempts === 1 ? "" : "s"}; at least ${GROWTH} are required`,
          {
            shift: seen.candidate.shift,
            readBackLines: seen.candidate.shift,
            turns: attempts,
            required: GROWTH,
            route: reader.route,
          },
        )
      }
      return decided(
        "supported",
        `wheel-up read back ${seen.candidate.shift} lines across ${bestTurns} turn${bestTurns === 1 ? "" : "s"}; at least ${GROWTH} lines retained`,
        `at least ${GROWTH} lines retained`,
        [seen],
        {
          shift: seen.candidate.shift,
          readBackLines: seen.candidate.shift,
          growth: seen.candidate.shift,
          turns: bestTurns,
          route: reader.route,
        },
      )
    }
  })
}

export function heldTotalLines(ctx: TermProbeSource, reader: Reader): Promise<ProbeCallbackResult> {
  if (reader.route === WARP_WHEEL_VIEWPORT_ROUTE) {
    return heldTotalLinesWarpWheel(ctx, reader)
  }
  return heldRow(ctx, reader, "scrollback.total-lines", async (fixture, bracket) => {
    const [emptyTop, emptyPage] = await emptyHistory(fixture, bracket)
    for (let index = 0; index < GROWTH; index++) fixture.displace("g")
    const top = await bracket("after growth, top", "top")
    const page = await bracket("after growth, pageUp", "pageUp")
    return async (qualify) => {
      const state = { emptyTop: emptyTop.reading, emptyPage: emptyPage.reading, top: top.reading, page: page.reading }
      const empty = await endpoint(reader, emptyTop, emptyPage, qualify)
      if (typeof empty === "string") return todo(`history not proved empty after preparation: ${empty}`, state)
      const full = await qualify(top)
      if (typeof full === "string") return todo(full, state)
      const growth = full.candidate.shift - 1
      if (growth >= GROWTH) {
        const counted = reader.route === WINDOWS_CONHOST_VIEWPORT_ROUTE && (await endpoint(reader, top, page, qualify))
        if (typeof counted === "string") return todo(counted, state)
        return decided(
          "supported",
          `top shows ${full.candidate.shift} lines: ${growth} retained beyond the empty-history line, observed`,
          `at least ${GROWTH} lines retained`,
          [...empty.evidence, ...(counted ? counted.evidence : [full])],
          { growth, route: reader.route },
        )
      }
      // A smaller count needs top to be the end of what was kept, and only content proves an endpoint here: the
      // oldest line written. A terminal that kept fewer stops on a line this fixture cannot tell from a transient
      // stop (@cto 1154), so 1-9 stays TODO until an endpoint observation exists.
      const counted = await endpoint(reader, top, page, qualify)
      return todo(
        `top shows ${full.candidate.shift} lines (${growth} beyond the empty-history line); a count below ${GROWTH} ` +
          `needs a proved endpoint: ${typeof counted === "string" ? counted : "the routes agree, but on fewer lines than were written"}`,
        state,
      )
    }
  })
}

/**
 * Piece 68 Rule 6 & Piece 78: erase.screen.scrollback (CSI 3 J) on Warp's hosted wheel route.
 * The initial screen before growth is photographed once so all 10 older lines pushed into history are known
 * from Warp's own pixels. History is then seen before CSI 3 J, CSI 3 J runs, the screen itself must be
 * unchanged, and the post-ED3 wheel checks whether older lines are gone (Yes — either no movement or an
 * earlier Warp block above our uniquely shifted screen with 0 pre-ED3 history hits, rows above ours painted
 * over in memory before storage) or still there (No). Anything else stays Open with nothing unpainted stored.
 */
function heldEraseScrollbackWarpWheel(ctx: TermProbeSource, reader: Reader): Promise<ProbeCallbackResult> {
  const expected = "ED3 erases the lines above the screen while leaving the screen unchanged"
  return heldRow(ctx, reader, "erase.screen.scrollback", async (fixture, bracket) => {
    await fixture.prepare()
    const prepareFence = await ctx.queryCursorPosition()
    if (!prepareFence) {
      return () =>
        Promise.resolve(todo("no cursor-position reply after initial screen before growth", { route: reader.route }))
    }
    const initialScreen = await reader.reference("erase.screen.scrollback: initial screen before growth")
    if (initialScreen.status !== "reference") {
      return () =>
        Promise.resolve(
          todo(`initial screen before growth: ${initialScreen.reason} (${initialScreen.detail})`, {
            route: reader.route,
          }),
        )
    }
    for (let index = 0; index < GROWTH; index++) fixture.displace("g")
    const beforeFence = await ctx.queryCursorPosition()
    if (!beforeFence) {
      return () =>
        Promise.resolve(todo("no cursor-position reply before pre-ED3 wheel control", { route: reader.route }))
    }
    const control = await bracket("before ED3, pageUp", "pageUp", undefined, undefined, {
      guardOwnRowsOnly: {
        initialScreenRef: initialScreen.frame.ref,
        initialHistoryRows: GROWTH,
      },
    })
    if (control.reading.status !== "candidate") {
      const failed = control.reading
      return () =>
        Promise.resolve(
          todo(`positive control before CSI 3 J: ${failed.reason} (${failed.detail}; restored ${failed.restored})`, {
            route: reader.route,
            control: failed,
          }),
        )
    }
    const preHeldDigest = control.reading.candidate.held[0].regionDigest
    const beforeScreen = control.reading.candidate.b1
    ctx.write("\x1b[3J")
    const afterEd3Fence = await ctx.queryCursorPosition()
    if (!afterEd3Fence) {
      return () => Promise.resolve(todo("no cursor-position reply after CSI 3 J", { route: reader.route }))
    }
    const afterScreen = await reader.reference("erase.screen.scrollback: screen after CSI 3 J", {
      allowedHeldDigests: [beforeScreen.regionDigest],
    })
    if (afterScreen.status !== "reference") {
      return () =>
        Promise.resolve(
          todo(`screen after CSI 3 J: ${afterScreen.reason} (${afterScreen.detail})`, { route: reader.route }),
        )
    }
    if (!sameView(afterScreen.frame, beforeScreen)) {
      return () =>
        Promise.resolve(
          todo("CSI 3 J changed the visible screen itself", {
            route: reader.route,
            beforeScreen: beforeScreen.ref,
            afterScreen: afterScreen.frame.ref,
          }),
        )
    }
    const after = await bracket("after ED3, pageUp", "pageUp", afterScreen.frame, undefined, {
      allowedHeldDigests: [afterScreen.frame.regionDigest, preHeldDigest],
      redactEraseAbove: {
        initialScreenRef: initialScreen.frame.ref,
        initialHistoryRows: GROWTH,
        preHeldRefs: [control.reading.candidate.held[0].ref, control.reading.candidate.held[1].ref],
        preHeldShift: control.reading.candidate.shift,
      },
    })
    return async (qualify) => {
      const state = {
        route: reader.route,
        initialScreen: initialScreen.frame.ref,
        control: control.reading,
        afterScreen: afterScreen.frame.ref,
        after: after.reading,
      }
      const targets = unchangedTargets(after.reading, afterScreen.frame)
      if (after.reading.status === "unavailable" && !targets) {
        const { reason, detail, restored } = after.reading
        return todo(`after CSI 3 J: ${reason} (${detail}; restored ${restored})`, state)
      }
      const positive = await qualify(control)
      if (typeof positive === "string") return todo(`positive control: ${positive}`, state)
      if (positive.candidate.shift < 1) {
        return todo("positive control: history held fewer than 1 line before CSI 3 J", state)
      }
      if (targets) {
        return decidedFrames(
          "supported",
          `before CSI 3 J the wheel showed ${positive.candidate.shift} lines of history; after CSI 3 J the screen was unchanged and the wheel showed no older lines`,
          expected,
          [
            initialScreen.frame.recorded,
            ...[positive.candidate.b0, ...positive.candidate.held, positive.candidate.b1, positive.reference].map(
              (frame) => frame.recorded,
            ),
            afterScreen.frame.recorded,
            ...targets.map((frame) => frame.recorded),
          ],
          targets[0]?.recorded,
          {
            route: reader.route,
            initialScreen: initialScreen.frame.ref,
            beforeShift: positive.candidate.shift,
            beforeHeld: positive.candidate.held[0].ref,
            beforeReference: positive.reference.ref,
            afterScreen: afterScreen.frame.ref,
            afterHeld: targets.map((frame) => frame.ref),
          },
        )
      }
      if (
        after.reading.status === "candidate" &&
        after.reading.candidate.redactedEraseAbove === undefined &&
        after.reading.candidate.held[0].regionDigest === preHeldDigest
      ) {
        const stillThere = await qualify(after)
        if (typeof stillThere === "string") return todo(stillThere, state)
        return decidedFrames(
          "unsupported",
          `after CSI 3 J the wheel still showed the same ${stillThere.candidate.shift} pre-ED3 history lines`,
          expected,
          [
            initialScreen.frame.recorded,
            ...[positive, stillThere].flatMap(({ candidate: seen, reference }) =>
              [seen.b0, ...seen.held, seen.b1, reference].map((frame) => frame.recorded),
            ),
            afterScreen.frame.recorded,
          ],
          stillThere.candidate.held[0].recorded,
          {
            route: reader.route,
            initialScreen: initialScreen.frame.ref,
            shift: stillThere.candidate.shift,
            beforeHeld: positive.candidate.held[0].ref,
            held: stillThere.candidate.held[0].ref,
            reference: stillThere.reference.ref,
            afterScreen: afterScreen.frame.ref,
          },
        )
      }
      if (after.reading.status === "candidate" && after.reading.candidate.redactedEraseAbove !== undefined) {
        const cand = after.reading.candidate
        const r = after.reading.candidate.redactedEraseAbove
        const cellH = cand.geometry.cell.height
        const gridH = cand.geometry.rows * cellH
        const validSummary =
          Number.isSafeInteger(cellH) &&
          cellH >= 1 &&
          Number.isSafeInteger(cand.geometry.rows) &&
          cand.geometry.rows >= 5 &&
          Number.isSafeInteger(r.shiftPx) &&
          r.shiftPx >= cellH &&
          r.shiftPx <= gridH - 5 * cellH &&
          Number.isSafeInteger(r.shiftRows) &&
          r.shiftRows >= 1 &&
          r.shiftRows === Math.floor(r.shiftPx / cellH) &&
          cand.shift === r.shiftRows &&
          Number.isSafeInteger(r.matchedOwnRows) &&
          r.matchedOwnRows >= 5 &&
          r.matchedOwnRows === Math.floor((gridH - r.shiftPx) / cellH) &&
          Number.isSafeInteger(r.bandsAboveChecked) &&
          r.bandsAboveChecked >= 1 &&
          r.bandsAboveChecked === r.shiftPx - cellH + 1 &&
          Number.isSafeInteger(r.nonBlankBandsAbove) &&
          r.nonBlankBandsAbove >= 1 &&
          r.nonBlankBandsAbove <= r.bandsAboveChecked &&
          r.matchedHistoryRows === 0 &&
          r.comparison === "exact comparison of the text area without the scrollbar strip" &&
          r.paintedOver === "rows above ours painted over" &&
          sameView(cand.b0, afterScreen.frame) &&
          sameView(cand.b1, afterScreen.frame) &&
          sameView(cand.held[0], cand.held[1]) &&
          !sameView(cand.held[0], afterScreen.frame) &&
          cand.held[0].regionDigest !== preHeldDigest &&
          cand.held[0].ref.length > 0 &&
          cand.held[1].ref.length > 0
        if (!validSummary) {
          return todo("after CSI 3 J: redacted erase-above reading failed grader audit", state)
        }
        return decidedFrames(
          "supported",
          `before CSI 3 J the wheel showed ${positive.candidate.shift} lines of history; after CSI 3 J the screen was unchanged, wheeling up shifted our own screen down ${r.shiftRows} rows (${r.shiftPx} px, ${r.matchedOwnRows} own rows matched from row 0 with 0 of ${r.bandsAboveChecked} bands above matching pre-ED3 history, ${r.nonBlankBandsAbove} non-blank bands above; ${r.comparison}; ${r.paintedOver}), and the bottom returned`,
          expected,
          [
            initialScreen.frame.recorded,
            ...[positive.candidate.b0, ...positive.candidate.held, positive.candidate.b1, positive.reference].map(
              (frame) => frame.recorded,
            ),
            afterScreen.frame.recorded,
            cand.b0.recorded,
            ...cand.held.map((frame) => frame.recorded),
            cand.b1.recorded,
          ],
          cand.held[0].recorded,
          {
            route: reader.route,
            initialScreen: initialScreen.frame.ref,
            beforeShift: positive.candidate.shift,
            beforeHeld: positive.candidate.held[0].ref,
            beforeReference: positive.reference.ref,
            afterScreen: afterScreen.frame.ref,
            afterHeld: cand.held.map((frame) => frame.ref),
            afterRestored: cand.b1.ref,
            n: r.shiftRows,
            shiftPx: r.shiftPx,
            matchedOwnRows: r.matchedOwnRows,
            bandsAboveChecked: r.bandsAboveChecked,
            nonBlankBandsAbove: r.nonBlankBandsAbove,
            matchedHistoryRows: r.matchedHistoryRows,
            comparison: r.comparison,
            paintedOver: r.paintedOver,
          },
        )
      }
      const detail =
        after.reading.status === "unavailable"
          ? `${after.reading.reason} (${after.reading.detail}; restored ${after.reading.restored})`
          : `after CSI 3 J wheel-up showed shift ${after.reading.candidate.shift} with a different picture from pre-ED3 history`
      return todo(`after CSI 3 J: ${detail}`, state)
    }
  })
}

export function heldEraseScrollback(ctx: TermProbeSource, reader: Reader): Promise<ProbeCallbackResult> {
  if (reader.route === WARP_WHEEL_VIEWPORT_ROUTE) {
    return heldEraseScrollbackWarpWheel(ctx, reader)
  }
  return heldRow(ctx, reader, "erase.screen.scrollback", async (fixture, bracket) => {
    const [emptyTop, emptyPage] = await emptyHistory(fixture, bracket)
    for (let index = 0; index < GROWTH; index++) fixture.displace("g")
    const conhost = reader.route === WINDOWS_CONHOST_VIEWPORT_ROUTE
    const controlTop = conhost && (await bracket("before ED3, top", "top"))
    const control = await bracket("before ED3, pageUp", "pageUp")
    fixture.eraseHistory()
    fixture.displace("q")
    const top = await bracket("after ED3, top", "top")
    const page = await bracket("after ED3, pageUp", "pageUp")
    return async (qualify) => {
      const state = { control: control.reading, top: top.reading, page: page.reading }
      const empty = await endpoint(reader, emptyTop, emptyPage, qualify)
      if (typeof empty === "string") return todo(`history not proved empty after preparation: ${empty}`, state)
      const positive = await qualify(control)
      if (typeof positive === "string") return todo(`positive control: ${positive}`, state)
      if (positive.candidate.shift < 2) {
        return todo("positive control: history held fewer than 2 lines before ED3", state)
      }
      const both = controlTop && (await endpoint(reader, controlTop, control, qualify))
      if (typeof both === "string") return todo(`positive control: ${both}`, state)
      const controls = both ? both.evidence : [positive]
      const after = await qualify(top)
      if (typeof after === "string") return todo(after, state)
      if (after.candidate.shift > 1) {
        // A failed conhost erase must still show every line from before ED3 on both routes.
        const retained = conhost && (await endpoint(reader, { ...top, history: top.length - ctx.rows }, page, qualify))
        if (typeof retained === "string") return todo(retained, state)
        // Pre-ED3 lines are seen above the bottom: that is content, and needs no endpoint.
        return decided(
          "unsupported",
          `after ED3, top still shows ${after.candidate.shift} lines, equal to the pre-ED3 history`,
          "ED3 erases the lines above the screen",
          [...empty.evidence, ...controls, ...(retained ? retained.evidence : [after])],
          { shift: after.candidate.shift, route: reader.route },
        )
      }
      const erased = await endpoint(reader, top, page, qualify)
      if (typeof erased === "string") return todo(`ED3 result not proved at the endpoint: ${erased}`, state)
      return decided(
        "supported",
        "after ED3 and one more line, both routes show exactly that one line of history",
        "ED3 erases the lines above the screen",
        [...empty.evidence, ...controls, ...erased.evidence],
        { route: reader.route },
      )
    }
  })
}

export function heldOsc720(ctx: TermProbeSource, reader: Reader): Promise<ProbeCallbackResult> {
  return heldRow(ctx, reader, "extensions.osc720-scroll-up", async (fixture, bracket) => {
    await fixture.prepare()
    for (let index = 0; index < GROWTH; index++) fixture.displace("g")
    // Two equal pictures say nothing about a command the terminal hasn't read yet, so its position answer comes
    // first. The Page Up control asks the same question: if that alone returned the view, Page Up shows nothing.
    const answered = async () => {
      if (!(await ctx.queryCursorPosition())) throw new Error("no position answer, so the command may be unread")
    }
    // The bottom reference is taken BEFORE the trigger; only that question is written before the held crops.
    const bottom = await reader.reference("extensions.osc720-scroll-up: bottom before OSC 720")
    if (bottom.status !== "reference") {
      return () => Promise.resolve(todo(`bottom reference before OSC 720: ${bottom.reason} (${bottom.detail})`, {}))
    }
    ctx.write(OSC720_SCROLL_UP)
    try {
      await answered()
    } catch (cause) {
      const reason = cause instanceof Error ? cause.message : String(cause)
      return () => Promise.resolve(todo(`after OSC 720: ${reason}`, {}))
    }
    const held = await bracket("after OSC 720", "already-held", bottom.frame)
    return async (qualify) => {
      const targets = unchangedTargets(held.reading, bottom.frame)
      if (targets) {
        // Page Up starts on the restored screen, before any reference painting changes the fixture.
        const control = await qualify(await bracket("Page Up after OSC 720", "pageUp", undefined, answered))
        if (typeof control === "string") return todo(control, { held: held.reading })
        const { b0, held: page, b1, shift } = control.candidate
        if (!sameView(b0, bottom.frame) || !sameView(b1, bottom.frame) || sameView(page[0], bottom.frame)) {
          return todo("Page Up did not move and return to the same bottom after OSC 720", { held: held.reading })
        }
        return decidedFrames(
          "unsupported",
          `OSC 720 left the same lines visible twice. Page Up showed ${shift} earlier lines and returned to the bottom`,
          "OSC 720 scrolls the viewport up",
          [bottom.frame, ...targets, b0, ...page, b1, control.reference].map((frame) => frame.recorded),
          targets[0]?.recorded,
          {
            route: reader.route,
            bottom: bottom.frame.ref,
            held: targets.map((frame) => frame.ref),
            pageUp: page[0].ref,
            shift,
            reference: control.reference.ref,
            restored: b1.ref,
          },
        )
      }
      const seen = await qualify(held)
      if (typeof seen === "string") return todo(`OSC 720: ${seen}`, { held: held.reading })
      return decided(
        "supported",
        `OSC 720 held the view ${seen.candidate.shift} lines above the bottom, equal to the observed reference`,
        "OSC 720 scrolls the viewport up",
        [seen],
        { shift: seen.candidate.shift, route: reader.route },
      )
    }
  })
}
