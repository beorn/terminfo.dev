/**
 * Tests for Terminal.app 2.15 prompt-mark visual reader (OSC 133 A, 133 P, 633 A — #34529 Piece 45 point 2).
 *
 * Exercises the real caller (`runProbeBatch` -> `extensions.ts` -> `terminalAppPromptMarkResult`) and verifies:
 * - No with exact card "Terminal can mark prompt lines, but not by this command." when own marks show and OSCs don't;
 * - Yes when own marks and both target rows show and made-up Z shows none;
 * - Every safeguard mutation turns the verdict open (`probe-todo`), never a false Yes or No;
 * - Cursor visibility (`\x1b[?25h`) is restored even when a capture throws.
 */
import { createHash } from "node:crypto"
import { afterEach, describe, expect, it, vi } from "vitest"
import {
  TERMINAL_APP_NO_MARK_CARD,
  TERMINAL_APP_PROMPT_MARK_FEATURES,
  type ObservationFrame,
} from "@terminfo/probe-defs"
import * as terminalOwnership from "./owned-terminal.ts"
import { parseObservation } from "../../run-parser/src/observations.ts"
import { runProbeBatch, type ProbeCapture } from "./probes/unified.ts"

const OWNED_TERMINAL = {
  geometrySource: "stty size on test PTY",
  geometryAtGrant: { measured: true as const, rows: 30, cols: 100, source: "stty size on test PTY" },
  summary: "{}",
  readGeometry: async () => ({ measured: true as const, rows: 30, cols: 100, source: "stty size on test PTY" }),
  dispose: async () => {},
}

const digest = (tag: string) => `sha256:${createHash("sha256").update(tag).digest("hex")}`

afterEach(() => {
  vi.restoreAllMocks()
})

interface SimOptions {
  readonly ownStartWorks?: boolean
  readonly ownEndWorks?: boolean
  readonly targetRow1Shows?: boolean
  readonly targetRow2Shows?: boolean
  readonly unknownShows?: boolean
  readonly moveCursorOnTarget1?: boolean
  readonly dropPixelsDigestOn?: string
  readonly throwOnCaptureLabel?: string
}

