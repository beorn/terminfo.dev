import { notTestedResult, probe, replyFailure } from "./helpers.ts"
import { captureRegionCallbackResult } from "./region-readback.ts"
import type {
  LibProbeSource,
  MeasuredProbeCallbackResult,
  ProbeCallbackResult,
  ProbeDefinition,
  TermProbeSource,
} from "./types.ts"

interface Report {
  readonly label: string
  readonly bytes: string
}

interface Reading {
  readonly label: string
  readonly shown: string
}

const DA1_QUERY = "\x1b[c"
const DA1_REPLY = /\x1b\[\?[0-9;]*c/
const DA1_AT_START = /^\x1b\[\?[0-9;]*c/
const APP_CURSOR = "cursor row 1 col 1"
const CLEAR = "\x1b[2J\x1b[H"

function stateResult(
  name: string,
  readings: readonly Reading[],
  expected: string,
  control: string,
  replyBeforeDa1?: string,
): MeasuredProbeCallbackResult {
  const changed = readings.filter(({ shown }) => shown !== expected)
  const pass = changed.length === 0 && replyBeforeDa1 === undefined
  const note =
    replyBeforeDa1 !== undefined
      ? `${name}: terminal wrote bytes before the DA1 reply (${JSON.stringify(replyBeforeDa1)})`
      : pass
        ? `${name}: every report left ${expected} after the printed control`
        : `${name}: state changed after ${changed.map(({ label }) => label).join(" and ")}`
  const response = JSON.stringify({ control, readings, ...(replyBeforeDa1 !== undefined && { replyBeforeDa1 }) })
  return {
    pass,
    note,
    response,
    observation: { outcome: pass ? "supported" : "unsupported", assertionType: "buffer_state", note },
    assertions: [
      {
        assertionType: "buffer_state",
        kind: pass ? "positive" : "negative",
        expected: `every report leaves ${expected}`,
        observed: response,
      },
    ],
  }
}

function librarySilence(
  ctx: LibProbeSource,
  name: string,
  reports: readonly Report[],
  checkNoReply: boolean,
): ProbeCallbackResult {
  // #44175 B4: Alacritty moves cleared text into history, and its getText() returns history too, so a
  // whole-buffer read showed our own control text as if the target had printed. Read the visible screen.
  const visibleScreenText = () => {
    const text = ctx.getText()
    const { screenLines } = ctx.getScrollback()
    if (!Number.isSafeInteger(screenLines) || screenLines <= 0) return text.trim()
    const lines = text.split("\n")
    return lines
      .slice(Math.max(0, lines.length - screenLines))
      .join("\n")
      .trim()
  }
  const read = (payload: string) => {
    ctx.feed(CLEAR + payload)
    const cursor = ctx.getCursor()
    return `text ${JSON.stringify(visibleScreenText())}, cursor row ${cursor.y} col ${cursor.x}`
  }
  const control = read("AB")
  if (control !== 'text "AB", cursor row 0 col 2') {
    return notTestedResult(`${name}: the screen reader did not show a printed control (${control})`, { control })
  }
  const readings = reports.map(({ label, bytes }) => ({ label, shown: read(bytes + "X") }))
  read("")
  let replyBeforeDa1: string | undefined
  if (checkNoReply) {
    const allReports = reports.map(({ bytes }) => bytes).join("")
    if (ctx.queryWithSentinelOutcome) {
      const outcome = ctx.queryWithSentinelOutcome(allReports, DA1_REPLY)
      const da1 = DA1_REPLY.exec(outcome.raw)
      if (!da1) {
        const screen = stateResult(name, readings, 'text "X", cursor row 0 col 1', control)
        return screen.pass
          ? notTestedResult(`${name}: the reply control did not answer after the reports`, {
              control,
              readings,
              reply: outcome.raw,
            })
          : screen
      }
      if (da1.index > 0) replyBeforeDa1 = outcome.raw.slice(0, da1.index)
    } else if (typeof ctx.feedCapture === "function" && ctx.runtimeIdentity === undefined) {
      const raw = ctx.feedCapture(allReports + DA1_QUERY)
      read("")
      if (raw !== "" && !DA1_AT_START.test(raw)) replyBeforeDa1 = raw
    }
  }
  return stateResult(name, readings, 'text "X", cursor row 0 col 1', control, replyBeforeDa1)
}

async function appSilence(
  ctx: TermProbeSource,
  id: string,
  name: string,
  reports: readonly Report[],
  checkNoReply: boolean,
): Promise<ProbeCallbackResult> {
  const resetLine = "\x1b[1;1H\x1b[2K"
  const read = async (payload: string) => {
    ctx.write(resetLine)
    ctx.write(payload)
    const position = await ctx.queryCursorPosition()
    return position && `cursor row ${position.row} col ${position.col}`
  }
  const control = await read("AB")
  if (control === null) return replyFailure(`${name}: no cursor position reply after a printed control`)
  if (control !== "cursor row 1 col 3") {
    ctx.write(resetLine)
    return notTestedResult(`${name}: the cursor did not follow a printed control (${control})`, { control })
  }
  const readings: Reading[] = []
  for (const { label, bytes } of reports) {
    const shown = await read(bytes)
    if (shown === null) return replyFailure(`${name}: no cursor position reply after the ${label}`)
    readings.push({ label, shown })
  }
  ctx.write(resetLine)
  let replyBeforeDa1: string | undefined
  if (checkNoReply) {
    for (const { bytes } of reports) ctx.write(bytes)
    const da1 = await ctx.queryOutcome(DA1_QUERY, DA1_REPLY)
    if (da1.reason !== "reply" || !da1.raw) return replyFailure(`${name}: no DA1 reply after reports`)
    if (!DA1_AT_START.test(da1.raw)) replyBeforeDa1 = da1.raw
  }
  const cursorResult = stateResult(name, readings, APP_CURSOR, control, replyBeforeDa1)
  if (!cursorResult.pass) return cursorResult

  if ((!ctx.cells && !ctx.capture) || !ctx.rows || !ctx.cols || ctx.rows < 3 || ctx.cols < 2) {
    return notTestedResult(`${name}: the cursor stayed in place but no qualified screen region was available`, {
      control,
      readings,
    })
  }
  const screen: Array<{ observation: MeasuredProbeCallbackResult["observation"]; response: string | undefined }> = []
  for (const { label, bytes } of reports) {
    const verdict = await captureRegionCallbackResult(
      ctx,
      `${id} (${label})`,
      {
        region: { top: 1, left: 1, bottom: ctx.rows - 2, right: ctx.cols },
        sentinel: { row: ctx.rows - 1, col: 1 },
        cursorRow: ctx.rows,
        seed: CLEAR,
        edit: "\x1b[H" + bytes,
        expected: CLEAR,
        ignored: CLEAR + "X\x1b[H",
        discriminator: { signal: "screen contents", expected: "no-change", cellContents: true },
        timeoutMs: 0,
      },
      true,
    )
    if (!verdict) {
      return notTestedResult(`${name}: no qualified screen reading for ${label}`, { control, readings })
    }
    const observation = verdict.observation
    if (observation?.outcome !== "supported") return verdict
    screen.push({ observation, response: verdict.response })
  }
  const first = screen[0]
  if (!first) throw new Error(`${id}: no OSC report was selected for the screen check`)
  const response = JSON.stringify({ control, readings, screen: screen.map(({ response }) => response) })
  const note = `${name}: every report left the compared screen cells and cursor unchanged`
  const { assertionType, screenshotRef } = first.observation
  const frames = screen.flatMap(({ observation }) => observation.frames ?? [])
  return {
    pass: true,
    note,
    response,
    observation:
      assertionType === "screenshot" || assertionType === "buffer_state"
        ? {
            outcome: "supported",
            assertionType,
            note,
            ...(screenshotRef !== undefined && { screenshotRef }),
            frames,
          }
        : {
            outcome: "supported",
            assertionType,
            note,
            ...(screenshotRef !== undefined && { screenshotRef }),
          },
    assertions: [
      {
        assertionType,
        kind: "positive",
        expected: "each report leaves the qualified screen region and cursor unchanged",
        observed: response,
      },
    ],
  }
}

export function silentOscProbe(
  id: string,
  name: string,
  reports: readonly Report[],
  checkNoReply = false,
): ProbeDefinition {
  return {
    ...probe(
      id,
      (ctx) => librarySilence(ctx, name, reports, checkNoReply),
      (ctx) => appSilence(ctx, id, name, reports, checkNoReply),
      "buffer_state",
    ),
    libAssertionType: "buffer_state",
    termNeedsGeometry: true,
    termNeedsDisposable: true,
    cellReadback: true,
    textClaim: "characters",
    // The pixel observer takes 22 captures per report. At the measured slow-host cadence of
    // 1.936 s per capture, 55 s per report leaves room for the cursor and reply checks too.
    wallMs: reports.length * 55_000,
  }
}
