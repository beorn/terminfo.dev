/**
 * Owned Linux multiplexer viewport-hold reader (#34529 Piece 43 Step 5).
 *
 * Scrolls each multiplexer with its own delivered keys or command (tmux `Ctrl+b [` + `Page_Up` / `q`,
 * GNU Screen `Ctrl+a [` + `Ctrl+b` / `Escape`, Zellij `action page-scroll-up` / `action scroll-to-bottom`,
 * Herdr `Ctrl+b [` + `PageUp` / `q`), reads the first visible numbered line from outer Kitty's
 * `kitten @ get-text --extent screen`, verifies all three controls in both ordinary and synchronized phases,
 * and always exits copy/scroll mode in `finally`. Stores only parsed line numbers and timings (never foreign text).
 */
import { execFileSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import { dirname, join } from "node:path"
import {
  MUX_VIEWPORT_HOLD_ROUTES,
  MUX_VIEWPORT_MIN_HISTORY_LINES,
  MUX_VIEWPORT_QUIET_MIN_MS,
  parseFirstVisibleLineNumber,
  type LinuxMuxAttachmentProof,
  type MuxViewportHoldPhaseReading,
  type MuxViewportHoldReading,
  type TermProbeSource,
} from "@terminfo/probe-defs"

export interface MuxViewportDriver {
  readonly mux: "tmux" | "screen" | "zellij" | "herdr"
  readonly route: string
  readonly readVisibleScreen: () => Promise<string>
  readonly scrollUp: () => Promise<void>
  readonly returnToBottom: () => Promise<void>
  readonly assertOwned?: () => Promise<void>
}

export interface ReadMuxViewportHoldOptions {
  readonly driver: MuxViewportDriver
  readonly ctx: Pick<TermProbeSource, "rows" | "cols" | "write" | "queryCursorPosition">
  readonly randomId?: () => string
  readonly now?: () => number
  readonly sleep?: (ms: number) => Promise<void>
  readonly quietWaitMs?: number
  readonly settleMs?: number
  readonly pollTimeoutMs?: number
}

const DEFAULT_SLEEP = (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms)
  })

