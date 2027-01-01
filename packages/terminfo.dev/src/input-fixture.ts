import { type InputFixture, restoreRefused, type TermProbeSource } from "@terminfo/probe-defs"

/** Where a click or drag starts and where a drag releases, in owned-window pixels. */
export interface PointerAim {
  readonly click: { readonly x: number; readonly y: number }
  readonly release: { readonly x: number; readonly y: number }
  /** The second point the proof clicks; without it, one in the opposite quarter of the text grid. */
  readonly far?: { readonly x: number; readonly y: number }
}

type PointerPoint = PointerAim["release"]

/**
 * An input whose drags end somewhere else than the drag before: an app may report movement only when the cell changes,
 * and then a second drag to the same cell looks like one without movement. A proof names the end it expects.
 */
export type DraggingInput = InputFixture & { injectDrag?(button: 1, end?: PointerPoint): Promise<void> }

export const DEFAULT_AIM: PointerAim = { click: { x: 400, y: 300 }, release: { x: 450, y: 300 } }

/**
 * Minimum gap in milliseconds between consecutive primary-button pointer gestures (`injectClick(1)`
 * and `injectDrag(1)`), so a control click and a target click on the same cell never fall inside
 * tmux's 300 ms `DOUBLE_CLICK_TIME` window and read as `DoubleClick1Pane`/`TripleClick1Pane` (#33990, @cto e387bb82).
 */
export const SINGLE_CLICK_SPACING_MS = 350

/** The only buttons an adapter may click: 1 primary, 4 wheel up, 5 wheel down. */
export type InputButton = 1 | 4 | 5

/** The owned window's frame, in the mechanism's own pixel space (window pixels on Linux, screen points on macOS). */
export interface OwnedFrame {
  x: number
  y: number
  width: number
  height: number
}

/**
 * The platform operations an input adapter delegates to. One adapter body (`createInjectedInput`)
 * runs against either mechanism - XTEST through xdotool on Linux, CGEvent through the built helper on
 * macOS - so button numbering, wheel 4/5, the click trajectory and the drag sequence are written
 * once and proven once by `input-contract.ts`, never copied per platform (@cto 2026-11-11, 33574 C2).
 */
export interface InputMechanism {
  /** Make the owned window the input target, refusing by name when that cannot be verified. */
  focus(): Promise<void>
  /** The owned window's frame; the adapter bounds-checks a pointer against its size. */
  geometry(): Promise<OwnedFrame>
  /**
   * Move the pointer into the owned window. `verifyPointer` asks the mechanism to read the pointer
   * back and refuse a different window; `dragged` asks for button-drag motion when the platform
   * distinguishes it from buttonless motion.
   */
  moveTo(x: number, y: number, options: { verifyPointer: boolean; dragged: boolean }): Promise<void>
  click(button: InputButton): Promise<void>
  press(button: InputButton): Promise<void>
  release(button: InputButton): Promise<void>
  key(keys: string): Promise<void>
  /** A primary-button drag in one post; without it a drag is press, move and release. */
  drag?(from: { x: number; y: number }, to: { x: number; y: number }): Promise<void>
}

/** The two points drags end at: where the aim releases, and halfway there. */
function dragEnds({ click, release }: PointerAim): readonly [PointerPoint, PointerPoint] {
  return [release, { x: Math.round((click.x + release.x) / 2), y: release.y }]
}

/**
 * The one adapter body both platforms run: focus, place the pointer inside the owned window, then
 * act. `label` names the mechanism in refusals ("XTEST", "CGEvent").
 * Two inputs for one window share `dragged`, so that neither drags to the cell the other one just did.
 */
