/**
 * @failure Through the real app batch caller (`runProbeBatch`) and `readMuxViewportHold`, multiplexer
 *   `scrollback.viewport-hold-output` (tmux, Screen, Zellij, Herdr) either fails to grade Held/Snapped/Followed
 *   from exact first visible line numbers with each mux's delivered key/command recorded, OR grades Yes/No when
 *   any control fails (scroll-up failed, return failed, quiet hold drifted, cursor position unanswered, bottom
 *   failed to advance +1, or arbitrary drift), OR leaves copy/scroll mode active on error (#34529 Piece 43 Step 5).
 * @level l1
 * @consumer The real app batch collector (`runProbeBatch`), `readMuxViewportHold`, and `gradeMuxViewportHold`.
 * @testonly none
 */
import { afterEach, describe, expect, test, vi } from "vitest"
import { MUX_VIEWPORT_HOLD_ROUTES, parseFirstVisibleLineNumber } from "@terminfo/probe-defs"
import * as disposableReceipt from "../disposable-receipt.ts"
import { readMuxViewportHold, type MuxViewportDriver } from "../mux-viewport-hold.ts"
import * as terminalOwnership from "../owned-terminal.ts"
import { runProbeBatch } from "./unified.ts"

const originalWrite = process.stdout.write
const originalReceiptEnv = process.env.TERMINFO_DISPOSABLE_RECEIPT

afterEach(() => {
  process.stdout.write = originalWrite
  if (originalReceiptEnv === undefined) delete process.env.TERMINFO_DISPOSABLE_RECEIPT
  else process.env.TERMINFO_DISPOSABLE_RECEIPT = originalReceiptEnv
  process.stdin.removeAllListeners("data")
  vi.restoreAllMocks()
})

interface SimOptions {
  readonly mux: "tmux" | "screen" | "zellij" | "herdr"
  readonly ordinaryBehavior?: "hold" | "snap" | "follow" | "drift"
  readonly syncBehavior?: "hold" | "snap" | "follow" | "drift"
  readonly scrollFails?: boolean
  readonly returnFails?: boolean
  readonly quietDrifts?: boolean
  readonly failDsrAfterOutput?: boolean
  readonly dropNewOutputLine?: boolean
  readonly throwDuringOutput?: boolean
}

