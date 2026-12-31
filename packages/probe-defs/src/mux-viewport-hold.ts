/**
 * Pure grading rules for multiplexer `scrollback.viewport-hold-output` (#34529 Piece 43 Step 5).
 *
 * Rules:
 * - Scroll with each multiplexer's own delivered keys or command (copy mode in tmux/Screen/Herdr counts;
 *   the record names the exact key/command).
 * - Read the FIRST VISIBLE LINE by its number before and after output (not only "picture changed").
 * - Three controls in both ordinary and synchronized (mode 2026) phases:
 *   1. Positive scroll-up moves the first visible line to a strictly smaller number and return-to-bottom restores it.
 *   2. Quiet hold without output keeps the exact same first visible line number (>= 200ms).
 *   3. Output is processed (cursor position answer) and shifts the live bottom's first visible line by +1.
 * - Held = exact same first visible line number after output as before; followed (+1) or snapped (bottomAfter) = No;
 *   any failed control or unexplained drift = Open.
 */
import { decidedOn } from "./deciding-calls.ts"
import { notTestedResult } from "./helpers.ts"
import type { MuxViewportHoldPhaseReading, MuxViewportHoldReading, ProbeCallbackResult } from "./types.ts"

export const MUX_VIEWPORT_HOLD_ROUTES = {
  tmux: "tmux delivered copy-mode keys (Ctrl+b [ then Page_Up; exit with q)",
  screen: "GNU Screen delivered copy-mode keys (Ctrl+a [ then Ctrl+b; exit with Escape)",
  zellij: "Zellij delivered scroll commands (zellij action page-scroll-up; return with zellij action scroll-to-bottom)",
  herdr: "Herdr delivered copy-mode keys (Ctrl+b [ then PageUp; exit with q)",
} as const

export const MUX_VIEWPORT_QUIET_MIN_MS = 200
export const MUX_VIEWPORT_MIN_HISTORY_LINES = 10

/** Extract the first visible fixture line number from visible screen text, ignoring overlays like tmux `[0/10]`. */
export function parseFirstVisibleLineNumber(
  screenText: string,
  nonce: string,
): { readonly rowIndex: number; readonly lineNumber: number } | null {
  const escaped = nonce.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
  const pattern = new RegExp(`(?:^|[^A-Za-z0-9_-])${escaped}-L(\\d{4})(?:$|[^0-9])`)
  const rows = screenText.replace(/\r\n/g, "\n").split("\n")
  for (let rowIndex = 0; rowIndex < rows.length; rowIndex += 1) {
    const match = pattern.exec(rows[rowIndex]!)
    if (match) {
      return { rowIndex, lineNumber: Number.parseInt(match[1]!, 10) }
    }
  }
  return null
}

type PhaseOutcome = "held" | "followed" | "snapped" | "drift"

function validateAndClassifyPhase(
  phase: MuxViewportHoldPhaseReading,
): { readonly ok: true; readonly outcome: PhaseOutcome } | { readonly ok: false; readonly reason: string } {
  const tag = phase.phase
  if (phase.bottomBeforeFirstLine === null || phase.bottomBeforeFirstLine < MUX_VIEWPORT_MIN_HISTORY_LINES) {
    return {
      ok: false,
      reason: `${tag}: bottom first visible line (${String(phase.bottomBeforeFirstLine)}) did not establish at least ${MUX_VIEWPORT_MIN_HISTORY_LINES} lines of scrollback`,
    }
  }
  if (phase.controlScrolledFirstLine === null || phase.controlScrolledFirstLine >= phase.bottomBeforeFirstLine) {
    return {
      ok: false,
      reason: `${tag}: scroll-up control did not move first visible line above bottom (${String(phase.controlScrolledFirstLine)} vs ${phase.bottomBeforeFirstLine})`,
    }
  }
  if (phase.controlRestoredFirstLine !== phase.bottomBeforeFirstLine) {
    return {
      ok: false,
      reason: `${tag}: return-to-bottom control read line ${String(phase.controlRestoredFirstLine)} instead of ${phase.bottomBeforeFirstLine}`,
    }
  }
  if (phase.beforeOutputFirstLine === null || phase.beforeOutputFirstLine >= phase.bottomBeforeFirstLine) {
    return {
      ok: false,
      reason: `${tag}: actual scroll-up before output did not move first visible line above bottom (${String(phase.beforeOutputFirstLine)} vs ${phase.bottomBeforeFirstLine})`,
    }
  }
  if (phase.quietWaitMs < MUX_VIEWPORT_QUIET_MIN_MS || phase.quietFirstLine !== phase.beforeOutputFirstLine) {
    return {
      ok: false,
      reason: `${tag}: quiet hold control (${phase.quietWaitMs}ms) did not stay on line ${phase.beforeOutputFirstLine} (saw ${String(phase.quietFirstLine)})`,
    }
  }
  if (!phase.positionAnswered) {
    return { ok: false, reason: `${tag}: multiplexer did not answer cursor position after writing output` }
  }
  if (phase.bottomAfterFirstLine !== phase.bottomBeforeFirstLine + 1) {
    return {
      ok: false,
      reason: `${tag}: new output did not advance live bottom from line ${phase.bottomBeforeFirstLine} to ${phase.bottomBeforeFirstLine + 1} (saw ${String(phase.bottomAfterFirstLine)})`,
    }
  }
  if (phase.afterOutputFirstLine === null || phase.afterOutputFirstLine !== phase.afterOutputFirstLineConfirm) {
    return {
      ok: false,
      reason: `${tag}: post-output first visible line did not settle (${String(phase.afterOutputFirstLine)} vs ${String(phase.afterOutputFirstLineConfirm)})`,
    }
  }
  if (phase.afterOutputFirstLine === phase.beforeOutputFirstLine) {
    return { ok: true, outcome: "held" }
  }
  if (phase.afterOutputFirstLine === phase.bottomAfterFirstLine) {
    return { ok: true, outcome: "snapped" }
  }
  if (phase.afterOutputFirstLine === phase.beforeOutputFirstLine + 1) {
    return { ok: true, outcome: "followed" }
  }
  return { ok: true, outcome: "drift" }
}