export async function readMuxViewportHold(options: ReadMuxViewportHoldOptions): Promise<MuxViewportHoldReading> {
  const { driver, ctx } = options
  const now = options.now ?? Date.now
  const sleep = options.sleep ?? DEFAULT_SLEEP
  const randomId = options.randomId ?? (() => randomUUID().slice(0, 8))
  const quietWaitMs = Math.max(MUX_VIEWPORT_QUIET_MIN_MS, options.quietWaitMs ?? 250)
  const settleMs = Math.max(10, options.settleMs ?? 100)
  const pollTimeoutMs = Math.max(100, options.pollTimeoutMs ?? 1500)
  const historyExtra = Math.max(20, MUX_VIEWPORT_MIN_HISTORY_LINES + 10)

  const readLine = async (nonce: string) => {
    await driver.assertOwned?.()
    const text = await driver.readVisibleScreen()
    return parseFirstVisibleLineNumber(text, nonce)
  }

  const waitForLine = async (
    nonce: string,
    predicate: (lineNumber: number) => boolean,
  ): Promise<{ readonly rowIndex: number; readonly lineNumber: number } | null> => {
    const deadline = now() + pollTimeoutMs
    let last: { readonly rowIndex: number; readonly lineNumber: number } | null = null
    while (now() <= deadline) {
      const first = await readLine(nonce)
      last = first
      if (first && predicate(first.lineNumber)) {
        await sleep(settleMs)
        const confirm = await readLine(nonce)
        if (confirm && confirm.lineNumber === first.lineNumber) return confirm
      }
      if (now() >= deadline) break
      await sleep(Math.min(50, Math.max(1, deadline - now())))
    }
    return last
  }

  const runPhase = async (synchronized: boolean): Promise<MuxViewportHoldPhaseReading> => {
    const phase = synchronized ? "synchronized" : "ordinary"
    const nonce = `mvh${randomId()}`
    const totalSeed = ctx.rows + historyExtra
    let held = false

    const ensureBottom = async () => {
      if (!held) return
      held = false
      await driver.returnToBottom()
    }

    try {
      ctx.write("\x1bc\x1b[3J\x1b[?25l\x1b[H")
      for (let i = 0; i < totalSeed; i += 1) {
        ctx.write(`${i === 0 ? "" : "\r\n"}${nonce}-L${String(i).padStart(4, "0")}`)
      }
      if (!(await ctx.queryCursorPosition())) {
        return {
          phase,
          bottomBeforeFirstLine: null,
          controlScrolledFirstLine: null,
          controlRestoredFirstLine: null,
          beforeOutputFirstLine: null,
          beforeOutputRowIndex: null,
          quietFirstLine: null,
          quietWaitMs: 0,
          positionAnswered: false,
          afterOutputFirstLine: null,
          afterOutputRowIndex: null,
          afterOutputFirstLineConfirm: null,
          bottomAfterFirstLine: null,
        }
      }

      const bottomBefore = await waitForLine(nonce, (line) => line >= MUX_VIEWPORT_MIN_HISTORY_LINES)
      const bottomBeforeFirstLine = bottomBefore?.lineNumber ?? null
      if (bottomBeforeFirstLine === null) {
        return {
          phase,
          bottomBeforeFirstLine: null,
          controlScrolledFirstLine: null,
          controlRestoredFirstLine: null,
          beforeOutputFirstLine: null,
          beforeOutputRowIndex: null,
          quietFirstLine: null,
          quietWaitMs: 0,
          positionAnswered: false,
          afterOutputFirstLine: null,
          afterOutputRowIndex: null,
          afterOutputFirstLineConfirm: null,
          bottomAfterFirstLine: null,
        }
      }

      // Control 1: positive scroll-up moves first visible line strictly above bottom, and return-to-bottom restores it.
      held = true
      await driver.scrollUp()
      const controlScrolled = await waitForLine(nonce, (line) => line < bottomBeforeFirstLine)
      await ensureBottom()
      const controlRestored = await waitForLine(nonce, (line) => line === bottomBeforeFirstLine)

      // Actual hold before output + Control 3 (quiet hold without output).
      held = true
      await driver.scrollUp()
      const beforeOutput = await waitForLine(nonce, (line) => line < bottomBeforeFirstLine)
      const quietStart = now()
      await sleep(quietWaitMs)
      const quietElapsed = Math.max(0, now() - quietStart)
      const quietRead = await readLine(nonce)

      // Output + Control 2 (cursor position confirms mux processed the output before reading).
      const nextTag = `${nonce}-L${String(totalSeed).padStart(4, "0")}`
      ctx.write(`${synchronized ? "\x1b[?2026h" : ""}\r\n${nextTag}${synchronized ? "\x1b[?2026l" : ""}`)
      const positionAnswered = Boolean(await ctx.queryCursorPosition())

      await sleep(settleMs)
      const after1 = await readLine(nonce)
      await sleep(settleMs)
      const after2 = await readLine(nonce)

      await ensureBottom()
      const bottomAfter = await waitForLine(nonce, (line) => line === bottomBeforeFirstLine + 1)

      return {
        phase,
        bottomBeforeFirstLine,
        controlScrolledFirstLine: controlScrolled?.lineNumber ?? null,
        controlRestoredFirstLine: controlRestored?.lineNumber ?? null,
        beforeOutputFirstLine: beforeOutput?.lineNumber ?? null,
        beforeOutputRowIndex: beforeOutput?.rowIndex ?? null,
        quietFirstLine: quietRead?.lineNumber ?? null,
        quietWaitMs: quietElapsed,
        positionAnswered,
        afterOutputFirstLine: after1?.lineNumber ?? null,
        afterOutputRowIndex: after1?.rowIndex ?? null,
        afterOutputFirstLineConfirm: after2?.lineNumber ?? null,
        bottomAfterFirstLine: bottomAfter?.lineNumber ?? null,
      }
    } finally {
      await ensureBottom()
    }
  }

  try {
    const ordinary = await runPhase(false)
    const synchronized: MuxViewportHoldPhaseReading = ordinary.positionAnswered
      ? await runPhase(true)
      : {
          phase: "synchronized",
          bottomBeforeFirstLine: null,
          controlScrolledFirstLine: null,
          controlRestoredFirstLine: null,
          beforeOutputFirstLine: null,
          beforeOutputRowIndex: null,
          quietFirstLine: null,
          quietWaitMs: 0,
          positionAnswered: false,
          afterOutputFirstLine: null,
          afterOutputRowIndex: null,
          afterOutputFirstLineConfirm: null,
          bottomAfterFirstLine: null,
        }
    return {
      mux: driver.mux,
      route: driver.route,
      phases: { ordinary, synchronized },
    }
  } catch (error) {
    return {
      unavailable: `multiplexer viewport hold reader failed: ${error instanceof Error ? error.message : String(error)}`,
      route: driver.route,
    }
  }
}