export function createInjectedInput(
  mechanism: InputMechanism,
  label: string,
  aim = DEFAULT_AIM,
  dragged: { end?: PointerPoint } = {},
): DraggingInput {
  let lastPrimaryButtonAt: number | undefined

  async function waitForSingleClickWindow(): Promise<void> {
    if (lastPrimaryButtonAt === undefined) return
    const remaining = lastPrimaryButtonAt + SINGLE_CLICK_SPACING_MS - Date.now()
    if (remaining > 0) {
      await new Promise<void>((resolve) => {
        setTimeout(resolve, remaining)
      })
    }
  }

  async function preparePointer(position: { x: number; y: number }): Promise<void> {
    await mechanism.focus()
    const frame = await mechanism.geometry()
    if (position.x < 1 || position.y < 1 || position.x >= frame.width || position.y >= frame.height) {
      throw new Error(
        `requested pointer ${position.x},${position.y} is outside the owned window ${frame.width}x${frame.height}; refusing the click`,
      )
    }
    await mechanism.moveTo(position.x, position.y, { verifyPointer: true, dragged: false })
  }

  return {
    mechanism: label,
    async injectKey(keys: string) {
      if (keys.length === 0) throw new Error(`${label} key injection requires a nonempty keysym`)
      await mechanism.focus()
      await mechanism.key(keys)
    },
    async injectClick(button: InputButton, position?: { x: number; y: number }) {
      await preparePointer(position ?? aim.click)
      if (button === 1) await waitForSingleClickWindow()
      try {
        await mechanism.click(button)
      } finally {
        if (button === 1) lastPrimaryButtonAt = Date.now()
      }
    },
    async injectMove(x: number, y: number) {
      await mechanism.focus()
      await mechanism.moveTo(x, y, { verifyPointer: false, dragged: false })
    },
    async injectDrag(button: 1 = 1, end?: PointerPoint) {
      const [release, halfway] = dragEnds(aim)
      const to = end ?? (dragged.end?.x === release.x && dragged.end.y === release.y ? halfway : release)
      dragged.end = to
      await preparePointer(aim.click)
      await waitForSingleClickWindow()
      try {
        if (mechanism.drag) return await mechanism.drag(aim.click, to)
        await mechanism.press(button)
        await mechanism.moveTo(to.x, to.y, { verifyPointer: false, dragged: true })
        await mechanism.release(button)
      } finally {
        lastPrimaryButtonAt = Date.now()
      }
    },
  }
}

/** Where the run's measured text grid lies in its own window, in window points (one point is one captured pixel). */
export interface PointerGrid {
  readonly origin: { readonly x: number; readonly y: number }
  readonly cell: { readonly width: number; readonly height: number }
  readonly cols: number
  readonly rows: number
  readonly aim?: PointerAim
}

export type PointerTerminal = Required<Pick<TermProbeSource, "write" | "queryCursorPosition" | "readInjected">> & {
  readonly query?: TermProbeSource["query"]
}

export interface GridSize {
  readonly cols: number
  readonly rows: number
}