function createSimMux(options: SimOptions) {
  const rows = 24
  const lines: string[] = []
  let scrolledOffset = 0
  let inCopyMode = false
  let clockMs = 10_000
  let phaseIdx = 0
  let returnToBottomCalls = 0
  let scrollUpCalls = 0
  let dsrCount = 0

  const renderScreen = (): string => {
    const start = Math.max(0, lines.length - rows - scrolledOffset)
    const slice = lines.slice(start, start + rows)
    // Model tmux's `[0/10]` copy-mode indicator in top-right of row 0 and Screen's bottom copy-mode status line,
    // plus a foreign status line that must NEVER leak into the stored reading.
    return slice
      .map((line, idx) => {
        if (options.mux === "tmux" && inCopyMode && idx === 0) return `${line}     [0/${scrolledOffset}]`
        return line
      })
      .concat(options.mux === "screen" && inCopyMode ? ["Copy mode - Column 1 Line 1 (foreign-secret-status)"] : [])
      .join("\n")
  }

  const feedOutput = (text: string) => {
    if (text.includes("\x1bc")) {
      lines.length = 0
      scrolledOffset = 0
      inCopyMode = false
      return
    }
    const isSync = text.includes("\x1b[?2026h")
    const cleaned = text.replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, "")
    const parts = cleaned.split("\r\n")
    for (let i = 0; i < parts.length; i += 1) {
      const part = parts[i]!
      if (i === 0 && part === "") continue
      if (options.dropNewOutputLine && inCopyMode && part.includes("-L")) continue
      lines.push(part)
      if (inCopyMode && scrolledOffset > 0) {
        const behavior = isSync ? (options.syncBehavior ?? "hold") : (options.ordinaryBehavior ?? "hold")
        if (behavior === "hold") {
          scrolledOffset += 1
        } else if (behavior === "follow") {
          // Keeps distance from bottom constant -> first visible line shifts by +1
        } else if (behavior === "snap") {
          scrolledOffset = 0
          inCopyMode = false
        } else if (behavior === "drift") {
          scrolledOffset = Math.max(1, scrolledOffset - 3)
        }
      }
    }
    if (isSync) phaseIdx = 1
  }

  const driver: MuxViewportDriver = {
    mux: options.mux,
    route: MUX_VIEWPORT_HOLD_ROUTES[options.mux],
    readVisibleScreen: async () => renderScreen(),
    scrollUp: async () => {
      scrollUpCalls += 1
      if (!options.scrollFails) {
        inCopyMode = true
        scrolledOffset = Math.min(12, Math.max(0, lines.length - rows))
      }
    },
    returnToBottom: async () => {
      returnToBottomCalls += 1
      if (!options.returnFails) {
        inCopyMode = false
        scrolledOffset = 0
      }
    },
  }

  const runBatch = async () => {
    vi.spyOn(terminalOwnership, "ownedTerminalVerifiedFor").mockReturnValue(true)
    process.env.TERMINFO_DISPOSABLE_RECEIPT = "/test/disposable-receipt.json"
    vi.spyOn(disposableReceipt, "readDisposableReceipt").mockReturnValue({
      kind: "linux-xvfb-container",
      runId: "test-run",
      declaredTarget: { kind: "mux", id: options.mux, os: "linux" },
    } as never)
    vi.spyOn(disposableReceipt, "bindReceiptToRun").mockImplementation(() => {})
    const measured = {
      status: "measured" as const,
      at: "2026-12-31T08:00:00.000Z",
      rows,
      cols: 80,
      stdout: `${rows} 80\n`,
      stderr: "",
      source: "stty size on a /proc/self/fd reopen of the verified output device" as const,
    }
    process.stdout.write = ((chunk: string | Uint8Array) => {
      const text = Buffer.from(chunk).toString("utf8")
      if (text.includes("\x1b[6n")) {
        dsrCount += 1
        if (!(options.failDsrAfterOutput && inCopyMode)) {
          queueMicrotask(() => process.stdin.emit("data", Buffer.from("\x1b[24;1R")))
        }
      } else if (text.includes("\x1b[5n")) {
        queueMicrotask(() => process.stdin.emit("data", Buffer.from("\x1b[0n")))
      } else {
        feedOutput(text)
      }
      return true
    }) as typeof process.stdout.write

    return runProbeBatch({
      ids: ["scrollback.viewport-hold-output"],
      subject: { kind: "mux", id: options.mux, os: "linux", version: "1.0", outerTerminal: "kitty" },
      ownedTerminal: {
        geometrySource: measured.source,
        geometryAtGrant: measured,
        summary: "{}",
        readGeometry: async () => measured,
        dispose: async () => {},
        readMuxViewportHold: async (ctx) =>
          readMuxViewportHold({
            driver,
            ctx: {
              ...ctx,
              write: (text) => {
                if (options.throwDuringOutput && inCopyMode) throw new Error("simulated write failure")
                ctx.write(text)
              },
            },
            now: () => clockMs,
            sleep: async (ms) => {
              clockMs += ms
              if (options.quietDrifts && inCopyMode && ms >= 200) {
                scrolledOffset = 0
                inCopyMode = false
              }
            },
            randomId: () => `t${phaseIdx++}`,
            quietWaitMs: 250,
            settleMs: 20,
            pollTimeoutMs: 200,
          }),
      },
    })
  }

  return {
    runBatch,
    getScrollUpCalls: () => scrollUpCalls,
    getReturnToBottomCalls: () => returnToBottomCalls,
    isInCopyMode: () => inCopyMode,
  }
}