/**
 * Construct the owned Linux Kitty outer-terminal driver for all four multiplexers (`tmux`, `screen`, `zellij`, `herdr`).
 * Reads the visible screen text from Kitty's own socket (`kitten @ get-text --extent screen`) and triggers each mux's
 * delivered copy/scroll mode keys or CLI actions.
 */
export function createLinuxKittyMuxViewportDriver(input: {
  readonly proof: LinuxMuxAttachmentProof
  readonly kittyExecutablePath: string
  readonly kittySocket: string
  readonly kittyWindowId?: string
  readonly assertOwned: () => Promise<void>
}): MuxViewportDriver {
  const { proof, kittyExecutablePath, kittySocket, kittyWindowId, assertOwned } = input
  const kitten = join(dirname(kittyExecutablePath), "kitten")
  const matchArgs = kittyWindowId ? ["--match", `id:${kittyWindowId}`] : []
  const runKitten = (...args: string[]): string =>
    execFileSync(kitten, ["@", "--to", kittySocket, ...args], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 5000,
      maxBuffer: 4 * 1024 * 1024,
    })

  const sendText = async (text: string) => {
    await assertOwned()
    runKitten("send-text", ...matchArgs, "--", text)
  }
  const sendKey = async (key: string) => {
    await assertOwned()
    runKitten("send-key", ...matchArgs, key)
  }

  const mux = proof.mux
  const route = MUX_VIEWPORT_HOLD_ROUTES[mux]

  if (mux === "zellij") {
    const zellijEnv = { ...process.env, ZELLIJ_SOCKET_DIR: dirname(dirname(proof.socketPath)) }
    const runZellij = async (...args: string[]) => {
      await assertOwned()
      execFileSync(proof.executable.path, ["--session", proof.session, "action", ...args], {
        env: zellijEnv,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
        timeout: 5000,
      })
    }
    return {
      mux,
      route,
      assertOwned,
      readVisibleScreen: async () => runKitten("get-text", "--extent", "screen", ...matchArgs),
      scrollUp: () => runZellij("page-scroll-up"),
      returnToBottom: () => runZellij("scroll-to-bottom"),
    }
  }

  if (mux === "screen") {
    return {
      mux,
      route,
      assertOwned,
      readVisibleScreen: async () => runKitten("get-text", "--extent", "screen", ...matchArgs),
      scrollUp: async () => {
        await sendText("\x01[")
        await DEFAULT_SLEEP(100)
        await sendText("\x02")
      },
      returnToBottom: async () => {
        await sendText("\x1b")
      },
    }
  }

  // tmux 3.8a and Herdr 0.9.5 both ship with default prefix Ctrl+b, copy mode `prefix+[`, PageUp, and `q` to exit.
  return {
    mux,
    route,
    assertOwned,
    readVisibleScreen: async () => runKitten("get-text", "--extent", "screen", ...matchArgs),
    scrollUp: async () => {
      await sendText("\x02[")
      await DEFAULT_SLEEP(100)
      await sendKey("page_up")
    },
    returnToBottom: async () => {
      await sendText("q")
    },
  }
}