/** Query the terminal's text-grid size in cells via CSI 18 t (`\x1b[8;rows;colst`). */
export async function queryGridSize(terminal: PointerTerminal): Promise<GridSize | null> {
  if (!terminal.query) return null
  const match = await terminal.query("\x1b[18t", /\x1b\[8;(\d+);(\d+)t/, 2000)
  if (!match) return null
  const rows = Number(match[1])
  const cols = Number(match[2])
  return Number.isInteger(rows) && rows > 0 && Number.isInteger(cols) && cols > 0 ? { cols, rows } : null
}

/** The point every test clicks and a second one far from it, each with the cell the measured grid puts there. */
function proofPoints(grid: PointerGrid) {
  const { origin, cell, cols, rows, aim = DEFAULT_AIM } = grid
  const size = `the measured text grid of ${cols}x${rows} cells at ${origin.x},${origin.y}`
  const inGrid = ({ x, y }: { readonly x: number; readonly y: number }) => {
    const column = Math.floor((x - origin.x) / cell.width) + 1
    const row = Math.floor((y - origin.y) / cell.height) + 1
    if (column < 1 || column > cols || row < 1 || row > rows) {
      throw new Error(`the point the tests click, ${x},${y}, lies outside ${size}`)
    }
    return { x, y, column, row }
  }
  const farFrom = (at: number, count: number) => Math.ceil((at > count / 2 ? 0.25 : 0.75) * count)
  const click = inGrid(aim.click)
  const far = inGrid(
    aim.far ?? {
      x: Math.floor(origin.x + (farFrom(click.column, cols) - 0.5) * cell.width),
      y: Math.floor(origin.y + (farFrom(click.row, rows) - 0.5) * cell.height),
    },
  )
  if (Math.abs(far.column - click.column) < 4 || Math.abs(far.row - click.row) < 4) {
    throw new Error(`${size} is too small for two points far enough apart`)
  }
  return [click, far]
}

type ProofPoint = ReturnType<typeof proofPoints>[number]

/** What came back for one point, with the cell it names; more than one cell away from the aim is refused. */
function landed(what: string, target: ProofPoint, column: string, row: string): string {
  const aimed = `${what} at ${target.x},${target.y} aimed at cell ${target.column},${target.row} arrived in cell ${column},${row}`
  if (Math.abs(Number(column) - target.column) > 1 || Math.abs(Number(row) - target.row) > 1) throw new Error(aimed)
  return aimed
}

/** A click goes through the window system and can overtake what was written just before it (#44175 A). */
async function applied(terminal: PointerTerminal): Promise<void> {
  if ((await terminal.queryCursorPosition()) === null) throw new Error("the position question got no answer")
}

/** Switch this proof's mouse reports off. If that can't even be written, the run ends: they would stay on. */
function reportsOff(terminal: PointerTerminal, bytes: string): void {
  try {
    terminal.write(bytes)
  } catch (error) {
    throw restoreRefused("the mouse reports couldn't be switched off again, so the run stops", error)
  }
}

/**
 * Prove that this run's clicks arrive where they are aimed (#30723, @cto 3acd596a), in the window the tests use:
 * 1. with mouse reports on, a click at each of two points far apart comes back as a press and a release of button 0,
 *    in the cell that lies at that point, at most one off in each direction;
 * 2. with mouse reports off, the same click followed by a key brings the key alone.
 * The first point is the one every test clicks. Returns what was seen; throws with the reason when one part is missing.
 */
export async function provePointer(
  input: Pick<InputFixture, "injectClick" | "injectKey">,
  terminal: PointerTerminal,
  grid: PointerGrid,
): Promise<string> {
  const seen: string[] = []
  try {
    terminal.write("\x1b[?1002l\x1b[?1003l\x1b[?1000h\x1b[?1006h")
    for (const target of proofPoints(grid)) {
      let raw = ""
      // Only silence is tried again; a report from a wrong place is final.
      for (let attempt = 1; attempt <= 3 && raw === ""; attempt++) {
        await applied(terminal)
        raw = (
          await terminal.readInjected(/^\x1b\[<0;\d+;\d+M\x1b\[<0;\d+;\d+m$/, 2000, () =>
            input.injectClick(1, { x: target.x, y: target.y }),
          )
        ).raw
      }
      const report = /^\x1b\[<0;(\d+);(\d+)M\x1b\[<0;\1;\2m$/.exec(raw)
      if (!report) {
        const came = raw === "" ? "nothing" : JSON.stringify(raw)
        throw new Error(`a click at ${target.x},${target.y} came back as ${came}`)
      }
      seen.push(landed("a click", target, report[1]!, report[2]!))
    }
    terminal.write("\x1b[?1006l\x1b[?1000l")
    await applied(terminal)
    const quiet = await terminal.readInjected(/a$/, 2000, async () => {
      await input.injectClick(1)
      await input.injectKey("a")
    })
    if (quiet.raw !== "a") {
      throw new Error(`with mouse reports off, a click and the key a came back as ${JSON.stringify(quiet.raw)}`)
    }
    return `${seen.join("; ")}; with mouse reports off, the same click and the key a brought the key alone`
  } finally {
    reportsOff(terminal, "\x1b[?1006l\x1b[?1000l")
  }
}

export interface AltScreenShift {
  readonly dCol: number
  readonly dRow: number
  readonly grid: PointerGrid
  readonly summary: string
}

const MAX_ALT_SCREEN_SHIFT_CELLS = 3

/**
 * Measure a uniform cell shift on the second screen (#34529 Piece 98): click the two normal-screen
 * target points under 1000+1006, require each to land within 3 cells per axis AND both to shift by
 * the exact same `(dCol, dRow)`, then return a shifted `PointerGrid` so `proveMove` and `proveDrag`
 * keep the strict 1-cell limit against the measured second-screen origin.
 */
export async function proveAltScreenShift(
  input: Pick<InputFixture, "injectClick">,
  terminal: PointerTerminal,
  grid: PointerGrid,
  altSize: GridSize | null,
): Promise<AltScreenShift> {
  if (!altSize) throw new Error("the second screen didn't say how large it is")
  const targets = proofPoints(grid)
  // These very two points must fit into the size the second screen gives for itself, before anything is clicked there.
  const aim = { ...(grid.aim ?? DEFAULT_AIM), far: { x: targets[1]!.x, y: targets[1]!.y } }
  proofPoints({ ...grid, cols: altSize.cols, rows: altSize.rows, aim })
  const measured: { target: ProofPoint; col: number; row: number; dCol: number; dRow: number }[] = []
  try {
    terminal.write("\x1b[?1002l\x1b[?1003l\x1b[?1000h\x1b[?1006h")
    for (const target of targets) {
      let raw = ""
      for (let attempt = 1; attempt <= 3 && raw === ""; attempt++) {
        await applied(terminal)
        raw = (
          await terminal.readInjected(/^\x1b\[<0;\d+;\d+M\x1b\[<0;\d+;\d+m$/, 2000, () =>
            input.injectClick(1, { x: target.x, y: target.y }),
          )
        ).raw
      }
      const report = /^\x1b\[<0;(\d+);(\d+)M\x1b\[<0;\1;\2m$/.exec(raw)
      if (!report) {
        const came = raw === "" ? "nothing" : JSON.stringify(raw)
        throw new Error(`second-screen click at ${target.x},${target.y} came back as ${came}`)
      }
      const col = Number(report[1])
      const row = Number(report[2])
      const dCol = col - target.column
      const dRow = row - target.row
      if (Math.abs(dCol) > MAX_ALT_SCREEN_SHIFT_CELLS || Math.abs(dRow) > MAX_ALT_SCREEN_SHIFT_CELLS) {
        throw new Error(
          `second-screen shift at ${target.x},${target.y} (${dCol} cols, ${dRow} rows) exceeds ${MAX_ALT_SCREEN_SHIFT_CELLS} cells: aimed at cell ${target.column},${target.row} arrived in cell ${col},${row}`,
        )
      }
      measured.push({ target, col, row, dCol, dRow })
    }
  } finally {
    reportsOff(terminal, "\x1b[?1006l\x1b[?1000l")
  }
  const [first, second] = measured as [(typeof measured)[number], (typeof measured)[number]]
  if (first.dCol !== second.dCol || first.dRow !== second.dRow) {
    throw new Error(
      `second-screen shifts disagreed: ${first.dCol},${first.dRow} at ${first.target.x},${first.target.y} (${first.col},${first.row} for ${first.target.column},${first.target.row}) vs ${second.dCol},${second.dRow} at ${second.target.x},${second.target.y} (${second.col},${second.row} for ${second.target.column},${second.target.row})`,
    )
  }
  const { dCol, dRow } = first
  const shiftedOrigin = {
    x: grid.origin.x - dCol * grid.cell.width,
    y: grid.origin.y - dRow * grid.cell.height,
  }
  const shiftedGrid: PointerGrid = {
    origin: shiftedOrigin,
    cell: grid.cell,
    cols: altSize.cols,
    rows: altSize.rows,
    aim,
  }
  // The cells that answered must lie inside the size the second screen gave, too.
  proofPoints(shiftedGrid)
  const signed = (n: number) => (n >= 0 ? `+${n}` : `${n}`)
  const summary =
    `shift ${signed(dCol)} cols, ${signed(dRow)} rows ` +
    `(origin ${shiftedOrigin.x},${shiftedOrigin.y} from ${grid.origin.x},${grid.origin.y}; ` +
    `${first.target.x},${first.target.y} ${first.target.column},${first.target.row}->${first.col},${first.row}; ` +
    `${second.target.x},${second.target.y} ${second.target.column},${second.target.row}->${second.col},${second.row})`
  return { dCol, dRow, grid: shiftedGrid, summary }
}

/**
 * Prove that a move without a button arrives where it is aimed, after `provePointer`: with every movement reported
 * (1003), one move to the far point and a key bring a movement report from the cell there, at most one off, and the
 * key. A terminal without 1003 fails here too, so its silence stays unmeasured instead of reading as a missing feature.
 */
export async function proveMove(
  input: Pick<InputFixture, "injectKey" | "injectMove">,
  terminal: PointerTerminal,
  grid: PointerGrid,
  host?: "conhost",
): Promise<string> {
  const { injectMove } = input
  const points = proofPoints(grid)
  const far = points[1]!
  if (!injectMove) throw new Error("this route has no move")
  const move = async (target: ProofPoint) => {
    const { raw } = await terminal.readInjected(/a$/, 2000, async () => {
      await injectMove(target.x, target.y)
      await input.injectKey("a")
    })
    return raw
  }
  try {
    terminal.write("\x1b[?1003h\x1b[?1006h")
    await applied(terminal)
    // Conhost 10.0.26100.34029 reported 35;90;8m for a buttonless move (52813720456).
    // Require code 35 at both points and silence on the same move with tracking off.
    const motion =
      host === "conhost"
        ? /^(?:\x1b\[<35;\d+;\d+[Mm])*\x1b\[<35;(\d+);(\d+)[Mm]a$/
        : /^(?:\x1b\[<35;\d+;\d+M)*\x1b\[<35;(\d+);(\d+)Ma$/
    const seen: string[] = []
    for (const target of host === "conhost" ? [far, points[0]!] : [far]) {
      const raw = await move(target)
      const report = motion.exec(raw)
      if (!report)
        throw new Error(`a move to ${target.x},${target.y} and the key a came back as ${JSON.stringify(raw)}`)
      seen.push(landed("a move", target, report[1]!, report[2]!))
    }
    if (host === "conhost") {
      terminal.write("\x1b[?1003l")
      await applied(terminal)
      const quiet = await move(far)
      if (quiet !== "a") throw new Error(`a move with tracking off and the key a came back as ${JSON.stringify(quiet)}`)
      seen.push("with movement reports off, the same move and the key a brought the key alone")
    }
    return seen.join("; ")
  } finally {
    reportsOff(terminal, "\x1b[?1006l\x1b[?1003l")
  }
}

/** Where a drag begins and the two points it can end at, with the cells they are aimed at. */
function dragPoints(grid: PointerGrid): { from: ProofPoint; ends: readonly [ProofPoint, ProofPoint] } {
  const from = proofPoints(grid)[0]!
  const aimed = (end: PointerPoint): ProofPoint => ({
    ...end,
    column: Math.floor((end.x - grid.origin.x) / grid.cell.width) + 1,
    row: from.row,
  })
  const [release, halfway] = dragEnds(grid.aim ?? DEFAULT_AIM)
  return { from, ends: [aimed(release), aimed(halfway)] }
}

/**
 * Prove that a drag arrives as one, after `provePointer`: with every movement reported (1003), it must come back as a
 * press in the cell the tests click, movement with the button held, and a release in the cell the drag aims at, each at
 * most one off and the two cells different. Only then can a release without movement mean that 1002 is missing.
 */
export async function proveDrag(
  input: Pick<DraggingInput, "injectDrag">,
  terminal: PointerTerminal,
  grid: PointerGrid,
): Promise<string> {
  const { injectDrag } = input
  if (!injectDrag) throw new Error("this route has no drag")
  const {
    from,
    ends: [to],
  } = dragPoints(grid)
  try {
    terminal.write("\x1b[?1003h\x1b[?1006h")
    await applied(terminal)
    const { raw } = await terminal.readInjected(/\x1b\[<0;\d+;\d+m$/, 2000, () => injectDrag(1, to))
    // The classic console ends a movement without a button in m, like a release.
    const report = /^(?:\x1b\[<35;\d+;\d+[Mm])*\x1b\[<0;(\d+);(\d+)M(?:\x1b\[<32;\d+;\d+M)+\x1b\[<0;(\d+);(\d+)m$/.exec(
      raw,
    )
    if (!report)
      throw new Error(`a drag from ${from.x},${from.y} to ${to.x},${to.y} came back as ${JSON.stringify(raw)}`)
    if (report[1] === report[3]) throw new Error(`a drag began and ended in column ${report[1]}`)
    return `${landed("a press", from, report[1]!, report[2]!)}; ${landed("its release", to, report[3]!, report[4]!)}`
  } finally {
    reportsOff(terminal, "\x1b[?1006l\x1b[?1003l")
  }
}