describe("Piece 43 Step 5: scrollback.viewport-hold-output for tmux, Screen, Zellij, Herdr", () => {
  test("parseFirstVisibleLineNumber reads exact numbered line even beside tmux copy-mode badge", () => {
    const screen = "mvht0-L0008        [0/12]\nmvht0-L0009\n"
    expect(parseFirstVisibleLineNumber(screen, "mvht0")).toEqual({ rowIndex: 0, lineNumber: 8 })
    expect(parseFirstVisibleLineNumber("unrelated text\n", "mvht0")).toBeNull()
  })

  test.each(["tmux", "screen", "zellij", "herdr"] as const)(
    "%s: through runProbeBatch grades Supported when both ordinary and synchronized output keep the exact first visible line number, records key/route, and leaks no foreign text",
    async (mux) => {
      const sim = createSimMux({ mux })
      const batch = await sim.runBatch()
      const res = batch.results.find((e) => e.featureId === "scrollback.viewport-hold-output")
      expect(res?.status, String(res?.reason)).toBe("supported")
      const obs = batch.observations.find((e) => e.featureId === "scrollback.viewport-hold-output")
      expect(obs?.note).toContain(MUX_VIEWPORT_HOLD_ROUTES[mux])
      expect(obs?.note).toContain("#8 -> #8")
      const raw = JSON.parse(batch.rawReplies["scrollback.viewport-hold-output.callbackResponse"]!)
      expect(raw.phases.ordinary.beforeOutputFirstLine).toBe(8)
      expect(raw.phases.ordinary.afterOutputFirstLine).toBe(8)
      expect(raw.phases.ordinary.bottomBeforeFirstLine).toBe(20)
      expect(raw.phases.ordinary.bottomAfterFirstLine).toBe(21)
      expect(raw.phases.synchronized.beforeOutputFirstLine).toBe(8)
      expect(raw.phases.synchronized.afterOutputFirstLine).toBe(8)
      expect(JSON.stringify(batch)).not.toContain("foreign-secret-status")
      expect(sim.isInCopyMode()).toBe(false)
    },
  )

  test("grades Unsupported when output snaps viewport to bottom or follows output by +1 line (ordinary or synchronized)", async () => {
    const snapped = await createSimMux({ mux: "screen", ordinaryBehavior: "snap" }).runBatch()
    expect(snapped.results.find((e) => e.featureId === "scrollback.viewport-hold-output")?.status).toBe("unsupported")
    expect(snapped.observations.find((e) => e.featureId === "scrollback.viewport-hold-output")?.note).toContain(
      "snapped viewport to bottom",
    )

    const followed = await createSimMux({ mux: "zellij", syncBehavior: "follow" }).runBatch()
    expect(followed.results.find((e) => e.featureId === "scrollback.viewport-hold-output")?.status).toBe("unsupported")
    expect(followed.observations.find((e) => e.featureId === "scrollback.viewport-hold-output")?.note).toContain(
      "shifted viewport forward by 1 line",
    )
  })

  test("safeguards 1-6: failed scroll-up, failed return, quiet drift, unanswered DSR, missing bottom +1, or arbitrary drift all stay Open", async () => {
    const cases: Array<[string, SimOptions, string]> = [
      ["scroll-up failed", { mux: "tmux", scrollFails: true }, "scroll-up control"],
      ["return-to-bottom failed", { mux: "tmux", returnFails: true }, "return-to-bottom control"],
      ["quiet hold drifted", { mux: "herdr", quietDrifts: true }, "quiet hold control"],
      ["DSR unanswered after output", { mux: "zellij", failDsrAfterOutput: true }, "answer cursor position"],
      ["output did not shift live bottom by +1", { mux: "screen", dropNewOutputLine: true }, "advance live bottom"],
      ["arbitrary drift after output", { mux: "herdr", ordinaryBehavior: "drift" }, "drifted"],
    ]
    for (const [label, opts, expectedReason] of cases) {
      const batch = await createSimMux(opts).runBatch()
      const res = batch.results.find((e) => e.featureId === "scrollback.viewport-hold-output")
      expect(res?.status, label).not.toBe("supported")
      expect(res?.status, label).not.toBe("unsupported")
      const why =
        batch.notTested.find((e) => e.featureId === "scrollback.viewport-hold-output")?.noObservable ??
        res?.reason ??
        ""
      expect(why, label).toContain(expectedReason)
    }
  })

  test("cleanup (Rule 9): always exits copy/scroll mode in finally even when writing throws mid-hold", async () => {
    const sim = createSimMux({ mux: "tmux", throwDuringOutput: true })
    const batch = await sim.runBatch()
    expect(sim.isInCopyMode()).toBe(false)
    expect(sim.getReturnToBottomCalls()).toBeGreaterThanOrEqual(2)
    expect(batch.results.find((e) => e.featureId === "scrollback.viewport-hold-output")?.status).toBe("probe-todo")
  })
})