async function runTerminalAppMarkProbe(featureId: string, opts: SimOptions = {}) {
  vi.spyOn(terminalOwnership, "ownedTerminalVerifiedFor").mockReturnValue(true)

  const ownStartWorks = opts.ownStartWorks ?? true
  const ownEndWorks = opts.ownEndWorks ?? true
  const targetRow1Shows = opts.targetRow1Shows ?? false
  const targetRow2Shows = opts.targetRow2Shows ?? false
  const unknownShows = opts.unknownShows ?? false

  let cursorRow = 1
  let cursorCol = 1
  let markedRows = new Set<number>()
  let ownMarkCalls = 0
  let targetCalls = 0
  const writes: string[] = []
  let frameIdx = 0

  const origWrite = process.stdout.write
  process.stdout.write = ((chunk: string | Uint8Array) => {
    const text = typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8")
    writes.push(text)
    if (text.includes("\x1b[2J")) {
      markedRows = new Set()
    }
    const cupRe = /\x1b\[(\d+);(\d+)H/g
    let cup: RegExpExecArray | null
    while ((cup = cupRe.exec(text)) !== null) {
      cursorRow = Number.parseInt(cup[1]!, 10)
      cursorCol = Number.parseInt(cup[2]!, 10)
    }
    if (text.includes("\x1b]133;A\x07") || text.includes("\x1b]133;P\x07") || text.includes("\x1b]633;A\x07")) {
      targetCalls += 1
      if (targetCalls === 1 && targetRow1Shows) markedRows.add(cursorRow)
      if (targetCalls === 2 && targetRow2Shows) markedRows.add(cursorRow)
      if (targetCalls === 1 && opts.moveCursorOnTarget1) cursorCol += 1
    }
    if (text.includes("\x1b]133;Z\x07") || text.includes("\x1b]633;Z\x07")) {
      if (unknownShows) markedRows.add(cursorRow)
    }
    if (text.includes("\x1b[6n")) {
      const reply = `\x1b[${cursorRow};${cursorCol}R`
      queueMicrotask(() => process.stdin.emit("data", Buffer.from(reply)))
    }
    return true
  }) as typeof process.stdout.write

  const capture: ProbeCapture = async ({ role, label }) => {
    if (opts.throwOnCaptureLabel && label.includes(opts.throwOnCaptureLabel)) {
      throw new Error("simulated capture failure")
    }
    frameIdx += 1
    const state = `marks:${[...markedRows].sort((a, b) => a - b).join(",")}`
    const ref = digest(`frame:${frameIdx}:${label}:${state}`)
    const omitDigest = opts.dropPixelsDigestOn && label.includes(opts.dropPixelsDigestOn)
    const frame: ObservationFrame = {
      kind: "pixels",
      role,
      label,
      capturedAt: 1_798_000_000_000 + frameIdx,
      ref,
      ...(omitDigest ? {} : { pixelsDigest: digest(state) }),
    }
    return { frame, trace: { captureCommand: "fixture", startedAt: Date.now(), completedAt: Date.now() } }
  }

  try {
    const batch = await runProbeBatch({
      ids: [featureId],
      subject: { kind: "term", id: "terminal-app", version: "2.15", os: "macos" },
      ownedTerminal: OWNED_TERMINAL,
      capture,
      macTerminalAppMark: {
        markKey: "super+u",
        postMarkKey: async () => {
          ownMarkCalls += 1
          if (ownMarkCalls === 1 && ownStartWorks) markedRows.add(cursorRow)
          if (ownMarkCalls === 2 && ownEndWorks) markedRows.add(cursorRow)
        },
      },
    })
    return { batch, row: batch.results.find((r) => r.featureId === featureId), writes }
  } finally {
    process.stdout.write = origWrite
  }
}

/** What the run's own reader says to this row; a row it refuses costs the whole run (53007782855). */
function readBack(batch: Awaited<ReturnType<typeof runProbeBatch>>, featureId: string) {
  const observation = batch.observations.find((entry) => entry.featureId === featureId)
  return parseObservation(
    JSON.parse(JSON.stringify(observation)),
    "test run",
    new Set([featureId]),
    batch.rawReplies,
    JSON.parse(JSON.stringify(batch.assertions)),
    batch.screenshotRefs,
    [],
  )
}

// @failure Terminal.app prompt-mark reader grades Yes/No without both own-mark controls, two distinct target rows, and silent Z control, or leaves cursor hidden.
// @consumer serve.ts -> runProbeBatch -> extensions.ts -> terminalAppPromptMarkResult.
describe("Terminal.app 2.15 prompt-mark visual reader (Piece 45 point 2)", () => {
  const features = [...TERMINAL_APP_PROMPT_MARK_FEATURES]

  it.each(features)("grades %s as unsupported with exact card when own marks show and OSC shows none", async (id) => {
    const { batch, row, writes } = await runTerminalAppMarkProbe(id)
    expect(row).toMatchObject({
      status: "unsupported",
      reason: TERMINAL_APP_NO_MARK_CARD,
    })
    expect(readBack(batch, id)).toMatchObject({ outcome: "unsupported" })
    expect(readBack(batch, id).frames).toHaveLength(10)
    expect(writes.join("")).toContain("\x1b[?25l")
    expect(writes.join("")).toContain("\x1b[?25h")
  })

  it.each(features)("grades %s as supported when own marks and both target rows show and Z shows none", async (id) => {
    const { batch, row } = await runTerminalAppMarkProbe(id, { targetRow1Shows: true, targetRow2Shows: true })
    expect(row?.status).toBe("supported")
    expect(readBack(batch, id)).toMatchObject({ outcome: "supported" })
  })

  it("stays open when any safeguard fails (mutation check of every guard) and restores cursor on error", async () => {
    // Safeguard 1: opening own mark didn't show
    expect((await runTerminalAppMarkProbe("extensions.osc133-a", { ownStartWorks: false })).row?.status).toBe(
      "probe-todo",
    )
    // Safeguard 2: closing own mark didn't show
    expect((await runTerminalAppMarkProbe("extensions.osc133-a", { ownEndWorks: false })).row?.status).toBe(
      "probe-todo",
    )
    // Safeguard 3: made-up 133;Z changed window
    expect((await runTerminalAppMarkProbe("extensions.osc133-a", { unknownShows: true })).row?.status).toBe(
      "probe-todo",
    )
    // Safeguard 4: made-up 633;Z changed window
    expect((await runTerminalAppMarkProbe("extensions.osc633-a", { unknownShows: true })).row?.status).toBe(
      "probe-todo",
    )
    // Safeguard 5: mixed target rows (only row 1 changed)
    expect(
      (await runTerminalAppMarkProbe("extensions.osc133-a", { targetRow1Shows: true, targetRow2Shows: false })).row
        ?.status,
    ).toBe("probe-todo")
    // Safeguard 6: mixed target rows (only row 2 changed)
    expect(
      (await runTerminalAppMarkProbe("extensions.osc133-p", { targetRow1Shows: false, targetRow2Shows: true })).row
        ?.status,
    ).toBe("probe-todo")
    // Safeguard 7: cursor moved on target command
    expect((await runTerminalAppMarkProbe("extensions.osc133-a", { moveCursorOnTarget1: true })).row?.status).toBe(
      "probe-todo",
    )
    // Safeguard 8: capture missing pixel digest
    expect(
      (await runTerminalAppMarkProbe("extensions.osc133-a", { dropPixelsDigestOn: "terminal-target-mark-1-after" })).row
        ?.status,
    ).toBe("probe-todo")
    // Safeguard 9: cursor visibility restored even on capture throw
    const errored = await runTerminalAppMarkProbe("extensions.osc133-a", {
      throwOnCaptureLabel: "terminal-target-mark-1-after",
    })
    expect(errored.writes.join("")).toContain("\x1b[?25h")
    expect(errored.row?.status).not.toBe("supported")
    expect(errored.row?.status).not.toBe("unsupported")
  })
})