function decision(pass: boolean, expected: string, reading: MuxViewportHoldReading, note: string): ProbeCallbackResult {
  const observed = JSON.stringify(reading)
  return decidedOn(
    { read: reading },
    {
      pass,
      response: observed,
      note,
      observation: {
        outcome: pass ? "supported" : "unsupported",
        assertionType: "parser_state",
        note,
      },
      assertions: [
        {
          assertionType: "parser_state",
          kind: pass ? "positive" : "negative",
          expected,
          observed,
        },
      ],
    },
  )
}

export function gradeMuxViewportHold(reading: MuxViewportHoldReading): ProbeCallbackResult {
  const open = (reason: string) => notTestedResult(`Open: ${reason}`, reading)
  if ("unavailable" in reading) return open(reading.unavailable)
  if (!reading.route || reading.route !== MUX_VIEWPORT_HOLD_ROUTES[reading.mux]) {
    return open(`unrecognized multiplexer viewport route (${reading.route || "empty"})`)
  }
  const ordinary = validateAndClassifyPhase(reading.phases.ordinary)
  if (!ordinary.ok) return open(ordinary.reason)
  const synchronized = validateAndClassifyPhase(reading.phases.synchronized)
  if (!synchronized.ok) return open(synchronized.reason)

  if (ordinary.outcome === "drift" || synchronized.outcome === "drift") {
    const which = ordinary.outcome === "drift" ? reading.phases.ordinary : reading.phases.synchronized
    return open(
      `${which.phase}: first visible line drifted from ${which.beforeOutputFirstLine} to ${which.afterOutputFirstLine} (neither held, followed +1, nor snapped to ${which.bottomAfterFirstLine})`,
    )
  }

  const expected =
    "ordinary and synchronized output keep the exact same first visible line number while scrolled back; snapping to bottom or following output by 1 line does not"
  if (ordinary.outcome === "held" && synchronized.outcome === "held") {
    const o = reading.phases.ordinary
    const s = reading.phases.synchronized
    return decision(
      true,
      expected,
      reading,
      `${reading.route}: first visible line stayed on #${o.beforeOutputFirstLine} -> #${o.afterOutputFirstLine} (ordinary) and #${s.beforeOutputFirstLine} -> #${s.afterOutputFirstLine} (synchronized) while bottom advanced +1`,
    )
  }
  const failedPhase = ordinary.outcome !== "held" ? reading.phases.ordinary : reading.phases.synchronized
  const failedOutcome = ordinary.outcome !== "held" ? ordinary.outcome : synchronized.outcome
  return decision(
    false,
    expected,
    reading,
    `${reading.route}: ${failedPhase.phase} output ${failedOutcome === "snapped" ? "snapped viewport to bottom" : "shifted viewport forward by 1 line"} (first visible line #${failedPhase.beforeOutputFirstLine} -> #${failedPhase.afterOutputFirstLine}, live bottom #${failedPhase.bottomAfterFirstLine})`,
  )
}
