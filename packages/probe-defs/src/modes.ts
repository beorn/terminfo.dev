import type {
  DecidedOn,
  CaptureCells,
  CaptureRectangle,
  ObservationFrame,
  ProbeDefinition,
  ProbeCallbackResult,
  TermProbeSource,
  LibProbeSource,
} from "./types.ts"
import { frameDigests } from "./types.ts"
import { extensionsProbes, hasAuditedOscInterfaceAbsence } from "./extensions.ts"
import { DECIDED_ON, decidedOn } from "./deciding-calls.ts"
import { sourceNow } from "./source-clock.ts"
import {
  activeScreenRow,
  probe,
  withUnhandledModeReport,
  replyFailure,
  methodUnavailable,
  decrpmModeProbe,
  headlessDecrpmArm,
  parserStateResult,
  notTestedResult,
  onlySentinelAnswered,
  declaredUntestableResult,
  recognizedNotTestedResult,
  NO_SAME_PATH_CONTROL,
  reviewResult,
  HEADLESS_OBSERVABLE_REVIEW,
  sameRgb,
  isBlank,
  queryDecrpm,
  decrpmReading,
  decrpmEffectNote,
  noEffectRoute,
  decrpmPs,
  decrpmReplyPattern,
  sweepCellWidth,
  cellWidthTransition,
  type DecrpmPs,
  stackStateResult,
  decideStackOperation,
  type StackReading,
  validSize,
} from "./helpers.ts"
import {
  applicationKeypad,
  altScroll1007,
  libraryAltScroll1007,
  allMotion1003,
  sgrMouse1006,
  mouseTracking1000,
  focusTracking1004,
  muxColorStack,
  utf8Mouse1005,
  keysReadMs,
} from "./input.ts"
import { regionReadbackProbes, type RegionReadbackRow } from "./region-readback-kind.ts"
import {
  beginCaptureLifecycle,
  captureRegionCallbackResult,
  cropPositionRefusal,
  DEFAULT_TIMEOUT_MS,
  endCaptureLifecycle,
} from "./region-readback.ts"
import { raiseRefusedCapture } from "./refused-capture.ts"
import {
  MUX_ALT_SCROLL_ROW,
  MUX_OUTER_REVERSE_VIDEO_ROW,
  MUX_COLOR_STACK_ROWS,
  MUX_FOCUS_ROW,
  MUX_SMOOTH_SCROLL_ROW,
  MUX_SCREEN_SYNC_OUTPUT_ROW,
  MUX_SCREEN_COLOR_SCHEME_ROW,
  SCREEN_SYNC_OUTPUT_SOURCE,
  muxAltScrollGrade,
  muxColorStackGrade,
  muxFocusGrade,
  muxReverseVideoGrade,
  muxScreenColorSchemeGrade,
  muxScreenSyncOutputGrade,
  muxSmoothScrollGrade,
  muxTitleControlNonce,
  muxTitleControlWrite,
  waitingForOuterLog,
  writeMuxOuterControls,
} from "./mux-outer-rows.ts"

/** One addressing fixture supplies both parser-state and capture-region observers. */
export const modesReadbackRows: readonly RegionReadbackRow[] = [
  {
    id: "modes.origin",
    textClaim: "characters",
    expected: "DECOM makes CUP 1;1 address the top of the measured vertical margins",
    // LF proves rows 3–6 form a scroll region before testing origin-relative addressing.
    seed:
      "\x1b[?6l\x1b[?69l\x1b[r\x1b[0m\x1b[2J\x1b[H" +
      "A\x1b[2;1HU\x1b[3;1HB\x1b[4;1HC\x1b[5;1HD\x1b[6;1HE\x1b[7;1HZ" +
      "\x1b[3;6r\x1b[6;1H\n",
    before: [
      ["A", "", ""],
      ["U", "", ""],
      ["C", "", ""],
      ["D", "", ""],
      ["E", "", ""],
      ["", "", ""],
      ["Z", "", ""],
    ],
    // Normalize before the app oracle appends screen-relative parking/witness writes.
    steps: [{ write: "\x1b[?6h\x1b[1;1HX\x1b[?6l\x1b[r" }],
    after: [
      ["A", "", ""],
      ["U", "", ""],
      ["X", "", ""],
      ["D", "", ""],
      ["E", "", ""],
      ["", "", ""],
      ["Z", "", ""],
    ],
    ignored: [
      ["X", "", ""],
      ["U", "", ""],
      ["C", "", ""],
      ["D", "", ""],
      ["E", "", ""],
      ["", "", ""],
      ["Z", "", ""],
    ],
    controls: [
      { row: 1, col: 0, char: "U" },
      { row: 3, col: 0, char: "D" },
      { row: 4, col: 0, char: "E" },
      { row: 6, col: 0, char: "Z" },
    ],
    seedNote: "The vertical scroll-margin prerequisite was not measured",
    controlNote: "Origin addressing moved cells outside its discriminator",
    reset: "\x1b[?6l\x1b[?69l\x1b[r\x1b[0m\x1b[2J\x1b[H",
    cleanup: "\x1b[?6l\x1b[?69l\x1b[r\x1b[0m\x1b[2J\x1b[H",
  },
]

/** Refuse a modes capture fixture before any bytes when the measured geometry is too small. */
function captureRefusal(
  ctx: TermProbeSource,
  minRows: number,
  minCols: number,
  feature: string,
): ProbeCallbackResult | undefined {
  if (!ctx.capture && !ctx.cells) return undefined
  if (Number.isSafeInteger(ctx.rows) && Number.isSafeInteger(ctx.cols) && ctx.rows >= minRows && ctx.cols >= minCols) {
    return undefined
  }
  return {
    pass: false,
    tests: [
      {
        id: "criterion",
        status: "probe-todo",
        reason: `${feature} capture needs at least ${minRows}x${minCols}, measured ${ctx.rows}x${ctx.cols}`,
      },
    ],
  }
}

/** Mode 47's retention witness is a note; an unmeasured witness keeps its own reason. */
function altScreenRetentionNote({ observation, tests }: ProbeCallbackResult): string {
  const clause = "alternate-buffer retention is implementation-defined and does not decide this row"
  const outcome = observation?.outcome
  if (outcome === "supported") return `Alternate content was retained on re-entry through mode 47; ${clause}`
  if (outcome === "unsupported") return `Alternate content was not retained on re-entry through mode 47; ${clause}`
  return `${tests?.[0]?.reason ?? observation?.note ?? "Alternate-buffer retention witness did not qualify"}; ${clause}`
}

/** Marker restoration, qualified by a separately witnessed actual alternate-buffer marker. */
async function primaryRestoreCapture(
  ctx: TermProbeSource,
  id: string,
  mode: 47 | 1047 | 1049,
  primary: string,
  alternate: string,
): Promise<ProbeCallbackResult> {
  const altMode = mode === 1049 ? ("alternate-1049" as const) : mode === 47 ? ("alternate-47" as const) : undefined
  if (altMode !== undefined && ctx.capture && ctx.captureKind !== "text-cells") {
    const altState = ctx.captureGeometry?.alternateScreens?.[altMode]
    if (altState?.status === "unavailable") {
      return {
        pass: false,
        tests: [
          {
            id: "criterion",
            status: "probe-todo",
            reason: `alternate screen not calibrated: ${altState.reason}`,
          },
        ],
      }
    }
  }
  const leave = `\x1b[?${mode}l`
  const enter = `\x1b[?${mode}h`
  const baseline = `${leave}\x1b[0m\x1b[2J\x1b[H${primary}`
  const alternateFrame = `${enter}\x1b[0m\x1b[2J\x1b[H${alternate}`
  // An alternate seed makes restoration a change in the existing character oracle.
  // Keep the unrelated ?47 recipe and its no-change pixel criterion intact.
  const changesSeed = mode !== 47
  const fixture = {
    region: { top: 1, left: 1, bottom: 1, right: Math.max(primary.length, alternate.length) },
    sentinel: { row: 2, col: 1 },
    cursorRow: 3,
    minRows: 3,
    minCols: 8,
    timeoutMs: DEFAULT_TIMEOUT_MS,
  }
  const insetAlt1047 = mode === 1047 && Boolean(ctx.capture) && ctx.captureKind !== "text-cells"
  const primaryStepScreenModes =
    altMode !== undefined && ctx.capture && ctx.captureKind !== "text-cells"
      ? mode === 1049
        ? { seed: altMode, ignored: altMode }
        : { ignored: altMode }
      : undefined
  const result = await captureRegionCallbackResult(ctx, id, {
    ...fixture,
    seed: changesSeed ? `${baseline}${alternateFrame}` : baseline,
    edit: changesSeed ? leave : `${alternateFrame}${leave}`,
    expected: baseline,
    ignored: alternateFrame,
    ...(primaryStepScreenModes !== undefined && { stepScreenModes: primaryStepScreenModes }),
    ...(insetAlt1047 && { stepInsetEdgeColumns: { seed: true, ignored: true } }),
    ...(ctx.captureKind !== "text-cells" && {
      discriminator: {
        signal: "primary-marker-restored",
        expected: changesSeed ? ("change" as const) : ("no-change" as const),
      },
    }),
    cleanup: leave,
  })
  if (!result) throw new Error(`${id}: owned primary restoration capture disappeared`)
  if (result.observation?.outcome === "supported" || result.observation?.outcome === "unsupported") {
    // The generic character oracle supplies the observation and assertion; name that same
    // measured criterion before adding this callback's explicitly unmeasured facets.
    result.tests ??= [{ id: "primary-marker-restored", status: result.observation.outcome, assertionRefs: [0] }]
  }
  const failedRestoration = result.tests?.find(
    (test) => test.id === "primary-marker-restored" && test.status === "unsupported",
  )
  const gradesEntry = id === "modes.alt-screen.enter"
  if (mode === 1049 && !gradesEntry && result.observation && failedRestoration) {
    // Distinct painted markers do not independently establish entry into another buffer.
    // Without that prerequisite the failed roundtrip cannot be attributed to exit.
    return {
      ...result,
      pass: false,
      observation: {
        ...result.observation,
        outcome: "inconclusive",
        reason: "insufficient-evidence",
        note: "Open: switching to the alternate screen did not show, so we cannot tell whether switching back worked.",
      },
      assertions: [],
      tests: [
        {
          id: "entry-qualified",
          status: "probe-todo",
          reason:
            "Open: switching to the alternate screen did not show, so we cannot tell whether switching back worked.",
        },
      ],
    }
  }
  if (
    result.tests?.some(
      (test) => test.id === "primary-marker-restored" && (test.status === "supported" || test.status === "unsupported"),
    ) &&
    result.assertions?.[0]
  ) {
    result.assertions.push({
      assertionType: result.assertions[0].assertionType,
      kind: "positive",
      expected: `${id}: actual alternate marker ${alternate} differs from the independently painted primary ${primary} in the same crop behind its paint witness`,
      observed: result.response ?? "",
    })
    result.tests.push({ id: "alternate-marker-control", status: "supported", assertionRefs: [1] })
    if (failedRestoration) {
      const reason = `After a ?${mode} round trip the primary marker was not restored`
      failedRestoration.reason = reason
      if (result.observation) result.observation.note = reason
    }
  }
  if (mode === 1049 || !result.observation || result.observation.outcome !== "supported") return result

  // Qualify the independent ?47 access before using it to attribute ?1047's clearing.
  // The target only re-enters: painting the expected marker happens after that read.
  const legacyEnter = "\x1b[?47h"
  const legacyLeave = "\x1b[?47l"
  const blankAlternate = `${legacyEnter}\x1b[0m\x1b[2J\x1b[H`
  const paintedAlternate = `${blankAlternate}${alternate}`
  const retentionStepScreenModes =
    altMode !== undefined && ctx.capture && ctx.captureKind !== "text-cells"
      ? { target: altMode, expected: altMode, ignored: altMode }
      : undefined
  const retention = await captureRegionCallbackResult(ctx, `${id} retention`, {
    ...fixture,
    seed: `${legacyLeave}\x1b[0m\x1b[2J\x1b[H${primary}${paintedAlternate}${legacyLeave}`,
    edit: legacyEnter,
    expected: paintedAlternate,
    ignored: blankAlternate,
    ...(retentionStepScreenModes !== undefined && { stepScreenModes: retentionStepScreenModes }),
    ...(insetAlt1047 && { stepInsetEdgeColumns: { target: true, expected: true, ignored: true } }),
    cleanup: legacyLeave,
  })
  if (!retention) throw new Error(`${id}: owned alternate retention capture disappeared`)
  const parts = [result, retention]
  if (mode === 47) {
    // Retention is a note on the row, never one of its tests: a test still to do leaves the row without a result.
    const baseObservation = result.observation
    const note = altScreenRetentionNote(retention)
    return {
      ...result,
      response: JSON.stringify(parts.map((part) => ({ response: part.response, tests: part.tests }))),
      observation:
        baseObservation.assertionType === "screenshot" || baseObservation.assertionType === "buffer_state"
          ? {
              ...baseObservation,
              note,
              frames: parts.flatMap((part) => part.observation?.frames ?? []),
            }
          : {
              ...baseObservation,
              note,
            },
    }
  }
  const retentionEmpties = mode === 1047 && retention.observation?.outcome === "unsupported"
  let last = retention
  if (mode === 1047 && (retention.observation?.outcome === "supported" || retentionEmpties)) {
    const cleared = await captureRegionCallbackResult(ctx, `${id} clear-on-exit`, {
      ...fixture,
      seed: `${baseline}${alternateFrame}`,
      edit: `${leave}${legacyEnter}`,
      expected: blankAlternate,
      ignored: paintedAlternate,
      ...(insetAlt1047 && { stepInsetEdgeColumns: { seed: true, target: true, expected: true, ignored: true } }),
      cleanup: legacyLeave,
    })
    if (!cleared) throw new Error(`${id}: owned alternate clearing capture disappeared`)
    parts.push(cleared)
    last = cleared
  }
  const lastObservation = last.observation
  const keepsFramesOnObservation =
    lastObservation !== undefined &&
    (lastObservation.assertionType === "screenshot" || lastObservation.assertionType === "buffer_state")
  const response = JSON.stringify(
    parts.map((part) => ({
      response: part.response,
      tests: part.tests,
      ...(!keepsFramesOnObservation && part.observation?.frames
        ? { frameRefs: part.observation.frames.map((frame) => frame.ref) }
        : {}),
    })),
  )
  if (!lastObservation) return { ...last, response }
  const allFrames = parts.flatMap((part) => part.observation?.frames ?? [])
  const withAllFrames = (obs: typeof lastObservation) =>
    obs.assertionType === "screenshot" || obs.assertionType === "buffer_state" ? { ...obs, frames: allFrames } : obs
  if (retentionEmpties && lastObservation.outcome === "unsupported") {
    // Mode 47 emptied the second screen too, so leftover text on re-entry stays Open, never Unsupported.
    const note =
      "Open: mode 47 empties the second screen too, and coming back after mode 1047 still left content on the second screen."
    return {
      ...last,
      pass: false,
      tests: [{ id: "alternate-cleared-on-exit", status: "probe-todo", reason: note }],
      assertions: [],
      response,
      observation: {
        ...withAllFrames(lastObservation),
        outcome: "inconclusive",
        reason: "insufficient-evidence",
        note,
      },
    }
  }
  const scoredParts = retentionEmpties ? [result, last] : parts
  let assertionOffset = 0
  const tests = scoredParts.flatMap((part) => {
    const outcome = part.observation?.outcome
    const own = part.tests ?? [
      {
        id:
          part === result
            ? "primary-marker-restored"
            : part === retention
              ? "alternate-retained-on-reentry"
              : "alternate-cleared-on-exit",
        status: outcome === "supported" || outcome === "unsupported" ? outcome : ("probe-todo" as const),
        ...(outcome === "supported" || outcome === "unsupported"
          ? { assertionRefs: [0] }
          : { reason: part.observation?.note ?? "Alternate-buffer witness did not qualify" }),
      },
    ]
    const adjusted = own.map((test) => ({
      ...test,
      ...(test.assertionRefs && { assertionRefs: test.assertionRefs.map((ref) => ref + assertionOffset) }),
    }))
    assertionOffset += part.assertions?.length ?? 0
    return adjusted
  })
  const retentionNote =
    retentionEmpties && lastObservation.outcome === "supported"
      ? "Mode 47 empties the second screen too, so we can't tell which command did it here."
      : undefined
  return {
    ...last,
    tests,
    assertions: scoredParts.flatMap((part) => part.assertions ?? []),
    response,
    observation:
      retentionNote !== undefined
        ? { ...withAllFrames(lastObservation), note: retentionNote }
        : withAllFrames(lastObservation),
  }
}

const ALT_SCREEN_EXIT_EXPECTED = "CSI ? 1049 l restores the primary buffer and the saved cursor"

/**
 * App modes.alt-screen.exit grades the same two-part criterion as the lib arm (#32785, @cto a4c6f79d, 85d819da):
 * primary marker restored AND saved cursor restored in the same run.
 *
 * Run-parser contract:
 * - Supported stays a capture result (screenshot or buffer_state): the marker frames decide it and
 *   the cursor adds a positive query_reply assertion (validated by observations.ts:714-749).
 * - A cursor-only failure (!cursorRestored after primary marker passed) is published as a query_reply
 *   observation with no frames or screenshotRef on the observation (observations.ts:216 refuses frames
 *   on query_reply), keeping the marker frame refs in response JSON while the bound negative query_reply
 *   assertion's observed is the cursor JSON ({ before, inside, after }).
 */
async function altScreenExitCapture(ctx: TermProbeSource): Promise<ProbeCallbackResult> {
  const result = await primaryRestoreCapture(ctx, "modes.alt-screen.exit", 1049, "PRIMARY", "ALTONLY")
  if (result.notTested !== undefined) return result
  const observation = result.observation
  if (observation?.outcome !== "supported") return result

  ctx.write("\x1b[?1049l\x1b[2;3H")
  const before = await ctx.queryCursorPosition()
  let inside: { row: number; col: number } | null = null
  ctx.write("\x1b[?1049h")
  try {
    ctx.write("\x1b[3;2H")
    inside = await ctx.queryCursorPosition()
  } finally {
    ctx.write("\x1b[?1049l")
  }
  const after = await ctx.queryCursorPosition()
  const cursor = { before, inside, after }
  const response = JSON.stringify({
    primaryRestore: result.response,
    frames: (observation.frames ?? []).map(({ ref, label }) => ({ ref, label })),
    cursor,
  })
  const inconclusive = (reason: string): ProbeCallbackResult => ({
    ...result,
    pass: false,
    note: reason,
    response,
    observation: {
      ...observation,
      outcome: "inconclusive",
      reason: "insufficient-evidence",
      note: reason,
    },
    tests: [...(result.tests ?? []), { id: "saved-cursor-restored", status: "probe-todo", reason }],
  })
  if (!before) return inconclusive("Missing cursor-position reply before ?1049h entry")
  if (!inside) return inconclusive("Missing cursor-position reply inside ?1049h alternate screen")
  if (!after) return inconclusive("Missing cursor-position reply after ?1049l exit")
  if (before.row !== 2 || before.col !== 3) {
    return inconclusive(
      `Cursor-position control before ?1049h entry read ${before.row};${before.col} instead of placed 2;3`,
    )
  }
  if (inside.row !== 3 || inside.col !== 2) {
    return inconclusive(
      `Cursor-position control inside ?1049h alternate screen read ${inside.row};${inside.col} instead of moved 3;2`,
    )
  }
  const cursorRestored = after.row === before.row && after.col === before.col
  if (!cursorRestored) {
    const reason = `Primary marker was restored, but saved cursor was not restored after CSI ? 1049 l (expected ${before.row};${before.col}, measured ${after.row};${after.col} after moving to ${inside.row};${inside.col} in alternate screen)`
    return {
      ...result,
      pass: false,
      note: reason,
      response,
      observation: {
        outcome: "unsupported",
        assertionType: "query_reply",
        note: reason,
      },
      assertions: [
        {
          assertionType: "query_reply",
          kind: "negative",
          expected: ALT_SCREEN_EXIT_EXPECTED,
          observed: JSON.stringify(cursor),
        },
      ],
      tests: [
        ...(result.tests ?? []).map((test) => ({ ...test, assertionRefs: [] })),
        { id: "saved-cursor-restored", status: "unsupported", assertionRefs: [0], reason },
      ],
    }
  }
  const assertions = [...(result.assertions ?? [])]
  const assertionIndex = assertions.length
  assertions.push({
    assertionType: "query_reply",
    kind: "positive",
    expected: ALT_SCREEN_EXIT_EXPECTED,
    observed: JSON.stringify(cursor),
  })
  return {
    ...result,
    pass: true,
    note: ALT_SCREEN_EXIT_EXPECTED,
    response,
    observation: {
      ...observation,
      outcome: "supported",
      note: ALT_SCREEN_EXIT_EXPECTED,
    },
    assertions,
    tests: [
      ...(result.tests ?? []),
      { id: "saved-cursor-restored", status: "supported", assertionRefs: [assertionIndex] },
    ],
  }
}

/**
 * What each push/pop row claims, one home for its headless and capture arms (#31904, @cto 6e4f7300
 * and 0613b68d). Each fixture named here is the one both arms run.
 */
const STACK_EXPECTED = {
  sgr: {
    push: "XTPUSHSGR saves the state current at push time: after set bold and italic, push, set plain, pop, bold and italic is restored",
    pop: "XTPOPSGR restores the pushed state: after set bold, push, set italic, pop, bold is restored",
  },
  mode: {
    push: "XTSAVE saves the state current at save time: after set DECAWM on, save, set DECAWM off, save, set DECAWM on, restore, DECAWM off is restored",
    pop: "XTRESTORE restores the saved state: after set DECAWM off, save, set DECAWM on, restore, DECAWM off is restored",
  },
  color: {
    push: "XTPUSHCOLORS saves the state current at push time: after set index 1 magenta, push, set index 1 green, pop, magenta is restored",
    pop: "XTPOPCOLORS restores the pushed state: after set index 1 blue, push, set index 1 green, pop, blue is restored",
  },
} as const

type CaptureSpec = Parameters<typeof captureRegionCallbackResult>[2]
/** A fixture's target frame read as the same-run expected frame, its ignored contrast, or neither. */
type CaptureRead = { match: "expected" | "ignored" | "other"; result: ProbeCallbackResult }

/**
 * One stack fixture through the shared capture oracle, its frames labelled with the fixture name.
 * A refusal or an unreviewed capture carries no observation; the row returns it unchanged rather
 * than reading a state from it.
 */
async function captureStackFixture(
  ctx: TermProbeSource,
  id: string,
  fixture: string,
  spec: CaptureSpec,
): Promise<CaptureRead | ProbeCallbackResult> {
  const result = await captureRegionCallbackResult(ctx, `${id} ${fixture}`, spec)
  if (!result) throw new Error(`${id}: owned ${fixture} capture disappeared`)
  const outcome = result.observation?.outcome
  if (outcome === undefined) return result
  if (outcome !== "unsupported") return { match: outcome === "supported" ? "expected" : "other", result }
  return { match: targetMatchedIgnored(id, fixture, result) ? "ignored" : "other", result }
}

/**
 * Whether an unsupported fixture read IS its ignored contrast: the oracle's recorded target digest
 * equals its ignored-frame digest. The oracle also calls an untouched screen and a colour-only
 * mismatch unsupported; on a stack fixture those are a third reading, never the contrast. Reading
 * them as the contrast turned a no-op stack's persisted PUSH fixture into "earlier" on Alacritty and
 * WezTerm, so neither stack row could ever be decided (34547).
 */
function targetMatchedIgnored(id: string, fixture: string, result: ProbeCallbackResult): boolean {
  const recorded = typeof result.response === "string" ? (JSON.parse(result.response) as unknown) : undefined
  const digests = recorded as { after?: unknown; ignored?: unknown } | undefined
  if (typeof digests?.after !== "string" || typeof digests.ignored !== "string") {
    throw new Error(`${id}: ${fixture} was graded unsupported without a recorded target and ignored-frame digest`)
  }
  return digests.after === digests.ignored
}

/**
 * One row's grade from its fixture readings, with every fixture's frames kept as its evidence. The check was decided on
 * the picture of the row's `own` fixture; the other fixtures are its controls. `command` is that fixture's tested
 * sequence where the capture writes it on its own (`trackedStack`), otherwise the picture's whole text.
 */
function captureStackResult(
  operation: "push" | "pop",
  expected: string,
  readings: { pop: StackReading; push: StackReading },
  reads: readonly CaptureRead[],
  own: CaptureRead,
  command?: string,
  decided: { pass: boolean | null; note?: string } = decideStackOperation(operation, readings.pop, readings.push),
): ProbeCallbackResult {
  const frames = reads.flatMap((read) => read.result.observation?.frames ?? [])
  const screenshotRef = reads.find((read) => read.result.observation?.screenshotRef)?.result.observation?.screenshotRef
  const observed = JSON.stringify({ ...readings, fixtures: reads.map((read) => read.result.response) })
  const evidence = { assertionType: "screenshot" as const, frames, ...(screenshotRef && { screenshotRef }) }
  if (decided.pass === null) {
    // No operation was observed, so the row is a required review (PROBE TODO), never a PROBE INVALID
    // (@cto 19664c4c); every fixture's frames stay its evidence.
    const reason = [
      decided.note ?? "no stack operation was observed",
      ...reads.flatMap(({ match, result }) =>
        match === "other" && result.observation?.note ? [result.observation.note] : [],
      ),
    ].join("; ")
    return {
      pass: false,
      criterionBranch: "visual-review",
      tests: [{ id: "review", status: "probe-todo", reason }],
      response: observed,
      observation: { outcome: "inconclusive", reason: "insufficient-evidence", ...evidence, note: reason },
    }
  }
  const signal = `${operation}-observed`
  const status = decided.pass ? ("supported" as const) : ("unsupported" as const)
  const compared = own.result.assertions?.[0]?.[DECIDED_ON]
  return {
    pass: decided.pass,
    criterionBranch: signal,
    tests: [{ id: signal, status, assertionRefs: [0] }],
    response: observed,
    assertions: [
      {
        assertionType: "screenshot",
        kind: decided.pass ? "positive" : "negative",
        expected,
        observed,
        ...(compared && { [DECIDED_ON]: { ...compared, ...(command && { sent: command }) } }),
      },
    ],
    observation: { outcome: status, ...evidence, ...(decided.note && { note: decided.note }) },
  }
}

/**
 * The push and pop fixtures of a stack row, captured in that order so a stale stack keeps the POP
 * fixture's snapshot into the PUSH fixture. The PUSH fixture is compared with the earlier state
 * first; only when it matches neither that nor the push-time state is it captured again against the
 * persisted state, so every PUSH reading the verdict table needs is a measured frame.
 */
async function captureStackRow(
  ctx: TermProbeSource,
  operation: "push" | "pop",
  id: string,
  expected: string,
  command: string,
  popSpec: CaptureSpec,
  pushSpec: (contrast: "earlier" | "persisted") => CaptureSpec,
): Promise<ProbeCallbackResult> {
  const popRead = await captureStackFixture(ctx, id, "POP fixture", popSpec)
  if (!("match" in popRead)) return popRead
  const pop: StackReading =
    popRead.match === "expected" ? "restored" : popRead.match === "ignored" ? "persisted" : "other"
  const reads = [popRead]
  let own = popRead
  let push: StackReading = "other"
  for (const contrast of ["earlier", "persisted"] as const) {
    const pushRead = await captureStackFixture(ctx, id, `PUSH fixture (${contrast} contrast)`, pushSpec(contrast))
    if (!("match" in pushRead)) return pushRead
    reads.push(pushRead)
    if (operation === "push") own = pushRead
    push = pushRead.match === "expected" ? "restored" : pushRead.match === "ignored" ? contrast : "other"
    if (push !== "other") break
  }
  return captureStackResult(operation, expected, { pop, push }, reads, own, command)
}

/** Route stack writes through a tracker so a capture failure pops only a push that is still open. */
function trackedStack(ctx: TermProbeSource, push: string, pop: string): { ctx: TermProbeSource; open: () => boolean } {
  let pushed = false
  const split = new RegExp(`(${push.replace(/[[\]{}#]/g, "\\$&")}|${pop.replace(/[[\]{}#]/g, "\\$&")})`)
  return {
    open: () => pushed,
    ctx: {
      ...ctx,
      write(sequence) {
        for (const part of sequence.split(split)) {
          if (!part) continue
          ctx.write(part)
          if (part === push) pushed = true
          if (part === pop) pushed = false
        }
      },
    },
  }
}

/**
 * SGR-stack capture (#31904): the headless arm's two fixtures, read from the pixels of Y alone.
 * - POP fixture: bold, push, reset, italic X, pop, Y. Bold Y is restored, italic Y persisted.
 * - PUSH fixture: bold, italic, push, reset, X, pop, Y. Bold-and-italic Y is restored, bold Y the
 *   earlier state, plain Y persisted.
 * X is separated from Y by two empty cells so its antialiased edge never enters Y's crop; the
 * cursor returns to Y's cell after the pop. The seed is distinct from every Y the fixtures leave.
 */
async function xtSgrStackCapture(ctx: TermProbeSource, operation: "push" | "pop"): Promise<ProbeCallbackResult> {
  const id = operation === "push" ? "modes.xtpushsgr" : "modes.xtpopsgr"
  const refusal = captureRefusal(ctx, 5, 6, id)
  if (refusal) return refusal
  const stack = trackedStack(ctx, "\x1b[#{", "\x1b[#}")
  try {
    const reset = "\x1b[0m\x1b[2J\x1b[H"
    const paintY = (attributes: string) => `${reset}\x1b[3;4H${attributes}Y\x1b[0m`
    const spec = (edit: string, restored: string, ignored: string): CaptureSpec => ({
      region: { top: 3, left: 4, bottom: 3, right: 4 },
      sentinel: { row: 4, col: 1 },
      cursorRow: 5,
      minRows: 5,
      minCols: 6,
      seed: reset,
      edit: `${reset}\x1b[3;1H${edit}\x1b[3;4HY\x1b[0m`,
      expected: paintY(restored),
      ignored: paintY(ignored),
      discriminator: { signal: "y-restored", expected: "change" },
      timeoutMs: DEFAULT_TIMEOUT_MS,
    })
    return await captureStackRow(
      stack.ctx,
      operation,
      id,
      `${id}: ${STACK_EXPECTED.sgr[operation]}`,
      operation === "push" ? "\x1b[#{" : "\x1b[#}",
      spec("\x1b[1m\x1b[#{\x1b[0m\x1b[3mX\x1b[#}", "\x1b[1m", "\x1b[3m"),
      (contrast) => spec("\x1b[1m\x1b[3m\x1b[#{\x1b[0mX\x1b[#}", "\x1b[1;3m", contrast === "earlier" ? "\x1b[1m" : ""),
    )
  } finally {
    if (stack.open()) ctx.write("\x1b[#}")
    ctx.write("\x1b[0m\x1b[2J\x1b[H")
  }
}

/**
 * Mode save/restore capture (#31904): the headless arm's three fixtures, read from the pixels of
 * row 2, column 1. Every frame writes exactly `ctx.cols` Xs then one `!`: with wrap off the `!`
 * stays on row 1 and the cell is empty; with wrap on it holds the `!`.
 * - Restore control: off, save, on, restore. Off is restored, on persisted.
 * - On-control: on, save, off, restore. On is restored; off means restore returned an unsaved state.
 * - Overwrite test: on, save, off, save, on, restore. Off is restored; on is the earlier save when the
 *   controls restored, and persisted when they did not.
 * An off-valued fixture's seed already shows off, so it is a declared no-change whose measured
 * negative is the on contrast (@cto 009e40cd, 4e804806).
 */
async function xtModeSaveCapture(ctx: TermProbeSource, operation: "push" | "pop"): Promise<ProbeCallbackResult> {
  const id = operation === "push" ? "modes.xtsave" : "modes.xtrestore"
  const refusal = captureRefusal(ctx, 4, 2, id)
  if (refusal) return refusal
  const expected = `${id}: ${STACK_EXPECTED.mode[operation]}`
  const xs = "X".repeat(Number.isSafeInteger(ctx.cols) && ctx.cols > 0 ? ctx.cols : 0)
  const [OFF, ON, SAVE, RESTORE] = ["\x1b[?7l", "\x1b[?7h", "\x1b[?7s", "\x1b[?7r"]
  const reset = `${OFF}\x1b[0m\x1b[2J\x1b[H`
  const offFrame = reset
  const onFrame = `${reset}\x1b[2;1H!`
  const fixture = (name: string, steps: readonly string[], restoresOn: boolean) =>
    captureStackFixture(ctx, id, name, {
      region: { top: 2, left: 1, bottom: 2, right: 1 },
      sentinel: { row: 3, col: 1 },
      cursorRow: 4,
      minRows: 4,
      minCols: 2,
      seed: `${reset}${xs}!`,
      edit: `${steps.join("")}\x1b[0m\x1b[2J\x1b[H${xs}!`,
      expected: restoresOn ? onFrame : offFrame,
      ignored: restoresOn ? offFrame : onFrame,
      discriminator: { signal: "wrap-restored", expected: restoresOn ? "change" : "no-change" },
      cleanup: ON,
      timeoutMs: DEFAULT_TIMEOUT_MS,
    })
  const control = await fixture("restore control", [OFF, SAVE, ON, RESTORE], false)
  if (!("match" in control)) return control
  const onControl = await fixture("on-control", [ON, SAVE, OFF, RESTORE], true)
  if (!("match" in onControl)) return onControl
  const overwrite = await fixture("overwrite test", [ON, SAVE, OFF, SAVE, ON, RESTORE], false)
  if (!("match" in overwrite)) return overwrite
  const reads = [control, onControl, overwrite]
  // Restoring shows first in the off fixture; once that one restored, in the on fixture.
  const own = operation === "push" ? overwrite : control.match === "expected" ? onControl : control
  const pop: StackReading =
    control.match === "ignored"
      ? "persisted"
      : control.match === "expected" && onControl.match === "expected"
        ? "restored"
        : "other"
  const push: StackReading =
    overwrite.match === "expected"
      ? "restored"
      : overwrite.match === "ignored"
        ? pop === "restored"
          ? "earlier"
          : "persisted"
        : "other"
  if (control.match === "expected" && onControl.match === "ignored") {
    return captureStackResult(operation, expected, { pop, push }, reads, own, undefined, {
      pass: operation === "pop" ? false : null,
      note:
        operation === "pop"
          ? "restore returned DECAWM off after on was saved"
          : "Open: a save can only be seen by restoring it, and restoring always turned line wrap off, whatever we saved, so the restore cannot show whether the save worked.",
    })
  }
  const verdict = decideStackOperation(operation, pop, push)
  return captureStackResult(operation, expected, { pop, push }, reads, own, undefined, {
    pass: verdict.pass,
    note:
      pop === "persisted" && push === "persisted"
        ? "save then restore restored no earlier state"
        : verdict.note?.replace("push saved no current snapshot", "save kept the earlier saved state"),
  })
}

/**
 * Color-stack capture (#31904): the headless arm's two fixtures, read from the pixels of Y alone.
 * Y is printed through palette index 1 after the pop and read before any later palette change; X
 * is separated from Y by two empty cells, because a correct pop may recolor it and its antialiased
 * edge must not enter Y's crop. The cursor returns to Y's cell after the pop.
 * - POP fixture: blue, push, green, X, pop, Y. Blue Y is restored, green Y persisted.
 * - PUSH fixture: blue, magenta, push, green, X, pop, Y. Magenta Y is restored, blue Y the earlier
 *   state, green Y persisted.
 * The references paint Y through the same index, so a run whose OSC 4 does not move the index
 * leaves expected and contrast equal. When every fixture also has a moved paint witness, the
 * palette has no setup; an absent witness remains Open before this applicability reading.
 */
async function xtColorStackCapture(ctx: TermProbeSource, operation: "push" | "pop"): Promise<ProbeCallbackResult> {
  const id = operation === "push" ? "modes.xtpushcolors" : "modes.xtpopcolors"
  const refusal = captureRefusal(ctx, 4, 8, id)
  if (refusal) return refusal
  const stack = trackedStack(ctx, "\x1b[#P", "\x1b[#Q")
  try {
    const reset = "\x1b[0m\x1b[2J\x1b[H"
    const osc4 = (hex: string) => `\x1b]4;1;rgb:${hex}\x07`
    const BLUE = osc4("00/00/ff")
    const GREEN = osc4("00/ff/00")
    const MAGENTA = osc4("ff/00/ff")
    // #34529 Piece 46 Step 3.6/3.7: paint a solid background cell (48;5;1 space) instead of foreground text
    // (38;5;1 Y). xterm.js minimumContrastRatio (4.5 on Cursor's light theme) applies only to foreground text
    // and caches by palette index without invalidating on OSC 4, turning blue/green/magenta foreground Y into
    // identical #008600. Background cells bypass foreground contrast correction and paint exact palette[1] RGB.
    const paintCell = (color: string) => `${reset}${color}\x1b[1;2H\x1b[48;5;1m \x1b[0m`
    const spec = (before: string, restored: string, ignored: string): CaptureSpec => ({
      region: { top: 1, left: 2, bottom: 1, right: 2 },
      sentinel: { row: 3, col: 1 },
      cursorRow: 4,
      minRows: 4,
      minCols: 8,
      seed: reset,
      edit: `${reset}${before}\x1b[#P${GREEN}\x1b[1;5H\x1b[48;5;1m \x1b[#Q\x1b[1;2H\x1b[48;5;1m \x1b[0m`,
      expected: paintCell(restored),
      ignored: paintCell(ignored),
      discriminator: { signal: "palette-y-restored", expected: "change" },
      cleanup: "\x1b]104\x07",
      timeoutMs: DEFAULT_TIMEOUT_MS,
    })
    const result = await captureStackRow(
      stack.ctx,
      operation,
      id,
      `${id}: ${STACK_EXPECTED.color[operation]}`,
      operation === "push" ? "\x1b[#P" : "\x1b[#Q",
      spec(BLUE, BLUE, GREEN),
      (contrast) => spec(`${BLUE}${MAGENTA}`, MAGENTA, contrast === "earlier" ? BLUE : GREEN),
    )
    const observation = result.observation
    const frames = observation?.frames
    if (!observation || !frames) return result
    const noSetup = ["POP fixture", "PUSH fixture (earlier contrast)", "PUSH fixture (persisted contrast)"].every(
      (fixture) => {
        const frame = (suffix: string) => frames.find((candidate) => candidate.label === `${id} ${fixture}: ${suffix}`)
        const cropRefusal = cropPositionRefusal({
          id: `${id} ${fixture}`,
          compared: ["pre-edit seed", "post-sequence target", "expected frame", "ignored-attribute frame"].map(
            (role) => {
              const captured = frame(role)
              return {
                role,
                rectangle: captured?.kind === "text-cells" ? undefined : captured?.regionRectangle,
                ...(captured?.kind === "text-cells" || captured?.cellCrop === undefined
                  ? {}
                  : { crop: captured.cellCrop }),
              }
            },
          ),
          response: result.response ?? "",
          frames,
        })
        if (cropRefusal) return false
        const digest = (suffix: string) => {
          const captured = frame(suffix)
          return captured && frameDigests(captured).cells
        }
        const expected = digest("expected frame")
        const ignored = digest("ignored-attribute frame")
        const baseline = digest("post-sequence target — baseline")
        const witness = digest("post-sequence target — paint witness")
        return (
          expected !== undefined &&
          expected === ignored &&
          baseline !== undefined &&
          witness !== undefined &&
          baseline !== witness
        )
      },
    )
    if (!noSetup) return result
    const reason =
      "The palette references painted the same colour, so the capture cannot distinguish what the stack restored."
    return {
      pass: false,
      response: result.response,
      criterionBranch: "visual-review",
      tests: [{ id: "review", status: "probe-todo", reason }],
      observation: { ...observation, outcome: "inconclusive", reason: "insufficient-evidence", note: reason },
    }
  } finally {
    if (stack.open()) ctx.write("\x1b[#Q")
    ctx.write("\x1b]104\x07\x1b[0m\x1b[2J\x1b[H")
  }
}

/** A stack operation that produced output: the invalid-reply record the read-back arms keep. */
function stackOutputResult(output: string): ProbeCallbackResult {
  return {
    pass: false,
    response: output,
    observation: {
      outcome: "inconclusive",
      reason: "invalid-reply",
      assertionType: "query_reply",
      note: "Unexpected output during stack operation",
    },
  }
}

type StackCell = ReturnType<LibProbeSource["getCell"]>

/** Bold-only and italic-only are the two shapes the SGR-stack fixture discriminates between. */
function boldOnly(cell: StackCell): boolean {
  return cell.bold === true && cell.italic !== true
}

function italicOnly(cell: StackCell): boolean {
  return cell.italic === true && cell.bold !== true
}

/**
 * Headless SGR-stack read-back (#30700, split by operation in #31904). B, X and Y occupy columns
 * 1-3 and only Y is graded. POP fixture: bold B (A), push, SGR 0, italic X, pop, Y; bold-only Y is
 * restored, italic-only Y persisted. PUSH fixture: bold (the earlier state, also the POP fixture's
 * pushed state), add italic (the push-time state) and write B, push, SGR 0, X, pop, Y; bold+italic Y
 * is restored, bold-only Y is the earlier state, plain Y persisted. Every pass value is non-default,
 * so a pop that resets to the default never passes, and the PUSH fixture's pass value differs from
 * the POP fixture's, so a stack that keeps a stale snapshot never passes the push row. The control
 * writes bold, italic and bold+italic cells with no stack ops. A calibrated bold-only reader can
 * witness the joint negative when both post-pop fixtures stay plain; every other limited reading
 * remains PROBE TODO, and Supported still requires the complete bold/italic control.
 */
function xtSgrStackHeadless(ctx: LibProbeSource, operation: "push" | "pop"): ProbeCallbackResult {
  const id = operation === "push" ? "modes.xtpushsgr" : "modes.xtpopsgr"
  const expected = `${id}: ${STACK_EXPECTED.sgr[operation]}; a calibrated bold-only reader decides only the joint negative when both post-pop fixtures stay plain, never Supported`
  if (!Number.isSafeInteger(ctx.cols) || ctx.cols < 3) {
    return parserStateResult(null, expected, { cols: ctx.cols }, "Measured grid needs three columns")
  }
  const readBXY = () => {
    const row = activeScreenRow(ctx, 0)
    return { b: ctx.getCell(row, 0), x: ctx.getCell(row, 1), y: ctx.getCell(row, 2) }
  }
  const charsIntact = (cells: ReturnType<typeof readBXY>) =>
    cells.b.char === "B" && cells.x.char === "X" && cells.y.char === "Y"
  const plain = (cell: StackCell) => cell.bold !== true && cell.italic !== true
  const boldItalic = (cell: StackCell) => cell.bold === true && cell.italic === true
  let pushed = false
  try {
    ctx.feed("\x1b[0m\x1b[2J\x1b[1;1H\x1b[1mB\x1b[0m\x1b[3mX\x1b[1mY\x1b[0m")
    const control = readBXY()
    if (!charsIntact(control) || !boldOnly(control.b) || control.x.bold !== false || control.y.bold !== true) {
      return notTestedResult(
        "Open: the control, which should show bold and italic before the test, did not read correctly, so this result cannot be trusted yet.",
        { control },
      )
    }
    const attributesCalibrated = italicOnly(control.x) && boldItalic(control.y)
    const fixture = (prefix: string, pushState: string, changed: string) => {
      ctx.feed(`\x1b[0m\x1b[2J\x1b[1;1H${prefix}${pushState}B`)
      const pushOutput = ctx.feedCapture("\x1b[#{")
      pushed = true
      if (pushOutput.length > 0) return pushOutput
      ctx.feed(`\x1b[0m${changed}X`)
      const popOutput = ctx.feedCapture("\x1b[#}")
      pushed = false
      if (popOutput.length > 0) return popOutput
      ctx.feed("Y\x1b[0m")
      return readBXY()
    }
    const popCells = fixture("", "\x1b[1m", "\x1b[3m")
    if (typeof popCells === "string") return stackOutputResult(popCells)
    const pushCells = fixture("\x1b[1m", "\x1b[3m", "")
    if (typeof pushCells === "string") return stackOutputResult(pushCells)
    const state = { control, popFixture: popCells, pushFixture: pushCells }
    const own = operation === "push" ? { sent: "\x1b[#{", read: pushCells.y } : { sent: "\x1b[#}", read: popCells.y }
    if (!charsIntact(popCells) || !charsIntact(pushCells)) {
      return parserStateResult(null, expected, state, "Stack sequence disturbed the B, X, Y cells")
    }
    if (!attributesCalibrated) {
      if (plain(popCells.y) && plain(pushCells.y)) {
        return decidedOn(
          own,
          stackStateResult(
            {
              pass: false,
              note: "Push/pop jointly left both post-pop fixtures plain after a passing bold control; italic clause unobservable on this reader",
            },
            expected,
            state,
          ),
        )
      }
      return notTestedResult("italic cell attributes in the headless readback (control frame not calibrated)", state)
    }
    const pop: StackReading = boldOnly(popCells.y) ? "restored" : italicOnly(popCells.y) ? "persisted" : "other"
    const push: StackReading = boldItalic(pushCells.y)
      ? "restored"
      : boldOnly(pushCells.y)
        ? "earlier"
        : plain(pushCells.y)
          ? "persisted"
          : "other"
    const verdict = decideStackOperation(operation, pop, push)
    return decidedOn(own, stackStateResult(verdict, expected, { ...state, pop, push }))
  } finally {
    if (pushed) ctx.feed("\x1b[#}")
    ctx.feed("\x1b[0m\x1b[2J\x1b[H")
  }
}

/**
 * Headless XTSAVE/XTRESTORE read-back (#30700, split by operation in #31904): the pixel capture's
 * overflow fixture, read from cells. Every frame writes exactly `cols` Xs then one `!`: with
 * auto-wrap off the `!` overwrites the last column and row 2 stays empty; with wrap on it lands at
 * row 2, column 1. Two controls calibrate both wrap states, so a backend that cannot show either
 * state has no observable for the claim (a coverage record, PROBE TODO) rather than a negative. Two
 * fixtures follow, each graded by one overflow frame after the restore (@cto 6e4f7300, 009e40cd):
 * - Restore control (POP fixture): off, save, on, restore. Off is restored, on persisted.
 * - Overwrite test (PUSH fixture): on, save, off, save, on, restore. Off is restored; on is the
 *   earlier save when the control restored, and persisted when it did not.
 * Wrap on is the default, so every pass value is off: a restore that only resets to the default
 * looks the same as one that restored nothing, and both rows read the joint negative (@cto
 * 0613b68d). On returning while the control passed blames only the save that kept the earlier state.
 * An on-control (on, save, off, restore, expect on) runs after the restore control: a restore that
 * sets off whatever was saved passes both off fixtures, so the control counts as restored only when
 * the on-control also returns on; otherwise restore failed to return a saved on, a negative for the
 * restore row only, since no save is visible through it (vterm 0.10.1, #31904).
 */
function xtModeSaveHeadless(ctx: LibProbeSource, operation: "push" | "pop"): ProbeCallbackResult {
  const id = operation === "push" ? "modes.xtsave" : "modes.xtrestore"
  const expected = `${id}: ${STACK_EXPECTED.mode[operation]}`
  const rows = ctx.getScrollback().screenLines
  if (!Number.isSafeInteger(ctx.cols) || ctx.cols < 2 || !Number.isSafeInteger(rows) || rows < 2) {
    return parserStateResult(null, expected, { rows, cols: ctx.cols }, "Measured grid needs two rows and two columns")
  }
  const xs = "X".repeat(ctx.cols)
  const overflow = () => ({
    last: ctx.getCell(activeScreenRow(ctx, 0), ctx.cols - 1),
    next: ctx.getCell(activeScreenRow(ctx, 1), 0),
  })
  const wrapped = (frame: ReturnType<typeof overflow>) => frame.last.char === "X" && frame.next.char === "!"
  const stayed = (frame: ReturnType<typeof overflow>) => frame.last.char === "!" && frame.next.char !== "!"
  const OFF = "\x1b[?7l"
  const ON = "\x1b[?7h"
  const SAVE = "\x1b[?7s"
  const RESTORE = "\x1b[?7r"
  try {
    ctx.feed(`${OFF}\x1b[0m\x1b[2J\x1b[1;1H${xs}!`)
    const off = overflow()
    ctx.feed(`${ON}\x1b[0m\x1b[2J\x1b[1;1H${xs}!`)
    const on = overflow()
    if (!stayed(off) || !wrapped(on)) {
      return notTestedResult("both auto-wrap states (DECAWM off and on) in the headless readback", {
        rows,
        cols: ctx.cols,
        off,
        on,
      })
    }
    // Save and restore must emit nothing; a reply is returned as the fixture's output instead.
    const fixture = (steps: readonly string[]): ReturnType<typeof overflow> | string => {
      for (const step of steps) {
        if (step === SAVE || step === RESTORE) {
          const output = ctx.feedCapture(step)
          if (output.length > 0) return output
        } else ctx.feed(step)
      }
      ctx.feed(`\x1b[0m\x1b[2J\x1b[1;1H${xs}!`)
      return overflow()
    }
    const control = fixture([OFF, SAVE, ON, RESTORE])
    if (typeof control === "string") return stackOutputResult(control)
    const onControl = fixture([ON, SAVE, OFF, RESTORE])
    if (typeof onControl === "string") return stackOutputResult(onControl)
    const overwrite = fixture([ON, SAVE, OFF, SAVE, ON, RESTORE])
    if (typeof overwrite === "string") return stackOutputResult(overwrite)
    const pop: StackReading = wrapped(control)
      ? "persisted"
      : stayed(control) && wrapped(onControl)
        ? "restored"
        : "other"
    const push: StackReading = stayed(overwrite)
      ? "restored"
      : wrapped(overwrite)
        ? pop === "restored"
          ? "earlier"
          : "persisted"
        : "other"
    const state = {
      rows,
      cols: ctx.cols,
      off,
      on,
      control,
      onControl,
      overwrite,
      autoWrap: ctx.getMode("autoWrap"),
      pop,
      push,
    }
    const own =
      operation === "push"
        ? { sent: SAVE, read: overwrite.next }
        : { sent: RESTORE, read: (stayed(control) ? onControl : control).next }
    // A restore that returns off after on was saved fails the pop claim itself, but hides any save
    // behind it, so only the restore row is negative (@cto 972a8462).
    if (stayed(control) && stayed(onControl)) {
      const alwaysOff = (note: string) => decidedOn(own, parserStateResult(false, expected, state, note))
      if (operation === "pop") return alwaysOff("restore returned DECAWM off after on was saved")
      if (hasAuditedOscInterfaceAbsence(ctx, "vterm-d2")) {
        return alwaysOff(
          "saving DECAWM on and saving DECAWM off restored the same value (DECAWM off); vterm screen.ts:2949 treats CSI ? Pm s and r as reset",
        )
      }
      return stackStateResult(
        {
          pass: null,
          note: "Open: a save can only be seen by restoring it, and restoring always turned line wrap off, whatever we saved, so the restore cannot show whether the save worked.",
        },
        expected,
        state,
      )
    }
    const verdict = decideStackOperation(operation, pop, push)
    const note =
      pop === "persisted" && push === "persisted"
        ? "save then restore restored no earlier state"
        : verdict.note?.replace("push saved no current snapshot", "save kept the earlier saved state")
    return decidedOn(own, stackStateResult({ pass: verdict.pass, note }, expected, state))
  } finally {
    ctx.feed(`${ON}\x1b[0m\x1b[2J\x1b[H`)
  }
}

const COLOR_STACK_BLUE = { r: 0, g: 0, b: 255 }
const COLOR_STACK_GREEN = { r: 0, g: 255, b: 0 }
const COLOR_STACK_MAGENTA = { r: 255, g: 0, b: 255 }

/**
 * Headless XTPUSHCOLORS/XTPOPCOLORS read-back (#30700, split by operation in #31904). Calibration
 * redefines palette index 1 blue, green and magenta, drawing and reading a cell each time, which
 * proves OSC 4 moves the reported foreground at all (on @xterm/headless, the per-instance palette
 * array mirrors _core._inputHandler.onColor events, so OSC 4 cell-color calibration grades that
 * engine-delivered index+rgb event; #31735, @cto 863bef67). Two fixtures follow, each printing X
 * after the change and Y after the pop; Y alone is graded, read before any later palette change can
 * recolor it, and X is never graded, because a correct pop may recolor it (turn362).
 * - POP fixture: set blue, push, set green, X, pop, Y. Blue Y is restored, green Y persisted.
 * - PUSH fixture: set blue (the earlier state), set magenta (the push-time state), push, set green,
 *   X, pop, Y. Magenta Y is restored, blue Y is the earlier state, green Y persisted.
 * Every pass value is a redefined, non-default color, so a pop that resets the palette never passes,
 * and the PUSH fixture's pass value differs from the POP fixture's, so a stack that keeps a stale
 * snapshot never passes the push row (@cto 6e4f7300). A readback whose colors do not follow OSC 4
 * has no observable for the claim (a coverage record, PROBE TODO) rather than a negative.
 */
function xtColorStackHeadless(ctx: LibProbeSource, operation: "push" | "pop"): ProbeCallbackResult {
  const id = operation === "push" ? "modes.xtpushcolors" : "modes.xtpopcolors"
  const expected = `${id}: ${STACK_EXPECTED.color[operation]}`
  if (!Number.isSafeInteger(ctx.cols) || ctx.cols < 2) {
    return parserStateResult(null, expected, { cols: ctx.cols }, "Measured grid needs two columns")
  }
  const osc4 = (hex: string) => `\x1b]4;1;rgb:${hex}\x07`
  const BLUE = osc4("00/00/ff")
  const GREEN = osc4("00/ff/00")
  const MAGENTA = osc4("ff/00/ff")
  let pushed = false
  try {
    const calibrate = (set: string) => {
      ctx.feed(`\x1b[0m\x1b[2J\x1b[1;1H${set}\x1b[38;5;1mA`)
      return ctx.getCell(activeScreenRow(ctx, 0), 0)
    }
    const calibration = { blue: calibrate(BLUE), green: calibrate(GREEN), magenta: calibrate(MAGENTA) }
    const reads = (cell: StackCell, rgb: typeof COLOR_STACK_BLUE) =>
      cell.char === "A" && !!cell.fg && sameRgb(cell.fg, rgb)
    if (
      !reads(calibration.blue, COLOR_STACK_BLUE) ||
      !reads(calibration.green, COLOR_STACK_GREEN) ||
      !reads(calibration.magenta, COLOR_STACK_MAGENTA)
    ) {
      return notTestedResult(
        "Open: changing a palette colour (OSC 4) did not change the colour the screen cell shows, so our test cannot see whether saving and restoring the palette works.",
        calibration,
      )
    }
    const fixture = (before: string) => {
      ctx.feed(`\x1b[0m\x1b[2J\x1b[1;1H${before}`)
      const pushOutput = ctx.feedCapture("\x1b[#P")
      pushed = true
      if (pushOutput.length > 0) return pushOutput
      ctx.feed(`${GREEN}\x1b[38;5;1mX`)
      const popOutput = ctx.feedCapture("\x1b[#Q")
      pushed = false
      if (popOutput.length > 0) return popOutput
      ctx.feed("\x1b[38;5;1mY\x1b[0m")
      return { x: ctx.getCell(activeScreenRow(ctx, 0), 0), y: ctx.getCell(activeScreenRow(ctx, 0), 1) }
    }
    const popCells = fixture(BLUE)
    if (typeof popCells === "string") return stackOutputResult(popCells)
    const pushCells = fixture(BLUE + MAGENTA)
    if (typeof pushCells === "string") return stackOutputResult(pushCells)
    const state = { calibration, popFixture: popCells, pushFixture: pushCells }
    const yOf = (cells: typeof popCells) => (cells.x.char === "X" && cells.y.char === "Y" ? cells.y.fg : undefined)
    const popY = yOf(popCells)
    const pushY = yOf(pushCells)
    if (!popY || !pushY) {
      return parserStateResult(null, expected, state, "X and Y cells after the pop were not exposed")
    }
    const pop: StackReading = sameRgb(popY, COLOR_STACK_BLUE)
      ? "restored"
      : sameRgb(popY, COLOR_STACK_GREEN)
        ? "persisted"
        : "other"
    const push: StackReading = sameRgb(pushY, COLOR_STACK_MAGENTA)
      ? "restored"
      : sameRgb(pushY, COLOR_STACK_BLUE)
        ? "earlier"
        : sameRgb(pushY, COLOR_STACK_GREEN)
          ? "persisted"
          : "other"
    const verdict = decideStackOperation(operation, pop, push)
    const own = operation === "push" ? { sent: "\x1b[#P", read: pushCells.y } : { sent: "\x1b[#Q", read: popCells.y }
    return decidedOn(own, stackStateResult(verdict, expected, { ...state, pop, push }))
  } finally {
    if (pushed) ctx.feed("\x1b[#Q")
    ctx.feed("\x1b]104\x07\x1b[0m\x1b[2J\x1b[H")
  }
}

const ALT_1049_SEED_A = "PRIMARY-A"
const ALT_1049_SEED_B = "PRIMARY-B"
const ALT_1049_MARK = "ALT-MARK"

/** Read the exact characters of a horizontal span; never an inequality shortcut. */
function readAlt1049Span(ctx: LibProbeSource, row: number, length: number, cells: object[] = []): string {
  const activeRow = activeScreenRow(ctx, row)
  const span = Array.from({ length }, (_, index) => ctx.getCell(activeRow, index))
  cells.push(...span)
  return span.map(({ char }) => char).join("")
}

function alt1049SpanBlank(ctx: LibProbeSource, row: number, length: number): boolean {
  const activeRow = activeScreenRow(ctx, row)
  for (let index = 0; index < length; index += 1) {
    if (!isBlank(ctx.getCell(activeRow, index).char)) return false
  }
  return true
}

/** What one alternate-screen mode promises; ?47, ?1047 and ?1049 share the one seeded roundtrip below. */
interface AltScreenMode {
  /** The private mode the roundtrip sets and resets: CSI ? <mode> h enters, CSI ? <mode> l leaves. */
  readonly mode: 47 | 1047 | 1049
  /**
   * Entry must blank the seeded spans. Only ?1049 promises that: xterm clears ?1047's alternate buffer
   * on EXIT (DECRST 1047, "clearing screen first if in the Alternate Screen Buffer"), and ?47 leaves
   * clearing implementation-defined, so both grade entry by the primary seeds not showing (#30702).
   */
  readonly clearsOnEnter: boolean
  /** Leaving must clear the alternate buffer (1047 only, DECRST 1047): a second entry shows ALT-MARK gone. */
  readonly clearsOnExit: boolean
  /** Only 1049 saves the cursor on entry and restores it on exit. */
  readonly savesCursor: boolean
}

const ALT_SCREEN_1049: AltScreenMode = { mode: 1049, clearsOnEnter: true, clearsOnExit: false, savesCursor: true }
const ALT_SCREEN_1047: AltScreenMode = { mode: 1047, clearsOnEnter: false, clearsOnExit: true, savesCursor: false }
const ALT_SCREEN_47: AltScreenMode = { mode: 47, clearsOnEnter: false, clearsOnExit: false, savesCursor: false }

/**
 * #45532 case 4b (@cto 8c2560c8): modes 47 and 1047 must act on ONE alternate screen. Text written under
 * 1047 has to be visible through mode 47 before any exit read; a library that keeps two buffers could read a
 * false Supported from the wrong one. This runs as its own short sequence after the measured roundtrip, and only
 * when that roundtrip read Supported, so it cannot disturb the exit-clear read: enter 1047, write the mark,
 * enter 47, read that row, then leave both.
 * Returns null when the two modes agree (or when the geometry is too small for the roundtrip to grade anyway).
 */
function altScreenSharedWith47(ctx: LibProbeSource): ProbeCallbackResult | null {
  const rows = ctx.getScrollback().screenLines
  const cols = ctx.cols
  const mark = "SHARED47"
  if (!Number.isSafeInteger(rows) || !Number.isSafeInteger(cols) || rows < 3 || cols < mark.length) return null
  try {
    ctx.feed("\x1b[2J\x1b[H\x1b[?1047h")
    ctx.feed(mark)
    ctx.feed("\x1b[?47h")
    const seen = readAlt1049Span(ctx, 0, mark.length)
    if (seen === mark) return null
    return notTestedResult(
      "Open: modes 47 and 1047 showed different alternate screens, so leaving 1047 cannot be credited with clearing the screen the test wrote to.",
      { seen, mark },
    )
  } catch (error) {
    return alt1049ReadbackInconclusive(
      "?47 and ?1047 share one alternate screen",
      "Shared-screen readback failed",
      error,
    )
  } finally {
    try {
      ctx.feed("\x1b[?47l\x1b[?1047l\x1b[0m\x1b[2J\x1b[H")
    } catch {
      // The roundtrip that follows seeds and clears its own screen; a failed cleanup here is not a verdict.
    }
  }
}

type AlternateReflowPhase = {
  id: "alternate-grow" | "alternate-shrink"
  from: 12 | 20
  to: 12 | 20
  outcome: "reflow" | "preserved-wraps" | "truncated" | "invalid" | "identity-unavailable" | "not-entered"
  status: "supported" | "unsupported" | "probe-todo" | "probe-invalid"
  reason: string
}

type AltScreenRoundtripFacts = Readonly<{
  before: Readonly<{ x: number; y: number }>
  seedA: string
  seedB: string
  mark: string
}>

/**
 * One measured alternate-screen roundtrip, shared by the 1049 enter and exit callbacks and by the
 * ?47 and ?1047 callbacks (#30702). Existing ctx only: feed, getCell, getCursor, getScrollback and
 * cols. No rows API and no entry-homing requirement. EVERY callback grades supported only when the
 * entire seeded roundtrip holds: alternate spans that left the primary seed (blank for the clearing
 * modes 1049 and 1047; ?47's clearing is implementation-defined, so its spans only must not still
 * show the seed), distinct ALT-MARK readback, exact PRIMARY-A/PRIMARY-B restoration, ALT-MARK absent
 * from the restored position, for 1049 alone saved-cursor restoration, and for 1047 alone the exit
 * clear (DECRST 1047): a second entry after the restore must show ALT-MARK gone. Inadequate geometry,
 * an unmeasured seed, an unavailable readback and an unattributed restoration failure are
 * inconclusive; a negative needs measured setup plus a feature-specific failed assertion. 1049
 * splits enter and exit into two features, so its restoration failure cannot be attributed to
 * either; ?47 and ?1047 are each ONE swap feature (phase "roundtrip"), so a measured restoration
 * failure is that feature's own negative. Cleanup leaves the mode in finally and stays loud: a
 * cleanup failure is never swallowed into a result.
 */
function altScreenRoundtrip(
  ctx: LibProbeSource,
  screen: AltScreenMode,
  phase: "enter" | "exit" | "roundtrip",
  expected: string,
  measureReflow?: (ctx: LibProbeSource, facts: AltScreenRoundtripFacts) => AlternateReflowPhase | undefined,
): ProbeCallbackResult {
  const enter = `\x1b[?${screen.mode}h`
  const leave = `\x1b[?${screen.mode}l`
  const rows = ctx.getScrollback().screenLines
  const cols = ctx.cols
  const needed = Math.max(ALT_1049_SEED_A.length, ALT_1049_SEED_B.length, ALT_1049_MARK.length)
  // Pre-cursor parks at row 4/col 6 (\x1b[5;7H): 1049's measured geometry must cover the seeds,
  // the marker AND that saved cursor, so 5 rows are required, not just 3. A mode that saves no
  // cursor needs only the seeded rows.
  const minRows = screen.savesCursor ? 5 : 3
  if (!Number.isSafeInteger(rows) || !Number.isSafeInteger(cols) || rows < minRows || cols < needed) {
    return parserStateResult(
      null,
      expected,
      { rows, cols, needed },
      `${screen.mode} fixture needs at least ${minRows} visible rows and ${needed} columns`,
    )
  }
  ctx.feed("\x1b[2J\x1b[1;1H" + ALT_1049_SEED_A)
  ctx.feed("\x1b[3;1H" + ALT_1049_SEED_B)
  ctx.feed("\x1b[5;7H")
  let before: { x: number; y: number }
  let seedA: string
  let seedB: string
  try {
    before = { ...ctx.getCursor() }
    seedA = readAlt1049Span(ctx, 0, ALT_1049_SEED_A.length)
    seedB = readAlt1049Span(ctx, 2, ALT_1049_SEED_B.length)
  } catch (error) {
    return alt1049ReadbackInconclusive(expected, "Primary seed readback failed", error)
  }
  if (seedA !== ALT_1049_SEED_A || seedB !== ALT_1049_SEED_B) {
    return parserStateResult(null, expected, { rows, cols, seedA, seedB }, "Primary seed was not measured")
  }
  // The saved-cursor claim (1049 only) is only measurable if the pre-cursor was actually parked at
  // the commanded row 4/col 6. A constant getCursor would make before==after trivially true, so an
  // unmeasured or mismatched pre-cursor is setup failure, checked before 1049h is fed.
  if (
    screen.savesCursor &&
    (!Number.isSafeInteger(before.x) || !Number.isSafeInteger(before.y) || before.x !== 6 || before.y !== 4)
  ) {
    return parserStateResult(
      null,
      expected,
      { before, expectedCursor: { x: 6, y: 4 } },
      "Parked pre-cursor was not measured at row 4/col 6",
    )
  }
  let roundtripFailure: { error: unknown } | undefined
  try {
    ctx.feed(enter)
    let blankA: boolean
    let blankB: boolean
    let seedShown: boolean
    const cells: object[] = []
    try {
      blankA = alt1049SpanBlank(ctx, 0, ALT_1049_SEED_A.length)
      blankB = alt1049SpanBlank(ctx, 2, ALT_1049_SEED_B.length)
      seedShown =
        readAlt1049Span(ctx, 0, ALT_1049_SEED_A.length, cells) === ALT_1049_SEED_A ||
        readAlt1049Span(ctx, 2, ALT_1049_SEED_B.length, cells) === ALT_1049_SEED_B
    } catch (error) {
      return alt1049ReadbackInconclusive(expected, "Alternate-buffer readback failed", error)
    }
    // A clearing mode must show blank seeded spans. ?47 and ?1047 leave entry clearing implementation-
    // defined, so only a span that still shows its primary seed fails their entry; other alternate
    // content passes.
    const entered = screen.clearsOnEnter ? blankA && blankB : !seedShown
    if (!entered) {
      const state = { seedA, seedB, blankA, blankB, ...(!screen.clearsOnEnter && { seedShown }) }
      if (phase === "exit") {
        // An unqualified entry is a missing prerequisite for the exit: PROBE TODO, and source never decides it
        // (#32246, @cto batch7 A-F1 and 84e7b78b).
        return notTestedResult(
          "Open: switching to the alternate screen did not show, so we cannot tell whether switching back worked.",
          state,
        )
      }
      const last = cells.at(-1)
      return decidedOn(
        last && { sent: enter, read: last },
        parserStateResult(
          false,
          expected,
          state,
          screen.clearsOnEnter
            ? `CSI ? ${screen.mode} h did not clear the seeded primary spans`
            : `CSI ? ${screen.mode} h left a seeded primary span visible`,
        ),
      )
    }
    ctx.feed("\x1b[1;1H" + ALT_1049_MARK)
    let mark: string
    try {
      mark = readAlt1049Span(ctx, 0, ALT_1049_MARK.length)
    } catch (error) {
      return alt1049ReadbackInconclusive(expected, "Alternate-marker readback failed", error)
    }
    if (mark !== ALT_1049_MARK) {
      return parserStateResult(null, expected, { mark }, "Alternate marker was not measured")
    }
    const reflow = measureReflow?.(ctx, Object.freeze({ before: Object.freeze({ ...before }), seedA, seedB, mark }))
    const held = screen.clearsOnExit ? ctx.getScrollback().alternateRows : undefined
    ctx.feed(leave)
    const remaining = held === undefined ? undefined : ctx.getScrollback().alternateRows
    let restoredA: string
    let restoredB: string
    let leaked: boolean
    let after: { x: number; y: number }
    try {
      restoredA = readAlt1049Span(ctx, 0, ALT_1049_SEED_A.length)
      restoredB = readAlt1049Span(ctx, 2, ALT_1049_SEED_B.length)
      leaked = readAlt1049Span(ctx, 0, ALT_1049_MARK.length) === ALT_1049_MARK
      after = { ...ctx.getCursor() }
    } catch (error) {
      return alt1049ReadbackInconclusive(expected, "Restored-primary readback failed", error)
    }
    if (held !== undefined) {
      const evidence = { seedA, seedB, mark, held, remaining, restoredA, restoredB, leaked }
      if (
        Number.isSafeInteger(held) &&
        held > 0 &&
        remaining === 0 &&
        !leaked &&
        restoredA === seedA &&
        restoredB === seedB
      )
        return parserStateResult(true, expected, evidence, "After leaving 1047 the alternate screen is empty.")
      return notTestedResult(
        "The row counts and primary markers did not prove that leaving 1047 emptied the alternate screen",
        evidence,
      )
    }
    // Without a direct row count, DECRST 1047 clears the alternate buffer on exit, so this check enters once more
    // after the measured restore and reads the marker span: a BLANK span is the clear, ALT-MARK still
    // shown is the feature's own negative, and any other content (a partial clear) is inconclusive by
    // name. No other mode promises an exit clear (#30702).
    // #45532 case 4: DECRST 1047's clear must be read before anything enters the alternate screen again,
    // through the legacy ?47 access the app path also uses, and only after that access is shown to retain
    // text. Otherwise a library that clears on ENTRY reads identically blank and passes.
    const legacyEnter = "\x1b[?47h"
    const legacyLeave = "\x1b[?47l"
    const altRetain = "ALT-RETAIN"
    let alternateAfterExit: string | undefined
    let alternateAfterExitBlank = false
    let retention: string | undefined
    if (screen.clearsOnExit) {
      ctx.feed(legacyEnter)
      try {
        alternateAfterExit = readAlt1049Span(ctx, 0, ALT_1049_MARK.length)
        alternateAfterExitBlank = alt1049SpanBlank(ctx, 0, ALT_1049_MARK.length)
      } catch (error) {
        return alt1049ReadbackInconclusive(expected, "Alternate-after-exit readback failed", error)
      } finally {
        ctx.feed(legacyLeave)
      }
      // Qualify that read: the ?47 route must actually switch away from the primary and must keep text
      // written inside it, or a blank (or mirrored) span proves nothing about DECRST 1047. Painting happens
      // after the target read, so it cannot erase the evidence.
      let routeShowsPrimary = false
      try {
        ctx.feed(legacyEnter)
        routeShowsPrimary = readAlt1049Span(ctx, 0, ALT_1049_SEED_A.length) === ALT_1049_SEED_A
        ctx.feed("\x1b[0m\x1b[2J\x1b[H" + altRetain)
        ctx.feed(legacyLeave + legacyEnter)
        retention = readAlt1049Span(ctx, 0, altRetain.length)
      } catch (error) {
        return alt1049ReadbackInconclusive(expected, "Alternate-retention readback failed", error)
      } finally {
        ctx.feed(legacyLeave)
      }
      // Product ruling (@cpo/term 519b8d3d, wording in b61e65dd): without a route that keeps alternate text the
      // result is To do, never Supported or Unsupported. The two ways that route can fail are named apart, in
      // the product's own words, because they are different defects in a library: the ?47 access leaving the
      // primary visible at all, and the alternate losing its text across the re-entry.
      const qualification = { alternateAfterExit, retention, routeShowsPrimary, seedA, seedB }
      if (routeShowsPrimary) {
        return notTestedResult(
          "Open: CSI ? 47 h left the primary screen visible, so we could not look at the alternate screen after 1047 was left.",
          qualification,
        )
      }
      if (retention !== altRetain) {
        return notTestedResult(
          "Open: text written to the alternate screen was gone after leaving and re-entering it with mode 47, so we cannot tell whether leaving 1047 cleared it.",
          qualification,
        )
      }
    }
    const state = {
      before,
      seedA,
      seedB,
      mark,
      restoredA,
      restoredB,
      leaked,
      after,
      ...(screen.clearsOnExit && { alternateAfterExit, retention }),
    }
    const failures: string[] = []
    if (restoredA !== ALT_1049_SEED_A) failures.push("PRIMARY-A not restored")
    if (restoredB !== ALT_1049_SEED_B) failures.push("PRIMARY-B not restored")
    if (leaked) failures.push("ALT-MARK leaked into the restored position")
    // Cursor placement across resize is unresolved, so it cannot veto buffer reflow evidence.
    // Keep both cursor readings in state; ordinary no-resize 1049 still requires equality.
    const resized = reflow && reflow.from !== reflow.to
    if (screen.savesCursor && !resized && (after.x !== before.x || after.y !== before.y)) {
      failures.push("saved cursor not restored")
    }
    if (screen.clearsOnExit && alternateAfterExit === ALT_1049_MARK) {
      failures.push(
        `ALT-MARK still shown through DECSET47 after exit: CSI ? ${screen.mode} l did not clear the alternate buffer on exit`,
      )
    }
    if (failures.length === 0) {
      if (screen.clearsOnExit && !alternateAfterExitBlank) {
        return parserStateResult(
          null,
          expected,
          state,
          `Alternate buffer read through DECSET47 after exit shows other content, neither blank nor ALT-MARK: ${JSON.stringify(alternateAfterExit)}`,
        )
      }
      // A second entry only counts when 47 and 1047 use the same alternate buffer.
      if (screen.clearsOnExit) return altScreenSharedWith47(ctx) ?? parserStateResult(true, expected, state)
      return parserStateResult(true, expected, state)
    }
    if (phase === "roundtrip") {
      // One swap feature owns both directions, so a primary that did not come back, or a marker
      // that reached it, after a measured seed, entry and marker is its own negative.
      return parserStateResult(false, expected, state, `${screen.mode} roundtrip failed: ` + failures.join("; "))
    }
    return parserStateResult(
      null,
      expected,
      state,
      `${screen.mode} roundtrip failed: ` +
        failures.join("; ") +
        "; cannot attribute failure to enter or exit: blank spans and ALT-MARK do not distinguish an alternate buffer from erasure, and cursor mismatch does not distinguish save from restore",
    )
  } catch (error) {
    roundtripFailure = { error }
    throw error
  } finally {
    // Existing mode callbacks retain their exact cleanup and error behavior. Reflow's inserted
    // measurement must retain a failed measured leave as well as a failed finally-leave.
    if (!measureReflow) ctx.feed(leave + "\x1b[0m")
    else {
      try {
        ctx.feed(leave + "\x1b[0m")
      } catch (error) {
        if (!roundtripFailure) throw error
        const errors = [roundtripFailure.error, error]
        throw new AggregateError(
          errors,
          errors.map((cause) => (cause instanceof Error ? cause.message : String(cause))).join("; "),
          { cause: errors[0] },
        )
      }
    }
  }
}

/** @internal Reflow-only measurement inside the existing, seeded 1049 roundtrip; not a mode grade. */
export function measureAlternateReflow(
  ctx: LibProbeSource,
  measure: (ctx: LibProbeSource, facts: AltScreenRoundtripFacts) => AlternateReflowPhase,
): { roundtrip: ProbeCallbackResult; measurement?: AlternateReflowPhase; measurementError?: string } {
  let measurement: AlternateReflowPhase | undefined
  let failure: { error: unknown } | undefined
  let roundtrip: ProbeCallbackResult
  try {
    roundtrip = altScreenRoundtrip(
      ctx,
      ALT_SCREEN_1049,
      "enter",
      "Primary restored after alternate reflow",
      (source, facts) => {
        try {
          measurement = measure(source, facts)
          return measurement
        } catch (error) {
          // The slot cannot change roundtrip policy: both measured and final leaves still execute.
          failure = { error }
          // silent-fallback-allow: The caller records this error as an invalid phase; original causes remain available if cleanup also fails.
          return undefined
        }
      },
    )
  } catch (error) {
    if (!failure) throw error
    const errors = [failure.error, error]
    throw new AggregateError(
      errors,
      errors.map((cause) => (cause instanceof Error ? cause.message : String(cause))).join("; "),
      { cause: errors[0] },
    )
  }
  return {
    roundtrip,
    ...(measurement !== undefined && { measurement }),
    ...(failure && {
      measurementError: failure.error instanceof Error ? failure.error.message : String(failure.error),
    }),
  }
}

function alt1049ReadbackInconclusive(expected: string, note: string, error: unknown): ProbeCallbackResult {
  const message = error instanceof Error ? error.message : String(error)
  return parserStateResult(null, expected, { readbackError: message }, note)
}

const LR_MARGIN_EXPECTED =
  "With DECAWM on and DECSLRM 3;6, writing ABCDE from 1;3 wraps E to 2;3; without margins E stays at 1;7"

/**
 * Headless DECLRMM effect: qualify both deciding cell positions, then compare the same write
 * without and with margins. This needs no ICH implementation or mode-state support claim.
 * Cleanup resets margins while DECLRMM is set, leaves it, and restores the incoming DECAWM
 * reading when available (otherwise the explicitly established on state).
 */
function leftRightMarginHeadless(ctx: LibProbeSource): ProbeCallbackResult {
  const rows = ctx.getScrollback().screenLines
  if (!Number.isSafeInteger(ctx.cols) || ctx.cols < 8 || !Number.isSafeInteger(rows) || rows < 2) {
    return parserStateResult(
      null,
      LR_MARGIN_EXPECTED,
      { cols: ctx.cols, rows },
      "Measured grid needs two rows and eight columns",
    )
  }
  const cells: { char: string }[] = []
  const read = () => {
    const origin = activeScreenRow(ctx, 0)
    const char = (row: number, col: number) => {
      const cell = ctx.getCell(origin + row, col)
      cells.push(cell)
      return isBlank(cell.char) ? " " : cell.char
    }
    return { wrapped: char(1, 2), unbounded: char(0, 6) }
  }
  const wrapped = (state: ReturnType<typeof read>) => state.wrapped === "E" && state.unbounded === " "
  const unbounded = (state: ReturnType<typeof read>) => state.wrapped === " " && state.unbounded === "E"
  const incomingWrap = ctx.getMode("autoWrap")
  const reset = "\x1b[?69h\x1b[s\x1b[?69l\x1b[?7h\x1b[0m\x1b[2J\x1b[H"
  try {
    ctx.feed(`${reset}\x1b[2;3HE`)
    const placement = read()
    ctx.feed(`${reset}\x1b[1;3HABCDE`)
    const control = read()
    if (!wrapped(placement) || !unbounded(control)) {
      return notTestedResult(NO_SAME_PATH_CONTROL, { placement, control })
    }
    const tested = `${reset}\x1b[?69h\x1b[3;6s\x1b[1;3HABCDE`
    ctx.feed(tested)
    const target = read()
    const state = { placement, control, margins: "3-6", target }
    const decided = { sent: tested, read: cells.at(-1)! }
    if (wrapped(target)) return decidedOn(decided, parserStateResult(true, LR_MARGIN_EXPECTED, state))
    if (unbounded(target)) {
      return decidedOn(
        decided,
        parserStateResult(
          false,
          LR_MARGIN_EXPECTED,
          state,
          "Write under DECSLRM 3;6 stayed unbounded at 1;7 with 2;3 blank, exactly as the control without margins did",
        ),
      )
    }
    return parserStateResult(
      null,
      LR_MARGIN_EXPECTED,
      state,
      "Write under margins 3-6 left neither the calibrated wrap nor the exact unbounded placement",
    )
  } finally {
    ctx.feed(`\x1b[?69h\x1b[s\x1b[?69l${incomingWrap === false ? "\x1b[?7l" : "\x1b[?7h"}\x1b[0m\x1b[2J\x1b[H`)
  }
}

const DECSSCLS_JUMP = "\x1b[9 p"
const DECSSCLS_SLOW = "\x1b[0 p"
const DECSSCLS_SETTLE_MS = 300
/** How many looks the jump control gets to come to rest (the held-view rule: up to 6 looks until two in a row match). */
const DECSSCLS_CONTROL_SETTLE_LOOKS = 6
const DECSSCLS_LINES_PER_SECOND = 9
/**
 * Rows the burst must overrun the measured screen by, so scrolling is forced at any geometry, and
 * enough of the throttled window survives the capture latency for the timing bound to be decisive.
 *
 * 34, not 16 or 29 (34722). The target band is first read after two captures, and on the 2026-11-17
 * image that read took 1932 ms (cmux), 2001 ms (VS Code) and 2155 ms (Cursor) on run 44200861479,
 * plus 3044 ms (VS Code) on run 44197283015. At 16 the window was 1889 ms, so every arm landed
 * outside its own window and the row went probe-invalid, replacing a decided `unsupported` with
 * nothing. At 29 the bound was 3184 ms, which the 3044 ms arm still passes by 140 ms - inside
 * DECSSCLS_TIMING_MARGIN_MS, so that arm was not confined either. Sizing is the slowest measured
 * arm under the 20 percent headroom rule plus the margin: 3044 x 1.2 = 3653, + 150 = 3803 ms, which
 * needs 35 scrolled lines. At the editors measured p90 per-frame cost (1.50 s) that leaves two
 * captures plus a frame inside the window; the native terminals (0.82-0.85 s p90) sit far inside it.
 * 34 rows over a 24-row screen is 35 scrolled lines, so ceil(35 / 9 * 1000) = 3889 ms and the
 * timing bound is 3739 ms. The phase settle becomes 4389 ms. Measured against that: at 16 rows the
 * whole probe spanned 11514 ms (cmux), 11948 ms (VS Code) and 12960 ms (Cursor) over 9 captures
 * each in run 44200861479, and this change adds the 2000 ms of settle it lengthens plus the
 * throttled scroll of 18 more lines (about 2 s at 9 lines per second), so about 17 s against the
 * 30 s default wall this probe inherits.
 */
const DECSSCLS_OVERFLOW_ROWS = 34
/**
 * The marker band is authored this many lines before the burst's last line. The burst runs
 * DECSSCLS_OVERFLOW_ROWS lines past the screen and its trailing line feed leaves one blank row
 * under the text, so seven lines before the last settles the band at screen row `rows - 8`: above
 * the cursor, inside the witness.
 */
const DECSSCLS_MARKER_LINES_BEFORE_BURST_END = 7
/**
 * The second target frame is taken this long after the throttle window closes. A terminal that
 * honours the rate has finished by then; one that is merely slow has not, and that grades
 * inconclusive rather than unsupported.
 */
const DECSSCLS_SETTLE_MARGIN_MS = 500
/** A full-width band whose pixels are identical wherever the row lands. */
const decssclsBand = (cols: number): string => `\x1b[48;5;196m${" ".repeat(cols)}\x1b[0m`
/**
 * Slack under the throttled window. At 9 lines per second one line takes 111 ms, so 150 ms is more
 * than a full line: a terminal that honours the rate moves at least one line between the first and
 * second target frame, while a capture that returns a few milliseconds either side of the bound
 * cannot flip the verdict on its own.
 */
const DECSSCLS_TIMING_MARGIN_MS = 150
/**
 * DECSCLM smooth scrolling, the mode DECSSCLS's documented rate applies to. Both phases set it, and
 * the probe reads DECSCLM before it starts (DECRQM 4) so the finally can put back exactly what it
 * found. No run-level reset exists between probes, so a probe that leaves smooth scrolling on would
 * change the timing of every later row that never asked for it.
 */
const DECSSCLM_SMOOTH = "\x1b[?4h"
const DECSSCLM_JUMP = "\x1b[?4l"

/** The burst overruns the measured screen by a fixed margin, so no context can absorb it without scrolling. */
function decssclsBurst(rows: number, cols: number): { text: string; lines: number; markerLine: number } {
  const lines = rows + DECSSCLS_OVERFLOW_ROWS
  const markerLine = lines - DECSSCLS_MARKER_LINES_BEFORE_BURST_END
  const band = decssclsBand(cols)
  return {
    text:
      Array.from({ length: lines }, (_, index) => (index + 1 === markerLine ? band : `line ${index + 1}`)).join(
        "\r\n",
      ) + "\r\n",
    lines,
    markerLine,
  }
}

/**
 * The cell region a phase compares: the top rows of the text area, above the row the burst leaves
 * the cursor on, so no cursor repaint reaches it and scrolling has to move text through it.
 */
function decssclsWitness(rows: number, cols: number): CaptureCells {
  return { top: 1, left: 1, bottom: rows - 1, right: cols }
}

interface DecssclsPair {
  /** True when the two frames were cropped from the same rectangle, so their digests compare. */
  sameRectangle: boolean
  /** The region digest changed between the pair: content moved through the witness region. */
  changed: boolean
  /** The two frames' region digests, in capture order, so a decided verdict can cite them. */
  digests: readonly [string, string]
  /** When the witness capture completed, in ms. Reported; the band frame's time decides the window. */
  firstElapsedMs: number
  /** When the first band capture completed, in ms: the decisive bound for "inside the window". */
  firstBandElapsedMs: number
  screenshotRef: string
  rectangles: readonly [CaptureRectangle, CaptureRectangle]
  /** Whether the marker band was found at its settled row in each frame. */
  band: readonly [boolean, boolean]
  /** The band's first frame, and the text it was taken after: the reading that says whether the scroll was slowed. */
  firstBand: DecidedOn
  bandDigests: readonly [string, string]
  /** How many looks the phase took (2 for target; 2..6 for the jump control's rest check). */
  looks: number
  /** Whether the very first band capture (t0) matched the marker reference. */
  initialBandMatched: boolean
}

/**
 * DECSSCLS (CSI Ps SP p) sets presentation speed and has no query. The same-run control sets jump
 * scrolling; the target sets the documented 9-lines-per-second rate. Each phase takes two frames of
 * the same screen and a one-row capture at the marker's settled row: the first frame as soon as the
 * collector can after the burst, the second after the settle delay (for the target, after the
 * throttled window would have closed). The burst overruns the MEASURED row count, so every context
 * has to scroll; that alone does not attribute a frame difference to scrolling.
 *
 * The witness comparison is raw-pixel region digests of ONE cells rectangle, never the encoded frame
 * ref: a repaint cannot move text through a crop that excludes the cursor row, so a changed region
 * means content moved. The band is an independent witness: authored above the burst's last line, so
 * a jump puts it at its settled row immediately, an honoured scroll brings it there after the
 * window, and a slower scroll has not brought it there yet.
 *
 * A target is `supported` only when the band arrives (absent at the first band capture, present at
 * the second) and the witness changed, while the jump control stayed identical. A band present in
 * the target's first band capture, inside the throttled window, is `unsupported`: the terminal put
 * the final content there without honouring the rate. The band capture's own time decides the
 * window, so a slow witness read cannot smuggle a late band into an early bound. Everything else is
 * `inconclusive` with a named reason: the band has not arrived, the band contradicts the witness,
 * the control moved, the first band capture landed after the window could have finished, or the
 * frames were cropped from different rectangles.
 */
async function decsscls(ctx: TermProbeSource): Promise<ProbeCallbackResult> {
  const captureCallback = ctx.capture
  if (!captureCallback) {
    raiseRefusedCapture(ctx, "DECSSCLS needs rendered frames")
    return notTestedResult(
      "DECSSCLS needs rendered frames; this context exposes no pixel capture callback (a text-only arm keeps its buffer, not its viewport)",
      { capture: false },
    )
  }
  const frames: ObservationFrame[] = []
  const rows = ctx.rows
  if (!Number.isSafeInteger(rows) || rows < 1) {
    return notTestedResult("DECSSCLS needs a measured screen height to force a real scroll", {
      rows,
    })
  }
  if (rows < 2) {
    return notTestedResult(
      "DECSSCLS needs at least two rows: its witness sits ABOVE the cursor row, and a one-row screen has no row above it",
      { rows },
    )
  }
  if (rows < 10) {
    return notTestedResult(
      "DECSSCLS marker needs a measured screen of at least 10 rows to place a band above the cursor",
      { rows },
    )
  }
  const cols = ctx.cols
  const geometry = ctx.captureGeometry?.geometry
  if (!Number.isSafeInteger(cols) || cols < 1 || geometry === undefined) {
    if (Number.isSafeInteger(cols) && cols >= 1 && geometry === undefined) {
      raiseRefusedCapture(ctx, "DECSSCLS needs a measured pixel geometry to digest a cell region")
    }
    const refusal = ctx.captureGeometryRefusal
    return notTestedResult(
      refusal === undefined
        ? "DECSSCLS needs a measured pixel geometry to digest a cell region"
        : `DECSSCLS needs a measured pixel geometry to digest a cell region; this run refused capture geometry: ${refusal}`,
      {
        rows,
        cols,
        geometry: geometry !== undefined,
        ...(refusal !== undefined && { captureGeometryRefusal: refusal }),
      },
    )
  }
  const priorMode = await ctx.queryMode(4)
  const restoreMode = priorMode === "set" ? DECSSCLM_SMOOTH : DECSSCLM_JUMP
  const restoredDecsclm =
    priorMode === "set"
      ? "smooth (CSI ?4h), as read before the probe"
      : priorMode === "reset"
        ? "jump (CSI ?4l), as read before the probe"
        : "jump (CSI ?4l); prior DECSCLM unknown, restored reset"
  const burst = decssclsBurst(rows, cols)
  // The clear and home fill the first `rows` lines without scrolling, so only the rest line-feeds
  // scroll. The window counts those scrolls, not the burst length.
  const scrolledLines = Math.max(1, burst.lines - rows + 1)
  const throttledDurationMs = Math.ceil((scrolledLines / DECSSCLS_LINES_PER_SECOND) * 1000)
  const witness = decssclsWitness(rows, cols)
  // The burst's last authored line settles on the cursor row, so the band's settled row is its
  // authored line minus every line the burst scrolled off the top. That is `rows - 8` by design;
  // deriving it from the bytes keeps the reference sample and the capture on the row the burst
  // actually paints, including the trailing line feed's own scroll.
  const markerRow = burst.markerLine - scrolledLines
  const markerCells = { top: markerRow, left: 1, bottom: markerRow, right: cols }
  const captureRegion = async (
    role: ObservationFrame["role"],
    label: string,
    cells: CaptureCells,
  ): Promise<{ cells: string; rectangle: CaptureRectangle; ref: string; frame: ObservationFrame }> => {
    const frame = await captureCallback({ role, label, cells, pixelGeometry: geometry })
    frames.push(frame)
    if (frame.kind === "text-cells") {
      throw new Error(
        `${label}: DECSSCLS reads presentation speed from pixels; the capture adapter returned a text-cells frame, whose buffer can jump while the viewport still scrolls`,
      )
    }
    const digests = frameDigests(frame)
    if (digests.cells === undefined || digests.whole === undefined || frame.regionRectangle === undefined) {
      throw new Error(
        `${label}: the capture adapter returned a pixels frame with no digest for the requested cells (cells ${String(digests.cells)}, whole ${String(digests.whole)}, rectangle ${String(frame.regionRectangle)})`,
      )
    }
    return { cells: digests.cells, rectangle: frame.regionRectangle, ref: frame.ref, frame }
  }
  const capture = (role: ObservationFrame["role"], label: string) => captureRegion(role, label, witness)
  const captureBand = (role: ObservationFrame["role"], label: string) => captureRegion(role, label, markerCells)
  let markerRef = ""
  const sameRect = (a: CaptureRectangle, b: CaptureRectangle): boolean =>
    a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height
  const phase = async (
    role: ObservationFrame["role"],
    setting: string,
    label: string,
    settleMs: number,
  ): Promise<DecssclsPair> => {
    ctx.write(DECSSCLM_SMOOTH)
    const startedAt = sourceNow(ctx)
    const sent = "\x1b[2J\x1b[H" + setting + burst.text
    ctx.write(sent)
    let first = await capture(role, `${label} t0`)
    const firstElapsedMs = sourceNow(ctx) - startedAt
    let firstBand = await captureBand(role, `${label} t0 band`)
    const firstBandElapsedMs = sourceNow(ctx) - startedAt
    const initialBandFrame = firstBand.frame
    const initialBandMatched = firstBand.cells === markerRef
    await new Promise<void>((resolve) => {
      setTimeout(resolve, settleMs)
    })
    let second = await capture(role, `${label} t1`)
    let secondBand = await captureBand(role, `${label} t1 band`)
    let sameRectangle = sameRect(first.rectangle, second.rectangle)
    let looks = 2
    if (role === "control") {
      // #34529 Piece 65: a fading Mac scroll bar can move the jump control between look 1 and look 2.
      // Apply the held-view rest rule: take up to 6 looks until two in a row have the exact same witness
      // digest and settled marker band; if still not at rest after 6 looks, leave the row open.
      const atRest = () =>
        sameRectangle && first.cells === second.cells && firstBand.cells === markerRef && secondBand.cells === markerRef
      for (let look = 3; look <= DECSSCLS_CONTROL_SETTLE_LOOKS && sameRectangle && !atRest(); look++) {
        await new Promise<void>((resolve) => {
          setTimeout(resolve, settleMs)
        })
        const next = await capture(role, `${label} t${look - 1}`)
        const nextBand = await captureBand(role, `${label} t${look - 1} band`)
        first = second
        firstBand = secondBand
        second = next
        secondBand = nextBand
        looks = look
        sameRectangle = sameRect(first.rectangle, second.rectangle)
      }
    }
    return {
      sameRectangle,
      changed: first.cells !== second.cells,
      digests: [first.cells, second.cells],
      firstElapsedMs,
      firstBandElapsedMs,
      screenshotRef: second.ref,
      rectangles: [first.rectangle, second.rectangle],
      band: [firstBand.cells === markerRef, secondBand.cells === markerRef],
      firstBand: { sent, read: initialBandFrame },
      bandDigests: [firstBand.cells, secondBand.cells],
      looks,
      initialBandMatched,
    }
  }
  const restored =
    "CSI 0 SP p, and DECSCLM restored to the mode read before the probe; the DECSSCLS speed itself is not queryable"
  try {
    // Calibration belongs to the current screen. Entering another buffer here can move its pixel
    // origin while the adapter still crops with the calibrated one (the retained Warp control).
    beginCaptureLifecycle(ctx)
    ctx.write("\x1b[2J\x1b[H" + "\r\n".repeat(markerRow - 1) + decssclsBand(cols) + "\r\n")
    markerRef = (await captureBand("control", "DECSSCLS marker reference")).cells
    const control = await phase("control", DECSSCLS_JUMP, "DECSSCLS jump control", DECSSCLS_SETTLE_MS)
    const target = await phase(
      "target",
      DECSSCLS_SLOW,
      "DECSSCLS 9 lines per second",
      throttledDurationMs + DECSSCLS_SETTLE_MARGIN_MS,
    )
    const timingBoundMs = throttledDurationMs - DECSSCLS_TIMING_MARGIN_MS
    const bandInsideWindow = target.firstBandElapsedMs <= timingBoundMs
    const observed = {
      controlChanged: control.changed,
      controlLooks: control.looks,
      targetChanged: target.changed,
      controlFirstElapsedMs: control.firstElapsedMs,
      targetFirstElapsedMs: target.firstElapsedMs,
      controlFirstBandElapsedMs: control.firstBandElapsedMs,
      targetFirstBandElapsedMs: target.firstBandElapsedMs,
      settleMs: DECSSCLS_SETTLE_MS,
      targetSettleMs: throttledDurationMs + DECSSCLS_SETTLE_MARGIN_MS,
      lines: burst.lines,
      scrolledLines,
      rows,
      throttledDurationMs,
      timingBoundMs,
      decssclm: {
        prior: priorMode ?? "none",
        setForBothPhases: "CSI ?4h",
        restored: restoredDecsclm,
      },
      regionDigests: {
        control: control.digests,
        target: target.digests,
      },
      rectangles: {
        control: control.rectangles,
        target: target.rectangles,
      },
      marker: {
        settledRow: markerRow,
        reference: markerRef,
        control: control.band,
        target: target.band,
        digests: {
          control: control.bandDigests,
          target: target.bandDigests,
        },
      },
      restored,
    }
    const response = JSON.stringify(observed)
    if (!control.sameRectangle || !target.sameRectangle) {
      const note =
        "Frames were cropped from different rectangles, so their digests do not compare; the capture arm must place the same region for both frames"
      return {
        pass: false,
        response,
        observation: {
          outcome: "inconclusive",
          reason: "insufficient-evidence",
          assertionType: "screenshot",
          screenshotRef: target.screenshotRef,
          frames,
          note,
        },
      }
    }
    if (control.changed || !control.band[0] || !control.band[1]) {
      const note = control.changed
        ? "The jump control moved between two frames of the same screen: this arm's region digest is not stable across an unchanged screen, so no target pair can be read"
        : "The marker band was not at its settled row in both jump-control frames: this arm's band capture is not stable across an unchanged screen, so no target pair can be read"
      // An unstable capture is no verdict on the terminal (@cpo/term 2026-11-27): the row stays PROBE TODO with
      // this cause, never PROBE INVALID, and never a capability negative.
      return reviewResult("decsscls-control-unstable", note, note, observed)
    }
    if (!bandInsideWindow) {
      const note = `The target's marker band was first captured after ${Math.round(target.firstBandElapsedMs)} ms, outside the ${throttledDurationMs} ms throttled window (-${DECSSCLS_TIMING_MARGIN_MS} ms margin), so its arrival cannot be placed inside the window and the pair cannot grade it`
      // The capture landed outside the window: the pair cannot place the arrival, so the row stays PROBE TODO with
      // this cause rather than a PROBE INVALID (@cpo/term 2026-11-27).
      return reviewResult("decsscls-window-unplaced", note, note, observed)
    }
    if (target.band[0]) {
      const note = `The marker band was already at its settled row in the target's first band capture, ${Math.round(target.firstBandElapsedMs)} ms in and inside the ${throttledDurationMs} ms throttled window a throttled scroll would still be running in: the scroll rate was not applied`
      return {
        pass: false,
        response,
        observation: {
          outcome: "unsupported",
          assertionType: "screenshot",
          screenshotRef: target.screenshotRef,
          frames,
          note,
        },
        assertions: [
          {
            assertionType: "screenshot" as const,
            kind: "negative",
            expected: note,
            observed: response,
            [DECIDED_ON]: target.firstBand,
          },
        ],
      }
    }
    if (target.band[1] && target.changed) {
      if (control.looks > 2 && !control.initialBandMatched) {
        const note =
          "The jump control's first band capture did not match the marker reference until later looks, so an absent first target band cannot prove scroll throttling"
        return reviewResult("decsscls-control-unstable", note, note, observed)
      }
      const note = `The marker band reached its settled row between the two target frames and text moved through the witness region, while the jump control stayed identical and the band's first capture landed inside the ${throttledDurationMs} ms window`
      return {
        pass: true,
        response,
        observation: {
          outcome: "supported",
          assertionType: "screenshot",
          screenshotRef: target.screenshotRef,
          frames,
          note,
        },
        assertions: [
          {
            assertionType: "screenshot" as const,
            kind: "positive",
            expected: note,
            observed: response,
            [DECIDED_ON]: target.firstBand,
          },
        ],
      }
    }
    const note = target.band[1]
      ? "The marker band was at its settled row in the second target frame but the witness region was identical, so the band and the region digest contradict each other and the pair cannot grade"
      : `The marker band had not reached its settled row ${DECSSCLS_SETTLE_MARGIN_MS} ms after the ${throttledDurationMs} ms throttled window closed; a scroll slower than the requested rate is not evidence that the setting was ignored`
    return {
      pass: false,
      response,
      observation: {
        outcome: "inconclusive",
        reason: "insufficient-evidence",
        assertionType: "screenshot",
        screenshotRef: target.screenshotRef,
        frames,
        note,
      },
    }
  } finally {
    endCaptureLifecycle(ctx, DECSSCLS_SLOW + restoreMode)
  }
}

async function applicationCursorApp(ctx: TermProbeSource): Promise<ProbeCallbackResult> {
  const decrpm = await queryDecrpm(ctx, 1)
  const { input, readInput } = ctx
  if (!input || !readInput) {
    return noEffectRoute(decrpm, 1, "application cursor effect needs owned key injection and input readback")
  }
  try {
    ctx.write("\x1b[?1l")
    const control = (await readInput(/^a$/, 1000, () => input.injectKey("a")))?.[0]
    if (control !== "a") {
      return methodUnavailable("Application cursor delivery control did not read the injected plain a")
    }
    // #44175 row 4: the collector presses Up only after the terminal answered a question sent after the switch.
    // Without that the key can be handled before the switch, and the readings come out one step late.
    const arms: (string | undefined)[] = []
    for (const enabled of [false, true, false]) {
      ctx.write(`\x1b[?1${enabled ? "h" : "l"}`)
      const read = await readInput(/^(?:\x1b(?:\[|O)A)?a$/, keysReadMs(2), async () => {
        await input.injectKey("Up")
        await input.injectKey("a")
      })
      arms.push(read?.[0])
    }
    const [reset, set, resetAgain] = arms
    const response = JSON.stringify({ decrpm, control, reset, set, resetAgain })
    if (arms.some((report) => report !== "\x1b[Aa" && report !== "\x1bOAa")) {
      return {
        ...methodUnavailable(
          "Application cursor effect did not read an Up encoding followed by the plain-a delivery control in every arm",
        ),
        response,
      }
    }
    // Only "nothing changed" is a no. The application form with the mode reset is a late or stuck switch.
    if (reset === "\x1bOAa" || resetAgain === "\x1bOAa") {
      return {
        ...methodUnavailable(
          "Up was in application form with the mode reset, so the set and reset readings cannot be compared",
        ),
        response,
      }
    }
    const pass = set === "\x1bOAa"
    const note = `${decrpmEffectNote(decrpm, 1)}; same-run set/reset input ${pass ? "establishes application cursor keys" : "does not show controlled application cursor keys"}`
    return {
      pass,
      response,
      note,
      observation: { outcome: pass ? "supported" : "unsupported", assertionType: "input_bytes", note },
      assertions: [
        {
          assertionType: "input_bytes",
          action: "modes.application-cursor:decckm-reset-set-reset-up",
          kind: pass ? "positive" : "negative",
          expected:
            "Up is CSI A with DECCKM reset, SS3 A with it set, then CSI A after reset; every read ends with injected plain a",
          observed: response,
        },
      ],
    }
  } finally {
    // A disposable fixture owns the canonical normal-cursor-key setup.
    ctx.write("\x1b[?1l")
  }
}

async function autoWrapApp(ctx: TermProbeSource): Promise<ProbeCallbackResult> {
  const decrpm = await queryDecrpm(ctx, 7)
  return controlledWrapEffect(ctx, decrpm)
}

// Package-internal reuse by text.wrap; deliberately absent from the public barrel.
export async function controlledWrapEffect(
  ctx: TermProbeSource,
  decrpm: DecrpmPs | null,
): Promise<ProbeCallbackResult> {
  const { cols, rows } = ctx
  if (!validSize(cols, 2) || !validSize(rows, 2)) {
    return replyFailure(`Auto-wrap effect needs a measured grid of at least 2x2, got ${rows}x${cols}`)
  }
  try {
    ctx.write("\x1b[?7l\x1b[2J\x1b[H")
    const home = await ctx.queryCursorPosition()
    ctx.write("W".repeat(cols - 1))
    const control = await ctx.queryCursorPosition()
    if (home?.row !== 1 || home.col !== 1 || control?.row !== 1 || control.col !== cols) {
      return {
        ...methodUnavailable(
          "Auto-wrap cursor control did not measure home and ordinary text advancing to the right margin",
        ),
        response: JSON.stringify({ decrpm, cols, home, control }),
      }
    }
    const readEffect = async (enabled: boolean) => {
      ctx.write(`\x1b[?7${enabled ? "h" : "l"}\x1b[2J\x1b[H${"W".repeat(cols)}X`)
      return ctx.queryCursorPosition()
    }
    const reset = await readEffect(false)
    const set = await readEffect(true)
    const resetAgain = await readEffect(false)
    const setAgain = await readEffect(true)
    const observed = { decrpm, cols, home, control, reset, set, resetAgain, setAgain }
    const response = JSON.stringify(observed)
    const samePosition = (left: typeof reset, right: typeof reset) =>
      left?.row === right?.row && left?.col === right?.col
    const disagreedStates = [
      ...(!samePosition(reset, resetAgain) ? ["DECAWM reset"] : []),
      ...(!samePosition(set, setAgain) ? ["DECAWM set"] : []),
    ]
    if (disagreedStates.length > 0) {
      return {
        ...replyFailure(`Auto-wrap effect readings disagreed within the same state (${disagreedStates.join(" and ")})`),
        response,
      }
    }
    const wrapped = (position: typeof reset) => position?.row === 2 && position.col === 2
    const bothWrapped = wrapped(set) && wrapped(setAgain)
    // Zellij 0.46.1 (run 584e7058: 62 of 61) and xterm.js (VS Code / Cursor: 134 of 133) put the cursor one past the
    // last column after a full line with auto-wrap off. That counts only when the same text wrapped both times with the
    // mode on, so a terminal that never wraps and reports cols + 1 stays open instead of grading No.
    const atMargin = (position: typeof reset) =>
      position?.row === 1 && (position.col === cols || (bothWrapped && position.col === cols + 1))
    const nextLineReport = (position: typeof reset) => bothWrapped && position?.row === 2 && position.col === 1
    if (
      [reset, set, resetAgain, setAgain].some(
        (position) => !position || !(atMargin(position) || wrapped(position) || nextLineReport(position)),
      )
    ) {
      return {
        ...replyFailure("Auto-wrap effect cursor readings did not resolve to the qualified wrap/no-wrap positions"),
        response,
      }
    }
    const reportsNextLine = [reset, resetAgain].some(nextLineReport)
    const reportsPastMargin = [reset, resetAgain].some((position) => position?.row === 1 && position.col === cols + 1)
    const pass = bothWrapped && [reset, resetAgain].every((position) => atMargin(position) || nextLineReport(position))
    const note = `${decrpmEffectNote(decrpm, 7)}; same-run set/reset cursor effects ${pass ? "establish auto-wrap" : "do not show controlled auto-wrap"}${reportsNextLine ? "; cursor report says row 2, col 1 after a no-wrap write" : ""}${reportsPastMargin ? `; cursor report says row 1, col ${cols + 1} after a no-wrap write` : ""}`
    return {
      pass,
      response,
      note,
      observation: { outcome: pass ? "supported" : "unsupported", assertionType: "query_reply", note },
      assertions: [
        {
          assertionType: "query_reply",
          kind: "positive",
          expected: `ordinary text advances from home to column ${cols} in the same run`,
          observed: JSON.stringify({ home, control }),
        },
        {
          assertionType: "query_reply",
          kind: pass ? "positive" : "negative",
          expected: "the overflow character wraps only with DECAWM set and stops wrapping after reset",
          observed: JSON.stringify({ reset, set, resetAgain, setAgain }),
        },
      ],
    }
  } finally {
    // This mutating arm owns a disposable fixture: leave its canonical wrap-on setup.
    ctx.write("\x1b[?7h")
  }
}

// The existing DECCOLM size-reply pattern is shared by its Lib and App readers.
const deccolmSizeReply = /\x1b\[8;([1-9][0-9]*);([1-9][0-9]*)t/

type DeccolmSize = { readonly rows: number; readonly cols: number }

/**
 * What the CSI 18 t trial can decide (#45557, LIST-C modes.deccolm). "unchanged" is deliberately not a No: a reply
 * that names the window's grid (Ghostty) can hold still while DECCOLM resizes the terminal's own grid, so the app arm
 * measures the wrap position instead.
 */
export type DeccolmSizeTrial = "switch" | "unchanged" | "refused" | "unresolved"
export function deccolmSizeTrial(
  initial: DeccolmSize,
  reset: DeccolmSize,
  set: DeccolmSize,
  resetAgain: DeccolmSize,
): DeccolmSizeTrial {
  if ([reset, set, resetAgain].some((reading) => reading.rows !== initial.rows) || reset.cols !== resetAgain.cols) {
    return "refused"
  }
  if (reset.cols === 80 && set.cols === 132 && resetAgain.cols === 80) return "switch"
  if (reset.cols === initial.cols && set.cols === reset.cols && resetAgain.cols === reset.cols) return "unchanged"
  return "unresolved"
}

async function deccolmApp(ctx: TermProbeSource): Promise<ProbeCallbackResult> {
  const decrpm = await queryDecrpm(ctx, 3)
  const prefix = decrpmEffectNote(decrpm, 3)
  const size = async () => {
    const reply = await ctx.queryWithSentinel("\x1b[18t", deccolmSizeReply)
    const rows = Number(reply?.[1]),
      cols = Number(reply?.[2])
    return Number.isSafeInteger(rows) && rows > 0 && Number.isSafeInteger(cols) && cols > 0 ? { rows, cols } : null
  }
  const initial = await size()
  if (initial) {
    let delivered: ProbeCallbackResult | undefined
    let confirmedAtInitial = false
    try {
      ctx.write("\x1b[?40h\x1b[?3l")
      const reset = await size()
      ctx.write("\x1b[?3h")
      const set = await size()
      ctx.write("\x1b[?3l")
      const resetAgain = await size()
      confirmedAtInitial = resetAgain !== null && resetAgain.rows === initial.rows && resetAgain.cols === initial.cols
      const response = JSON.stringify({ decrpm, initial, reset, set, resetAgain })
      if (!reset || !set || !resetAgain) {
        return {
          ...methodUnavailable("DECCOLM size controls did not establish valid stable reset/set/reset readings"),
          response,
        }
      }
      const trial = deccolmSizeTrial(initial, reset, set, resetAgain)
      if (trial === "refused") {
        return {
          ...methodUnavailable("DECCOLM size controls did not establish valid stable reset/set/reset readings"),
          response,
        }
      }
      if (trial === "unresolved") {
        return {
          ...replyFailure("DECCOLM size readings did not resolve to 80/132/80 or a qualified unchanged width"),
          response,
        }
      }
      if (trial === "switch") {
        const note = `${prefix}; controlled CSI 18 t width reports establish 80/132 switching`
        delivered = {
          pass: true,
          response,
          note,
          observation: { outcome: "supported", assertionType: "query_reply", note },
          assertions: [
            {
              assertionType: "query_reply",
              kind: "positive",
              expected: "CSI 18 t reports 80 columns after reset, 132 after set, then 80 after reset again",
              observed: response,
            },
          ],
        }
        return delivered
      }
    } finally {
      // DECCOLM can only set 80 or 132. Put back the size this probe found when it left it;
      // skip a redundant CSI 8 resize if resetAgain already confirmed the initial size (#39042).
      if (!confirmedAtInitial) {
        ctx.write(`\x1b[8;${initial.rows};${initial.cols}t`)
        const after = await size()
        if (delivered && (!after || after.rows !== initial.rows || after.cols !== initial.cols)) {
          const read = after ? `${after.rows}x${after.cols}` : "unread"
          const extra = `restore left CSI 18t at ${read}; started at ${initial.rows}x${initial.cols}`
          delivered.note = delivered.note ? `${delivered.note}; ${extra}` : extra
          if (delivered.observation) delivered.observation.note = delivered.note
        }
      }
    }
  }
  if (!ctx.capture && !ctx.cells) {
    raiseRefusedCapture(ctx, "DECCOLM effect needs a size reply or owned width frame")
    return noEffectRoute(decrpm, 3, "DECCOLM effect needs a size reply or owned width frame")
  }
  const refusal = captureRefusal(ctx, 4, 54, "DECCOLM")
  if (refusal) return refusal
  const setup = "\x1b[?40h\x1b[?3l\x1b[?7h\x1b[2J\x1b[H"
  const line = "X".repeat(132) + "A"
  // CSI 18 t can name the window (Ghostty), so the cursor measures the width text wraps at after ?3l.
  ctx.write(`${setup}\x1b[999C`)
  const cols = (await ctx.queryCursorPosition())?.col
  if (!cols) return noEffectRoute(decrpm, 3, "no cursor position reply gave the width text wraps at after ?3l")
  const result = await captureRegionCallbackResult(ctx, "modes.deccolm", {
    region: { top: 2, left: 1, bottom: 2, right: 54 },
    sentinel: { row: 3, col: 1 },
    cursorRow: 4,
    minRows: 4,
    minCols: 54,
    seed: setup + line,
    edit: "\x1b[?3h\x1b[2J\x1b[H" + line,
    expected: setup + "\x1b[2;1HA",
    ignored: setup + line,
    setupReference: setup + "\x1b[2;1H" + line.slice(cols, 2 * cols),
    discriminator: { signal: "column-width-text-placement", expected: "change" },
    // ?3l can leave a screen on Ghostty's engine at 80 columns whatever its window is, while the system's size
    // stays the same (herdr 0.9.5, run 37c955b3: 61 columns reported, cursor at column 63 afterwards). Every test
    // that reads the width has to run before this one; scheduleAppProbes in terminfo.dev/src/probes/unified.ts
    // keeps it last but for the two consent tests.
    cleanup: "\x1b[?40h\x1b[?3l\x1b[?7h",
    timeoutMs: DEFAULT_TIMEOUT_MS,
  })
  if (!result) throw new Error("DECCOLM owned width frame disappeared")
  const detail = result.note ?? result.observation?.note
  const note = `${prefix}; CSI 18 t ${
    initial
      ? `stayed at ${initial.rows}x${initial.cols} across ?3l/?3h, which can be the window grid and does not decide it`
      : "gave no usable size"
  }; text wraps at column ${cols} after ?3l; controlled width frame${detail ? `; ${detail}` : ""}`
  result.note = note
  if (result.observation) result.observation.note = note
  return result
}

const reverseVideoProtocol = decrpmModeProbe(
  "modes.reverse-video",
  5,
  headlessDecrpmArm(5, "reverseVideo", { requireReadback: true, stateReadback: true, psZeroStateFallback: true }),
  true,
)

async function reverseVideoApp(ctx: TermProbeSource): Promise<ProbeCallbackResult> {
  const reading: { firstReply?: string[] | null; firstRaw?: string } = {}
  // Keep the existing Ps2 set/query/restore path exactly; observe its initial
  // reply through the existing query primitive instead of issuing a second query.
  // The outcome form also retains the raw bytes: the DA1 sentinel answers in the
  // same reply as a Ps 0, so whose 0 it was is readable from that one reply (#33036).
  const protocolArm = reverseVideoProtocol.term
  if (!protocolArm) throw new Error("Reverse-video protocol definition has no App arm")
  const protocol = await protocolArm({
    ...ctx,
    queryWithSentinel: async (sequence, pattern, timeout) => {
      const outcome = await ctx.queryWithSentinelOutcome(sequence, pattern, timeout)
      if (reading.firstReply === undefined) {
        reading.firstReply = outcome.match
        reading.firstRaw = outcome.raw
      }
      return outcome.match
    },
  })
  const ps = decrpmPs(reading.firstReply?.[1])
  if (!ctx.capture || ctx.captureKind === "text-cells") {
    return {
      pass: false,
      response: protocol.response,
      tests: [
        {
          id: "criterion",
          status: "probe-todo",
          reason: "Open: this run has no picture that shows whether the screen was inverted.",
        },
      ],
    }
  }
  const refusal = captureRefusal(ctx, 3, 8, "Reverse video")
  if (refusal) return refusal
  const blankSample = " ".repeat(8)
  const plain = `\x1b[?5l\x1b[0m\x1b[2J\x1b[H${blankSample}`
  // #33630 (@cto 7cacdfb5) / #34529: on Screen and Zellij (when the outer command log is ready), the expected frame
  // opens with title control A, ESC[?5l and control B, so the outer record ties handling of ESC[?5h (before A) and of
  // the restore (A to B) to this row's windows.
  const outerControls =
    ctx.mux === "screen" || ctx.outerCommandLog === true
      ? `${muxTitleControlWrite(muxTitleControlNonce(ctx))}\x1b[?5l${muxTitleControlWrite(muxTitleControlNonce(ctx))}`
      : ""
  const result = await captureRegionCallbackResult(ctx, "modes.reverse-video", {
    region: { top: 1, left: 1, bottom: 1, right: 8 },
    sentinel: { row: 2, col: 1 },
    cursorRow: 3,
    minRows: 3,
    minCols: 8,
    seed: plain,
    edit: "\x1b[?5h",
    // The edit leaves DECSCNM set for the target's reads; the expected and ignored frames reset it first.
    editScreenMode: "reverse",
    // Clear in normal SGR 0 before enabling SGR 7 for the cropped blank region (#37240 AC3, @cto 9b959406;
    // #38524, @cto 66598f9f): terminals with BCE-with-inverse (WezTerm Linux/macOS) fill the whole erased
    // viewport when SGR 7 precedes ED 2, and blank cells compare screen-background swap by exact digest
    // without requiring DECSCNM glyph ink to equal SGR 7 ink.
    expected: `${outerControls}\x1b[?5l\x1b[0m\x1b[2J\x1b[H\x1b[7m${blankSample}\x1b[0m`,
    ignored: plain,
    // #34529 Piece 33 / Piece 46 Step 3: when DECSCNM draws a slightly different solid shade than SGR 7
    // (e.g. Terminal.app #e6e6e6 vs #dcdcdd on #212734), prove ?5l returns to normal and ?5h is strictly
    // nearer to the swapped colour than to normal.
    ...(!outerControls && { reverseVideoOff: `${plain}\x1b[?5h\x1b[?5l` }),
    discriminator: { signal: "reverse-video-pixels", expected: "change" },
    cleanup: "\x1b[?5l\x1b[0m",
    timeoutMs: DEFAULT_TIMEOUT_MS,
  })
  if (!result) throw new Error("Reverse-video owned pixel readback disappeared")
  // The pixel result stays whole; the collector's outer reader joins it with the record (muxReverseVideoGrade).
  if (outerControls) return { ...result, criterionBranch: MUX_OUTER_REVERSE_VIDEO_ROW.branch }
  const detail = result.note ?? result.observation?.note
  const note = `${ps === null ? "No usable DECRPM reply for mode 5" : `DECRPM mode 5 returned Ps ${String(ps)}`}; controlled reverse-video pixel read on blank cells (compares background inversion by exact digest; under DECSCNM, WezTerm draws text in #545454 where SGR 7 uses #101010, on macOS 2c6ba7ae and Linux 4eae8c0d)${detail ? `; ${detail}` : ""}`
  result.note = note
  if (result.observation) result.observation.note = note
  const missingFreshPixel = result.tests?.find(
    (test) => test.id === "review" && test.status === "probe-todo" && test.reason === "no freshness witness",
  )
  if (ps === 0 && missingFreshPixel) {
    missingFreshPixel.reason =
      "Open: DECRPM mode 5 returned Ps 0, but the DECSCNM pixel arm has no fresh capture; App capture must complete a same-crop sentinel roundtrip before a no-change verdict."
  }
  // #33036 (@cto case 3): beside a no-change pixel read, record whose Ps 0 it was. The DA1
  // sentinel answered in the same raw reply as the 0; its parameters name the answering
  // device, and the subject-aware finalizer decides attribution from them. No DA bytes in
  // that reply, no witness — the negative stays open exactly as before.
  const da = ps === 0 ? reading.firstRaw?.match(/\x1b\[\?([0-9;]+)c/)?.[1] : undefined
  if (da !== undefined && result.observation?.outcome === "unsupported") {
    result.tests = [
      ...(result.tests ?? []),
      {
        id: "decrpm-zero-witness",
        status: "unsupported",
        reason: `DECRPM mode 5 returned Ps 0 with device attributes ?${da}c beside it`,
      },
    ]
  }
  return result
}

const modeDefinitions: ProbeDefinition[] = [
  // Alt screen enter — measured roundtrip (narrow CTO-approved 1049 slice)
  {
    ...decrpmModeProbe("modes.alt-screen.enter", 1049, (ctx) =>
      altScreenRoundtrip(
        ctx,
        ALT_SCREEN_1049,
        "enter",
        "CSI ? 1049 h switches to a cleared alternate buffer (full seeded roundtrip)",
      ),
    ),
    term: async (ctx) => {
      const decrpm = await queryDecrpm(ctx, 1049)
      if (!ctx.capture && !ctx.cells) {
        return noEffectRoute(decrpm, 1049, "alternate-screen effect needs owned marker readback")
      }
      const refusal = captureRefusal(ctx, 3, 8, "Alt-screen entry")
      if (refusal) return refusal
      const result = await primaryRestoreCapture(ctx, "modes.alt-screen.enter", 1049, "PRIMARY", "ALTONLY")
      const detail = result.note ?? result.observation?.note
      const note = `${decrpmEffectNote(decrpm, 1049)}; controlled alternate-buffer marker read${detail ? `; ${detail}` : ""}`
      result.note = note
      if (result.observation) result.observation.note = note
      return result
    },
    termWrites: undefined,
    termNeedsDisposable: true,
    // 35128: complete the22-capture region path at the observed slow-host cadence.
    wallMs: 60_000,
    termNeedsGeometry: true,
    termScreenMode: "alternate-1049",
  },

  // Alt screen exit
  {
    ...probe(
      "modes.alt-screen.exit",
      (ctx) =>
        altScreenRoundtrip(
          ctx,
          ALT_SCREEN_1049,
          "exit",
          "CSI ? 1049 l restores the primary buffer and the saved cursor",
        ),
      async (ctx) => {
        if (!Number.isSafeInteger(ctx.rows) || !Number.isSafeInteger(ctx.cols) || ctx.rows < 3 || ctx.cols < 3) {
          return {
            pass: false,
            tests: [
              {
                id: "criterion",
                status: "probe-todo",
                reason: `Alt-screen exit fixture needs at least 3x3, measured ${ctx.rows}x${ctx.cols}`,
              },
            ],
          }
        }
        const refusal = captureRefusal(ctx, 3, 8, "Alt-screen exit")
        if (refusal) return refusal
        if (ctx.capture || ctx.cells) {
          return altScreenExitCapture(ctx)
        }
        ctx.write("\x1b[?1049h") // enter
        try {
          ctx.write("\x1b[3;3H") // move somewhere in alt
        } finally {
          ctx.write("\x1b[?1049l") // exit the fixture's alt screen
        }
        const pos = await ctx.queryCursorPosition()
        if (!pos) {
          return replyFailure(
            "no parsable cursor position reply; the public projection returned null and retained no bytes",
          )
        }
        return {
          pass: false,
          response: JSON.stringify(pos),
          criterionBranch: HEADLESS_OBSERVABLE_REVIEW,
          tests: [
            {
              id: "review",
              status: "probe-todo",
              reason: "Cursor responsiveness after exit does not measure the restored buffer",
            },
          ],
          observation: {
            outcome: "inconclusive",
            reason: "insufficient-evidence",
            assertionType: "query_reply",
            note: "Cursor responsiveness after exit does not measure the restored buffer",
          },
        }
      },
    ),
    termNeedsGeometry: true,
    termScreenMode: "alternate-1049",
    cellReadback: true,
    textClaim: "characters",
    // 34567: cmux on the Nov 12 hosted image hit the 30 s default mid-capture on this row, which takes 22 captures
    // (19.6 s on the same row before the image bump); 22 x 1.158 s x 1.20 headroom rounds up to 45 s.
    wallMs: 45_000,
  },

  // Bracketed paste
  {
    ...decrpmModeProbe(
      "modes.bracketed-paste",
      2004,
      headlessDecrpmArm(2004, "bracketedPaste", { stateReadback: true }),
    ),
    term: async (ctx) => {
      const decrpm = await queryDecrpm(ctx, 2004)
      if (!ctx.input || !ctx.readInput || !ctx.withClipboardFixture) {
        return noEffectRoute(
          decrpm,
          2004,
          "bracketed-paste effect needs owned clipboard, key injection and input readback",
        )
      }
      const paste = extensionsProbes.find((entry) => entry.id === "extensions.clipboard-paste")?.term
      if (!paste) throw new Error("Missing existing clipboard-paste App callback")
      const result = await paste(ctx)
      const detail = result.note ?? result.observation?.note
      const note = `${decrpmEffectNote(decrpm, 2004)}; controlled reset/set/reset paste read${detail ? `; ${detail}` : ""}`
      result.note = note
      if (result.observation) result.observation.note = note
      return result
    },
    termWrites: undefined,
    termNeedsDisposable: true,
  },

  // Application cursor keys
  {
    ...probe(
      "modes.application-cursor",
      headlessDecrpmArm(1, "applicationCursor", { stateReadback: true }),
      applicationCursorApp,
      "query_reply",
    ),
    termNeedsDisposable: true,
  },

  // Auto wrap
  {
    ...probe(
      "modes.auto-wrap",
      (ctx) => {
        const expected = "DECAWM wraps Y after a full measured row of X"
        const rows = ctx.getScrollback().screenLines
        if (!Number.isSafeInteger(ctx.cols) || ctx.cols < 2 || !Number.isSafeInteger(rows) || rows < 2) {
          return parserStateResult(null, expected, { rows, cols: ctx.cols }, "Measured grid needs two rows")
        }
        const originallyEnabled = ctx.getMode("autoWrap")
        try {
          ctx.feed("\x1b[?7h")
          const enabled = ctx.getMode("autoWrap")
          // #30574: unreported mode metadata is null; measured cells can still decide.
          if (enabled === false) {
            return parserStateResult(null, expected, { originallyEnabled, enabled }, "Auto-wrap setup was not measured")
          }
          ctx.feed("X".repeat(ctx.cols) + "Y")
          const last = ctx.getCell(0, ctx.cols - 1)
          const next = ctx.getCell(1, 0)
          return parserStateResult(last.char === "X" && next.char === "Y", expected, {
            rows,
            cols: ctx.cols,
            originallyEnabled,
            enabled,
            last,
            next,
          })
        } finally {
          // Unknown mode metadata cannot determine the state to restore.
          if (originallyEnabled !== null) ctx.feed(originallyEnabled ? "\x1b[?7h" : "\x1b[?7l")
        }
      },
      autoWrapApp,
      "query_reply",
    ),
    termNeedsDisposable: true,
    termNeedsGeometry: true,
  },

  // Mouse tracking
  {
    ...probe(
      "modes.mouse-tracking",
      headlessDecrpmArm(1000, "mouseTracking", { stateReadback: true }),
      async (ctx) => {
        const decrpm = await queryDecrpm(ctx, 1000)
        if (!ctx.input || !ctx.readInput) {
          return noEffectRoute(decrpm, 1000, "mouse tracking effect needs owned click injection and input readback")
        }
        const result = await mouseTracking1000(ctx)
        const note = `${decrpmEffectNote(decrpm, 1000)}; controlled click-tracking read`
        result.note = note
        if (result.observation) result.observation.note = note
        return result
      },
      "query_reply",
    ),
    termNeedsDisposable: true,
  },

  // Focus tracking
  {
    ...decrpmModeProbe("modes.focus-tracking", 1004, headlessDecrpmArm(1004, "focusTracking")),
    term: focusTracking1004,
    outerCommands: { branch: MUX_FOCUS_ROW.branch, grade: muxFocusGrade },
    termAssertionType: "input_bytes",
    termWrites: undefined,
    termNeedsDisposable: true,
  },

  // Reverse video
  {
    ...reverseVideoProtocol,
    term: reverseVideoApp,
    // #33630 (@cto 7cacdfb5): only the Screen arm returns this branch, so only Screen reads the outer record.
    outerCommands: { branch: MUX_OUTER_REVERSE_VIDEO_ROW.branch, grade: muxReverseVideoGrade },
    termNeedsGeometry: true,
    // #34932 (@cto 34932-reverse-seam-ruling-2325 item 1): its target is read under DECSCNM, so calibration witnesses that paint.
    termScreenMode: "reverse",
    libAssertionType: undefined,
    // 34694 second fold: 22 captures, 28.2 s worst at VS Code in run 44200861479, cut by the 30 s default.
    // 28.2 x 1.20 = 33.8 rounds up to 45 s.
    wallMs: 45_000,
  },

  // Synchronized output
  (() => {
    const base = decrpmModeProbe(
      "modes.synchronized-output",
      2026,
      headlessDecrpmArm(2026, "syncOutput", { requireReadback: true }),
      true,
    )
    const baseTerm = base.term!
    return {
      ...base,
      term: async (ctx: TermProbeSource): Promise<ProbeCallbackResult> => {
        if (ctx.mux === "screen") {
          if (ctx.outerCommandLog !== true) {
            return notTestedResult(
              "GNU Screen synchronized output is decided from outer Kitty's command log only; no outer command log is active.",
              { mux: "screen", outerCommandLog: false },
            )
          }
          ctx.write(MUX_SCREEN_SYNC_OUTPUT_ROW.write)
          ctx.write("\u001b[?2026l")
          const fence = await ctx.queryCursorPosition()
          writeMuxOuterControls(ctx)
          return waitingForOuterLog(MUX_SCREEN_SYNC_OUTPUT_ROW, {
            screenSyncOutputLog: true,
            command: MUX_SCREEN_SYNC_OUTPUT_ROW.write,
            fence,
            screenSource: SCREEN_SYNC_OUTPUT_SOURCE,
          })
        }
        return baseTerm(ctx)
      },
      outerCommands: { branch: MUX_SCREEN_SYNC_OUTPUT_ROW.branch, grade: muxScreenSyncOutputGrade },
      libAssertionType: undefined,
    }
  })(),

  // Origin mode
  ...regionReadbackProbes(modesReadbackRows),

  // Insert/replace mode (IRM)
  {
    ...probe(
      "modes.insert-replace",
      (ctx) => {
        const expected = "IRM inserts X before measured ABC instead of replacing A"
        const rows = ctx.getScrollback().screenLines
        if (!Number.isSafeInteger(ctx.cols) || ctx.cols < 4 || !Number.isSafeInteger(rows) || rows < 1) {
          return parserStateResult(null, expected, { cols: ctx.cols, rows }, "IRM fixture needs at least 1x4")
        }
        ctx.feed("\x1b[4l\x1b[1;1H\x1b[2KABC")
        const seed = Array.from({ length: 4 }, (_, col) => ctx.getCell(0, col).char)
        ctx.feed("\x1b[1;1H")
        const origin = ctx.getCursor()
        if (
          seed[0] !== "A" ||
          seed[1] !== "B" ||
          seed[2] !== "C" ||
          !isBlank(seed[3] ?? "\0") ||
          origin.x !== 0 ||
          origin.y !== 0
        ) {
          return parserStateResult(null, expected, { seed, origin }, "Cannot verify IRM seed and cursor origin")
        }
        try {
          ctx.feed("\x1b[4h")
          ctx.feed("X")
          const after = Array.from({ length: 4 }, (_, col) => ctx.getCell(0, col).char)
          const inserted = after[0] === "X" && after[1] === "A" && after[2] === "B" && after[3] === "C"
          const replaced = after[0] === "X" && after[1] === "B" && after[2] === "C" && isBlank(after[3] ?? "\0")
          return parserStateResult(
            inserted ? true : replaced ? false : null,
            expected,
            { seed, origin, after },
            inserted || replaced ? undefined : "Measured cells match neither insertion nor replacement",
          )
        } finally {
          ctx.feed("\x1b[4l")
        }
      },
      async (ctx) => {
        if (!Number.isSafeInteger(ctx.rows) || !Number.isSafeInteger(ctx.cols) || ctx.rows < 1 || ctx.cols < 5) {
          return {
            pass: false,
            tests: [
              {
                id: "criterion",
                status: "probe-todo",
                reason: `Insert-replace fixture needs at least 1x5, measured ${ctx.rows}x${ctx.cols}`,
              },
            ],
          }
        }
        const refusal = captureRefusal(ctx, 1, 6, "Insert/replace")
        if (refusal) return refusal
        // IRM is ANSI mode 4; DECRQM (`CSI 4 $ p`) reports it without reading cells. The report is context, never the
        // pass (#38772, @cpo/term 56269cef): a context with cells grades the inserted X below; one without reads a clean
        // toggle as recognized-but-untested, and a report that cannot toggle stays the refusal it was.
        let on: DecrpmPs | null
        try {
          ctx.write("\x1b[4h")
          on = await queryDecrpm(ctx, 4, "ansi")
        } finally {
          ctx.write("\x1b[4l")
        }
        const off = on !== null && on !== 0 ? await queryDecrpm(ctx, 4, "ansi") : null
        const decrqm = on !== null && on !== 0 && off !== null && off !== 0 ? { on, off } : null
        if (decrqm && !(ctx.capture || ctx.cells)) {
          const { on, off } = decrqm
          // @cto c76dd6b9: the DECRPM rule for all nine. Ps 4 (cannot be set) refuses; a clean toggle or a permanently
          // set reply (Ps 3) is recognition, never a pass.
          if (on !== 4 && off !== 4 && ((on === 1 && off === 2) || on === 3 || off === 3)) {
            return recognizedNotTestedResult(
              `DECRQM mode 4 reads ${decrpmReading(on)} after CSI 4 h and ${decrpmReading(off)} after CSI 4 l, and the IRM effect needs owned cell readback`,
              { on: decrpmReading(on), off: decrpmReading(off) },
            )
          }
          // The stored reading keeps the Ps (#30557 r2): permanently reset, or a set or reset that did not take, refuses.
          return {
            pass: false,
            response: JSON.stringify({ on: decrpmReading(on), off: decrpmReading(off) }),
            observation: { outcome: "unsupported", assertionType: "query_reply" },
            assertions: [
              {
                assertionType: "query_reply" as const,
                kind: "negative",
                expected: "DECRQM mode 4 reports set after CSI 4 h and reset after CSI 4 l",
                observed: `${decrpmReading(on)} -> ${decrpmReading(off)}`,
              },
            ],
          }
        }
        if (ctx.capture || ctx.cells) {
          const reset = "\x1b[4l\x1b[0m\x1b[2J\x1b[H"
          const result = await captureRegionCallbackResult(
            ctx,
            "modes.insert-replace",
            {
              region: { top: 1, left: 1, bottom: 1, right: 5 },
              sentinel: { row: 2, col: 1 },
              cursorRow: 3,
              minRows: 3,
              minCols: 6,
              seed: `${reset}XBCD`,
              edit: `${reset}ABCD\x1b[1;1H\x1b[4hX\x1b[4l`,
              expected: `${reset}XABCD`,
              ignored: `${reset}XBCD`,
              ...(ctx.captureKind !== "text-cells" && {
                discriminator: { signal: "inserted-cells", expected: "change" as const },
              }),
              cleanup: "\x1b[4l",
              timeoutMs: DEFAULT_TIMEOUT_MS,
            },
            true,
          )
          if (!result) throw new Error("modes.insert-replace: owned capture disappeared")
          return result
        }
        ctx.write("\x1b[1;1H\x1b[2K")
        ctx.write("ABCD")
        ctx.write("\x1b[1;2H") // move to col 2
        ctx.write("\x1b[4h") // enable insert mode
        try {
          ctx.write("X")
        } finally {
          ctx.write("\x1b[4l") // disable this fixture's insert mode
        }
        const pos = await ctx.queryCursorPosition()
        if (!pos) {
          return replyFailure(
            "no parsable cursor position reply; the public projection returned null and retained no bytes",
          )
        }
        return {
          pass: false,
          response: JSON.stringify(pos),
          criterionBranch: HEADLESS_OBSERVABLE_REVIEW,
          tests: [
            {
              id: "review",
              status: "probe-todo",
              reason: "Cursor advance does not measure whether X displaced the existing cells",
            },
          ],
          observation: {
            outcome: "inconclusive",
            reason: "insufficient-evidence",
            assertionType: "query_reply",
            note: "Cursor advance does not measure whether X displaced the existing cells",
          },
        }
      },
    ),
    termNeedsGeometry: true,
    cellReadback: true,
    textClaim: "characters",
  },

  // SGR mouse encoding
  {
    ...probe(
      "modes.mouse-sgr",
      headlessDecrpmArm(1006, "sgrMouse", { stateReadback: true }),
      async (ctx) => {
        const decrpm = await queryDecrpm(ctx, 1006)
        if (!ctx.input || !ctx.readInput) {
          return noEffectRoute(decrpm, 1006, "SGR mouse effect needs owned click injection and input readback")
        }
        const result = await sgrMouse1006(ctx)
        const note = `${decrpmEffectNote(decrpm, 1006)}; controlled mouse-encoding read`
        result.note = note
        if (result.observation) result.observation.note = note
        return result
      },
      "query_reply",
    ),
    termNeedsDisposable: true,
  },

  // All-motion mouse tracking
  {
    ...probe(
      "modes.mouse-all",
      headlessDecrpmArm(1003, "mouseTracking", { stateReadback: true }),
      async (ctx) => {
        const decrpm = await queryDecrpm(ctx, 1003)
        if (!ctx.input || !ctx.readInput || !ctx.input.injectMove) {
          return noEffectRoute(decrpm, 1003, "all-motion effect needs owned buttonless movement and input readback")
        }
        const result = await allMotion1003(ctx)
        if (ctx.backendName !== "warp") {
          const note = `${decrpmEffectNote(decrpm, 1003)}; controlled buttonless-movement read`
          result.note = note
          if (result.observation) result.observation.note = note
        }
        return result
      },
      "query_reply",
    ),
    termNeedsDisposable: true,
  },

  // Application keypad: DECKPAM then KP_Add encoding (SS3 k vs +)
  probe(
    "modes.application-keypad",
    (ctx) => {
      const decodeKeypad = (): string | null => {
        if (!ctx.encodeKey) return null
        try {
          return new TextDecoder().decode(ctx.encodeKey({ key: "NumpadAdd" }))
        } catch {
          return null
        }
      }
      let resetSent = false
      try {
        ctx.feed("\x1b=")
        const setMode = ctx.getMode("applicationKeypad")
        ctx.feed("\x1b>")
        resetSent = true
        const resetMode = ctx.getMode("applicationKeypad")
        // #34529 Piece 126 item 2: where our adapter reaches a real keypad encoder, encode NumpadAdd under
        // DECKPNM, DECKPAM, and DECKPNM and grade on input_bytes rather than mode state alone.
        if (ctx.encodeKey && setMode !== null && resetMode !== null) {
          const numericBefore = decodeKeypad()
          if (numericBefore === "+") {
            resetSent = false
            ctx.feed("\x1b=")
            const application = decodeKeypad()
            ctx.feed("\x1b>")
            resetSent = true
            const numericAfter = decodeKeypad()
            const encodedResponse = JSON.stringify({
              key: "NumpadAdd",
              numericBefore,
              application,
              numericAfter,
              setMode,
              resetMode,
            })
            if ((application === "\x1bOk" || application === "\x1bOl") && numericAfter === "+") {
              const note = "Library key encoder emits application keypad code under DECKPAM and '+' under DECKPNM"
              return {
                pass: true,
                response: encodedResponse,
                note,
                observation: { outcome: "supported", assertionType: "input_bytes", note },
                assertions: [
                  {
                    assertionType: "input_bytes",
                    kind: "positive",
                    expected: "NumpadAdd yields + under DECKPNM, SS3 k or SS3 l under DECKPAM, and + after DECKPNM",
                    observed: encodedResponse,
                  },
                ],
              }
            }
            // Mirror input.ts: mode 1035 on (default in libghostty-vt) keeps the keypad numeric whatever DECKPAM says.
            if (application === "+" && numericAfter === "+") {
              const mode1035Raw =
                ctx.queryWithSentinelOutcome?.("\x1b[?1035$p", decrpmReplyPattern(1035)).raw ??
                ctx.feedCapture("\x1b[?1035$p")
              const mode1035Ps = decrpmPs(decrpmReplyPattern(1035).exec(mode1035Raw)?.[1])
              if (mode1035Ps === 1 || mode1035Ps === 3) {
                let withoutNumLock: string | null = null
                try {
                  ctx.feed("\x1b[?1035l\x1b=")
                  withoutNumLock = decodeKeypad()
                } finally {
                  ctx.feed("\x1b>\x1b[?1035h")
                }
                const numLockResponse = JSON.stringify({
                  key: "NumpadAdd",
                  numericBefore,
                  application,
                  numericAfter,
                  numLockRule: "set",
                  withoutNumLockRule: withoutNumLock,
                  setMode,
                  resetMode,
                })
                if (withoutNumLock === "\x1bOk" || withoutNumLock === "\x1bOl") {
                  const note =
                    "Library key encoder emits application keypad code under DECKPAM after disabling mode 1035 (NumLock keypad override)"
                  return {
                    pass: true,
                    response: numLockResponse,
                    note,
                    observation: { outcome: "supported", assertionType: "input_bytes", note },
                    assertions: [
                      {
                        assertionType: "input_bytes",
                        kind: "positive",
                        expected: "NumpadAdd yields + under DECKPNM, SS3 k or SS3 l under DECKPAM, and + after DECKPNM",
                        observed: numLockResponse,
                      },
                    ],
                  }
                }
              }
              const note = "Library key encoder leaves NumpadAdd as '+' under DECKPAM"
              return {
                pass: false,
                response: encodedResponse,
                note,
                observation: { outcome: "unsupported", assertionType: "input_bytes", note },
                assertions: [
                  {
                    assertionType: "input_bytes",
                    kind: "negative",
                    expected: "NumpadAdd yields SS3 k or SS3 l under DECKPAM",
                    observed: encodedResponse,
                  },
                ],
              }
            }
            const reason = `NumpadAdd keypad encoding pair: before ${JSON.stringify(numericBefore)}, DECKPAM ${JSON.stringify(application)}, DECKPNM ${JSON.stringify(numericAfter)}`
            return {
              pass: false,
              response: encodedResponse,
              note: reason,
              observation: {
                outcome: "inconclusive",
                assertionType: "input_bytes",
                reason: "insufficient-evidence",
                note: reason,
              },
              tests: [{ id: "criterion", status: "probe-todo", reason }],
            }
          }
        }
        const response = JSON.stringify({ setMode, resetMode })
        const facet = "keypad key encoding unmeasured; mode state measured"
        if (setMode === true && resetMode === false) {
          const note = `DECKPAM set/reset state agrees; ${facet}`
          return {
            pass: true,
            response,
            note,
            observation: { outcome: "supported", assertionType: "buffer_state", note },
            assertions: [
              {
                assertionType: "buffer_state",
                kind: "positive",
                expected: "DECKPAM true then DECKPNM false",
                observed: response,
              },
            ],
          }
        }
        if (setMode === null || resetMode === null) {
          const absence =
            ctx.backendName === "kitty" && hasAuditedOscInterfaceAbsence(ctx, "host-effect-h4")
              ? `Untestable (no way): Kitty ${ctx.runtimeIdentity?.kind === "native" ? ctx.runtimeIdentity.engineVersion : "0.49.2"} handles DECKPAM/DECKPNM only in the GUI; its public Screen has no keypad-state reader, and encode_key_for_tty has no keypad input.`
              : hasAuditedOscInterfaceAbsence(ctx, "wezterm-d2")
                ? "Untestable (no way): WezTerm tattoy-wezterm-term 0.1.0-fork.5 stores application_keypad privately, with no public keypad-state reader; KeyCodeEncodeModes has no keypad field."
                : undefined
          if (absence) return declaredUntestableResult(absence, { setMode, resetMode })
        }
        const reason =
          setMode === null || resetMode === null
            ? ctx.backendName === "kitty"
              ? "Open: our Kitty adapter has no hook yet for application keypad mode (where the number keypad sends its own codes)."
              : ctx.backendName === "wezterm"
                ? "Open: our WezTerm adapter has no hook yet for application keypad mode (where the number keypad sends its own codes)."
                : `Open: our ${ctx.backendName} adapter cannot read the application keypad mode yet.`
            : `DECKPAM state pair: set ${setMode}, reset ${resetMode}`
        const note = setMode === null || resetMode === null ? reason : `${reason}; ${facet}`
        return {
          pass: false,
          response,
          note,
          observation: {
            outcome: "inconclusive",
            assertionType: "buffer_state",
            reason: "insufficient-evidence",
            note,
          },
          tests: [{ id: "criterion", status: "probe-todo", reason }],
        }
      } finally {
        if (!resetSent) ctx.feed("\x1b>")
      }
    },
    applicationKeypad,
    "input_bytes",
  ),

  // Left/right margin mode
  {
    ...probe(
      "modes.left-right-margin",
      (ctx) => leftRightMarginHeadless(ctx),
      async (ctx) => {
        const refusal = captureRefusal(ctx, 2, 8, "Left/right margin")
        if (refusal) return refusal
        if (ctx.capture) {
          const reset = "\x1b[?69h\x1b[s\x1b[?69l\x1b[?7h\x1b[0m\x1b[2J\x1b[H"
          const result = await captureRegionCallbackResult(ctx, "modes.left-right-margin", {
            region: { top: 2, left: 3, bottom: 2, right: 3 },
            sentinel: { row: 3, col: 1 },
            cursorRow: 4,
            minRows: 4,
            minCols: 8,
            seed: `${reset}ABCDE`,
            edit: `${reset}\x1b[?69h\x1b[3;6s\x1b[1;3HABCDE\x1b[s\x1b[?69l`,
            expected: `${reset}\x1b[2;3HE`,
            ignored: reset,
            discriminator: { signal: "margin-wrap", expected: "change" },
            cleanup: "\x1b[?69h\x1b[s\x1b[?69l\x1b[?7h",
            timeoutMs: DEFAULT_TIMEOUT_MS,
          })
          if (!result) throw new Error("modes.left-right-margin: owned capture disappeared")
          return result
        }
        return {
          pass: false,
          tests: [
            {
              id: "criterion",
              status: "probe-todo",
              reason: "Margin mode left unchanged; this probe does not measure left/right margin behavior",
            },
          ],
        }
      },
    ),
    termNeedsGeometry: true,
    // 34694 second fold: 22 captures, 28.8 s worst at VS Code in run 44200861479, cut by the 30 s default.
    // 28.8 x 1.20 = 34.5 rounds up to 45 s.
    wallMs: 45_000,
  },

  // ?47 — legacy alt screen (no cursor save)
  {
    ...probe(
      "modes.altscreen-47",
      (ctx) => altScreenRoundtrip(ctx, ALT_SCREEN_47, "roundtrip", "?47 swaps the visible screen buffer"),
      async (ctx) => {
        const refusal = captureRefusal(ctx, 1, 8, "?47 alternate screen")
        if (refusal) return refusal
        if (ctx.capture) return primaryRestoreCapture(ctx, "modes.altscreen-47", 47, "MAIN47", "ALT47")
        return {
          pass: false,
          tests: [
            {
              id: "criterion",
              status: "probe-todo",
              reason: "Alternate buffer left unchanged; this probe does not measure its visible contents",
            },
          ],
        }
      },
    ),
    termNeedsGeometry: true,
    termScreenMode: "alternate-47",
    // 34694 second fold: cut at 45000 ms in cmux and VS Code on run 44200861479 while still capturing (33-36 captures,
    // 44.8 s worst at VS Code = 99 percent of the wall), so 45 was the bug, not a hang witness.
    // 44.8 x 1.20 = 53.7 rounds up to 60 s.
    wallMs: 60_000,
  },

  // ?1047 — DECRST 1047 clears the alternate buffer on exit.
  {
    ...probe(
      "modes.altscreen-1047",
      (ctx) => {
        return altScreenRoundtrip(
          ctx,
          ALT_SCREEN_1047,
          "roundtrip",
          "?1047 swaps and clears the visible alternate buffer",
        )
      },
      async (ctx) => {
        const refusal = captureRefusal(ctx, 3, 8, "?1047 alternate screen")
        if (refusal) return refusal
        if (ctx.capture || ctx.cells) {
          return primaryRestoreCapture(ctx, "modes.altscreen-1047", 1047, "MAIN47", "ALT1047")
        }
        const ps = await queryDecrpm(ctx, 1047)
        if (ps === 4) return noEffectRoute(ps, 1047, "alternate-screen effect needs owned marker readback")
        if (ps === null) {
          return replyFailure(
            "no usable DECRPM reply; alternate-buffer clearing was not measured; the public projection returned null and retained no bytes",
          )
        }
        return {
          pass: false,
          response: decrpmReading(ps),
          observation: {
            outcome: "inconclusive",
            reason: "insufficient-evidence",
            assertionType: "query_reply",
            note: "DECRPM status does not measure alternate-buffer clearing",
          },
        }
      },
      "query_reply",
    ),
    termNeedsGeometry: true,
    // 34694 second fold: 43 captures at 44.3 s on cmux and 36 at 43.7 s on VS Code in run 44200861479, so 45 s cut it.
    // #34694 fix-forward (from altscreen capture-count sizing): the
    // capture count is a path property, not an app speed - 50 on every record that completes (xterm, wezterm, iTerm2,
    // ghostty, kitty, cmux) and 22 only on the rows that exit early unsupported. At cmux's own 0.95-1.00 s per capture
    // today, 50 captures is 50 s and 60 is the 20 percent value; at the 1.25 s per capture measured for the cmux arm in
    // 44200861479 it is 62.5 s, so 75 is the rule and 80 is the round wall that survives one more load band. cmux's own
    // completed 0.41 s per capture record is the unloaded floor and is not the sizing input.
    wallMs: 80_000,
    cellReadback: true,
    textClaim: "characters",
  },

  // ?1048 — save/restore cursor only (no alt screen)
  {
    ...probe(
      "modes.altscreen-1048",
      (ctx) => {
        const expected = "?1048 restores saved cursor from 15;20 to 5;10"
        const rows = ctx.getScrollback().screenLines
        if (!Number.isSafeInteger(rows) || !Number.isSafeInteger(ctx.cols) || rows < 15 || ctx.cols < 20) {
          return parserStateResult(null, expected, { rows, cols: ctx.cols }, "Cursor-save fixture needs at least 15x20")
        }
        ctx.feed("\x1b[5;10H") // row 5, col 10 (1-based) — termless 0-based: y=4, x=9
        const before = { ...ctx.getCursor() }
        if (before.y !== 4 || before.x !== 9) {
          return parserStateResult(
            null,
            expected,
            { before },
            "Cursor-save fixture did not establish its start position",
          )
        }
        ctx.feed("\x1b[?1048h") // save
        let displaced: ReturnType<typeof ctx.getCursor>
        try {
          ctx.feed("\x1b[15;20H")
          displaced = { ...ctx.getCursor() }
          if (displaced.y !== 14 || displaced.x !== 19) {
            return parserStateResult(
              null,
              expected,
              { before, displaced },
              "Cursor-save fixture did not measure displacement",
            )
          }
        } finally {
          ctx.feed("\x1b[?1048l") // restore this fixture's saved cursor
        }
        const after = ctx.getCursor()
        return decidedOn(
          { sent: "\x1b[?1048l", read: after },
          parserStateResult(after.y === 4 && after.x === 9, expected, { before, displaced, after }),
        )
      },
      async (ctx) => {
        if (!Number.isSafeInteger(ctx.rows) || !Number.isSafeInteger(ctx.cols) || ctx.rows < 15 || ctx.cols < 20) {
          return {
            pass: false,
            tests: [
              {
                id: "criterion",
                status: "probe-todo",
                reason: `Cursor-save fixture needs at least 15x20, measured ${ctx.rows}x${ctx.cols}`,
              },
            ],
          }
        }
        ctx.write("\x1b[5;10H") // row 5, col 10
        const before = await ctx.queryCursorPosition()
        if (!before || before.row !== 5 || before.col !== 10) {
          return {
            pass: false,
            ...(before === null
              ? replyFailure(
                  "no parsable cursor position reply; the public projection returned null and retained no bytes",
                )
              : {
                  observation: {
                    outcome: "inconclusive",
                    reason: "insufficient-evidence",
                    assertionType: "query_reply",
                    note: "Cursor-save fixture did not establish its start position",
                  },
                }),
          }
        }
        ctx.write("\x1b[?1048h") // save
        let displaced: { row: number; col: number } | null = null
        try {
          ctx.write("\x1b[15;20H") // move
          displaced = await ctx.queryCursorPosition()
          if (!displaced || displaced.row !== 15 || displaced.col !== 20) {
            return {
              pass: false,
              ...(displaced === null
                ? replyFailure(
                    "no parsable cursor position reply; the public projection returned null and retained no bytes",
                  )
                : {
                    observation: {
                      outcome: "inconclusive",
                      reason: "insufficient-evidence",
                      assertionType: "query_reply",
                      note: "Cursor-save fixture did not measure displacement",
                    },
                  }),
            }
          }
        } finally {
          ctx.write("\x1b[?1048l") // restore this fixture's saved cursor
        }
        const pos = await ctx.queryCursorPosition()
        if (!pos) {
          return replyFailure(
            "no parsable cursor position reply; the public projection returned null and retained no bytes",
          )
        }
        const measured = { before, displaced, after: pos }
        const pass = pos.row === 5 && pos.col === 10
        return {
          pass,
          response: JSON.stringify(measured),
          observation: { outcome: pass ? "supported" : "unsupported", assertionType: "query_reply" },
          assertions: [
            {
              assertionType: "query_reply" as const,
              kind: pass ? "positive" : "negative",
              expected: "?1048 restores cursor from 15;20 to 5;10",
              observed: JSON.stringify(measured),
              [DECIDED_ON]: { sent: "\x1b[?1048l", read: pos },
            },
          ],
        }
      },
    ),
    termNeedsGeometry: true,
  },

  // ?1007 — alt-scroll: wheel-as-cursor-keys on alt-screen (decided-row move off DECRPM)
  {
    ...probe("modes.alt-scroll-1007", libraryAltScroll1007, altScroll1007, "input_bytes"),
    outerCommands: { branch: MUX_ALT_SCROLL_ROW.branch, grade: muxAltScrollGrade },
    termNeedsDisposable: true,
    termNeedsGeometry: true,
    // Up to 21 wheel notches, about 1.6 s each on a hosted Mac.
    wallMs: 60_000,
  },

  // ?1005 — UTF-8 mouse encoding (legacy)
  {
    ...decrpmModeProbe("modes.utf8-mouse-1005", 1005, headlessDecrpmArm(1005, "utf8Mouse", { stateReadback: true })),
    term: utf8Mouse1005,
    termAssertionType: "input_bytes",
    termWrites: undefined,
    termNeedsDisposable: true,
  },

  // ?3 — DECCOLM 80/132 column switch, decided by cell state, 18t only corroborating (#31381, cee6d003)
  {
    id: "modes.deccolm",
    termNeedsDisposable: true,
    termNeedsGeometry: true,
    termAssertionType: "query_reply",
    libAssertionType: "buffer_state",
    lib: (ctx) => {
      if (typeof (ctx as { getCursor?: unknown }).getCursor !== "function") {
        return reviewResult(
          "no-cell-width-readback",
          "Library probe source exposes no cell-width readback, so this run cannot decide it",
          "no cell-width readback",
          { cols: ctx.cols },
        )
      }
      const replyNotes: string[] = []
      const reply18t = (phase: string) => {
        const raw = ctx.feedCapture("\x1b[18t")
        const match = deccolmSizeReply.exec(raw)
        if (raw && !match) replyNotes.push(`Malformed 18t reply (${phase}): ${JSON.stringify(raw)}`)
        return match ? Number(match[2]) : null
      }
      // Close the 80/132 policy gate for the baseline and gate control A. The collector destroys this
      // probe's disposable backend; no unavailable prior ?40 state is invented for cleanup.
      ctx.feed("\x1b[?40l")
      const initial = sweepCellWidth(ctx)
      const initial18t = reply18t("initial")
      const mirror = initial.kind === "width" && initial.width === 132
      const change = mirror ? "\x1b[?3l" : "\x1b[?3h"
      const restore = mirror ? "\x1b[?3h" : "\x1b[?3l"
      try {
        // Gate control A: with ?40 closed the mode must not move the width.
        ctx.feed(change)
        const gateBefore = sweepCellWidth(ctx)
        const set = restore + "\x1b[?40h" + change
        ctx.feed(set)
        const enabled = sweepCellWidth(ctx)
        const enabled18t = reply18t("enabled")
        ctx.feed(restore)
        const restored = sweepCellWidth(ctx)
        const restored18t = reply18t("restored")
        // Gate control B: with ?40 closed again the mode must not move the width a second time.
        ctx.feed("\x1b[?40l" + change)
        const gateAfter = sweepCellWidth(ctx)
        ctx.feed(restore + "\x1b[?40h")
        const decrpmRaw = ctx.feedCapture("\x1b[?3$p")
        const decrpm = decrpmPs(decrpmReplyPattern(3).exec(decrpmRaw)?.[1])
        if (decrpmRaw && decrpm === null) {
          replyNotes.push(`Malformed or out-of-range DECRPM mode 3 reply: ${JSON.stringify(decrpmRaw)}`)
        }
        const reads = {
          initial,
          gateBefore,
          enabled,
          restored,
          gateAfter,
          decrpm,
          reply18t: { initial: initial18t, enabled: enabled18t, restored: restored18t },
        }
        const result = cellWidthTransition(reads, set)
        if (ctx.backendName === "xterm" && result.observation?.outcome === "unsupported") {
          const rows = ctx.getScrollback().screenLines
          if (
            !ctx.resize ||
            !Number.isSafeInteger(rows) ||
            rows < 2 ||
            initial.kind !== "width" ||
            enabled.kind !== "width" ||
            enabled.width !== initial.width ||
            restored.kind !== "width" ||
            restored.width !== initial.width
          )
            return notTestedResult("No stable baseline for a direct resize control", { ...reads, rows })
          const target = mirror ? 80 : 132
          let resized
          try {
            ctx.resize(target, rows)
            resized = sweepCellWidth(ctx)
          } finally {
            ctx.resize(initial.width, rows)
          }
          const back = sweepCellWidth(ctx)
          const evidence = { ...reads, resized, back }
          if (
            resized.kind !== "width" ||
            resized.width !== target ||
            back.kind !== "width" ||
            back.width !== initial.width
          )
            return notTestedResult(
              "The direct resize did not show both widths and return to the starting width",
              evidence,
            )
          return decidedOn(
            { sent: set, read: enabled.cursor },
            parserStateResult(
              false,
              "Mode 3 changes the column count with mode 40 enabled",
              evidence,
              [
                `Headless xterm.js leaves column switching off by default. Mode 3 kept ${initial.width} columns. A direct resize reached ${target} and returned to ${initial.width}.`,
                ...replyNotes,
              ].join(" "),
            ),
          )
        }
        if (replyNotes.length) {
          if (result.observation) {
            result.observation.note = [result.observation.note, ...replyNotes].filter(Boolean).join("; ")
          } else {
            for (const test of result.tests ?? []) {
              if (test.status === "probe-invalid") {
                test.reason = [test.reason, ...replyNotes].filter(Boolean).join("; ")
              }
            }
          }
        }
        return result
      } finally {
        ctx.feed(restore + "\x1b[?40h")
      }
    },
    term: deccolmApp,
  },

  // ?4 — DECSCLM needs presentation timing, not mode recognition or final parser state.
  // #34529 Piece 126 item 1 (#47682, #48197): in every library the app draws the scrolling and the library only stores
  // the setting, so no library can pass; a library that says itself it doesn't know mode 4 stays Unsupported.
  (() => {
    const baseDecsclmLib = headlessDecrpmArm(4, "smoothScroll", { requireReadback: true })
    return {
      ...decrpmModeProbe(
        "modes.decsclm",
        4,
        (ctx) => {
          const result = baseDecsclmLib(ctx)
          if (result.observation?.outcome === "unsupported") return result
          return declaredUntestableResult(
            "Untestable: smooth scrolling is drawn by the app; a headless library only stores the setting, so no scroll timing can be measured.",
            { backend: ctx.backendName, featureId: "modes.decsclm", prior: result.response },
          )
        },
        true,
      ),
      outerCommands: { branch: MUX_SMOOTH_SCROLL_ROW.branch, grade: muxSmoothScrollGrade },
    }
  })(),

  // Mode 2031 — color scheme reporting (dark/light mode notifications)
  // Adopted by: iTerm2, tmux 3.6, Contour, foot, kitty
  (() => {
    const baseTerm = decrpmModeProbe("modes.color-scheme-reporting", 2031, null, true).term!
    return {
      ...probe(
        "modes.color-scheme-reporting",
        headlessDecrpmArm(2031, "colorSchemeReporting", { requireReadback: true }),
        async (ctx: TermProbeSource): Promise<ProbeCallbackResult> => {
          if (ctx.mux === "screen") {
            if (ctx.outerCommandLog !== true) {
              return notTestedResult(
                "GNU Screen color scheme reporting is decided from outer Kitty's command log only; no outer command log is active.",
                { mux: "screen", outerCommandLog: false },
              )
            }
            const scheme = await ctx.queryWithSentinelOutcome("\u001b[?996n", /\u001b\[\?997;[12]n/)
            const schemeSilent = scheme.reason === "sentinel" && !scheme.match && onlySentinelAnswered(scheme.raw)
            ctx.write(MUX_SCREEN_COLOR_SCHEME_ROW.write)
            ctx.write("\u001b[?2031l")
            const postMode = await ctx.queryWithSentinelOutcome("\u001b[6n", /\u001b\[(\d+);(\d+)R/)
            const fence = postMode.match ? { row: Number(postMode.match[1]), col: Number(postMode.match[2]) } : null
            const noReport997 = !/\u001b\[\?997;/.test(scheme.raw) && !/\u001b\[\?997;/.test(postMode.raw)
            writeMuxOuterControls(ctx)
            return waitingForOuterLog(MUX_SCREEN_COLOR_SCHEME_ROW, {
              screenColorSchemeLog: true,
              command: MUX_SCREEN_COLOR_SCHEME_ROW.write,
              schemeQuery: "\u001b[?996n",
              schemeRaw: scheme.raw,
              schemeSilent,
              noReport997,
              postModeRaw: postMode.raw,
              fence,
            })
          }
          return baseTerm(ctx)
        },
        "query_reply",
      ),
      outerCommands: { branch: MUX_SCREEN_COLOR_SCHEME_ROW.branch, grade: muxScreenColorSchemeGrade },
      termNeedsDisposable: true,
      // Four 2 s report waits, four 996 n queries, switches, and four captures.
      wallMs: 45_000,
      libAssertionType: "query_reply",
    }
  })(),

  // XTPUSHSGR — push SGR stack (CSI # {)
  // Headless: cell read-back of the push/pop roundtrip; terminal: pixel capture of the same frame.
  {
    ...probe(
      "modes.xtpushsgr",
      (ctx) => xtSgrStackHeadless(ctx, "push"),
      async (ctx) => {
        if (ctx.capture) return xtSgrStackCapture(ctx, "push")
        ctx.write("\x1b[#{")
        try {
          const pos = await ctx.queryCursorPosition()
          if (!pos) {
            return replyFailure(
              "no parsable cursor position reply; the public projection returned null and retained no bytes",
            )
          }
          raiseRefusedCapture(ctx, "Cursor responsiveness does not measure saved/restored state")
          return {
            pass: false,
            response: JSON.stringify(pos),
            tests: [
              {
                id: "criterion",
                status: "probe-todo",
                reason: `Cursor responsiveness does not measure saved/restored state${ctx.captureGeometryRefusal ? `; Pixel capture unavailable: ${ctx.captureGeometryRefusal}` : ""}`,
              },
            ],
          }
        } finally {
          ctx.write("\x1b[#}") // pop to clean up
        }
      },
    ),
    termNeedsGeometry: true,
    // 34641: Linux WezTerm took up to 54.9 s over 66 captures (run 2026-11-17T13-06Z), 92 percent of the old 60 s wall; 90 s puts it at 61 percent.
    // 34694 second fold: 83.8 s in the VS Code arm of hosted run 44197283015 (66 captures at 1.27 s) is 93 percent
    // of 90 s, the last row still outside the 20 percent rule after the 14-row fold. 83.8 x 1.20 = 100.6 rounds up
    // to 105 s, which is also where its twin xtpopsgr now sits (dev/11, 34694-WALL-MARGIN-FULL).
    wallMs: 105_000,
  },

  // XTPOPSGR — pop SGR stack (CSI # })
  // Push first so the pop is meaningful; both arms grade the roundtrip, never responsiveness.
  {
    ...probe(
      "modes.xtpopsgr",
      (ctx) => xtSgrStackHeadless(ctx, "pop"),
      async (ctx) => {
        if (ctx.capture) return xtSgrStackCapture(ctx, "pop")
        ctx.write("\x1b[#{")
        ctx.write("\x1b[#}")
        const pos = await ctx.queryCursorPosition()
        if (!pos) {
          return replyFailure(
            "no parsable cursor position reply; the public projection returned null and retained no bytes",
          )
        }
        raiseRefusedCapture(ctx, "Cursor responsiveness does not measure saved/restored state")
        return {
          pass: false,
          response: JSON.stringify(pos),
          tests: [
            {
              id: "criterion",
              status: "probe-todo",
              reason: `Cursor responsiveness does not measure saved/restored state${ctx.captureGeometryRefusal ? `; Pixel capture unavailable: ${ctx.captureGeometryRefusal}` : ""}`,
            },
          ],
        }
      },
    ),
    termNeedsGeometry: true,
    // 34641: Linux WezTerm took up to 55.1 s over 66 captures (run 2026-11-17T13-06Z), 92 percent of the old 60 s wall; 90 s puts it at 61 percent.
    // 34694 second fold: 66 captures, worst arm 75.9 s (VS Code) in run 44200861479 = 84 percent of 90 s.
    // 75.9 x 1.20 = 91.0 rounds up to 105 s.
    wallMs: 105_000,
  },

  // XTSAVE — save DEC private modes (CSI ? Pm s). Use DECAWM (mode 7) — universally supported.
  {
    ...probe(
      "modes.xtsave",
      (ctx) => xtModeSaveHeadless(ctx, "push"),
      async (ctx) => {
        if (ctx.capture) return xtModeSaveCapture(ctx, "push")
        ctx.write("\x1b[?7s")
        try {
          const pos = await ctx.queryCursorPosition()
          if (!pos) {
            return replyFailure(
              "no parsable cursor position reply; the public projection returned null and retained no bytes",
            )
          }
          raiseRefusedCapture(ctx, "Cursor responsiveness does not measure saved/restored state")
          return {
            pass: false,
            response: JSON.stringify(pos),
            tests: [
              {
                id: "criterion",
                status: "probe-todo",
                reason: `Cursor responsiveness does not measure saved/restored state${ctx.captureGeometryRefusal ? `; Pixel capture unavailable: ${ctx.captureGeometryRefusal}` : ""}`,
              },
            ],
          }
        } finally {
          ctx.write("\x1b[?7r") // restore to clean up
        }
      },
    ),
    termNeedsGeometry: true,
    // 34641: Linux WezTerm took up to 54.7 s over 66 captures (run 2026-11-17T13-06Z), 91 percent of the old 60 s wall.
    // 34694 fix-forward: hosted run 44200861479 measured 74.1 s in all three arms of the current image, which 90 s holds
    // at 21.5 percent headroom - but VS Code cut this row at 90 s on run 44197283015, so the need is above 90 s, not at
    // it. A cut is a lower bound: 90 x 1.20 = 108 s, rounded up to 120 s.
    wallMs: 120_000,
  },

  // XTRESTORE — restore DEC private modes (CSI ? Pm r). Pair with a save first.
  {
    ...probe(
      "modes.xtrestore",
      (ctx) => xtModeSaveHeadless(ctx, "pop"),
      async (ctx) => {
        if (ctx.capture) return xtModeSaveCapture(ctx, "pop")
        ctx.write("\x1b[?7s")
        ctx.write("\x1b[?7r")
        const pos = await ctx.queryCursorPosition()
        if (!pos) {
          return replyFailure(
            "no parsable cursor position reply; the public projection returned null and retained no bytes",
          )
        }
        raiseRefusedCapture(ctx, "Cursor responsiveness does not measure saved/restored state")
        return {
          pass: false,
          response: JSON.stringify(pos),
          tests: [
            {
              id: "criterion",
              status: "probe-todo",
              reason: `Cursor responsiveness does not measure saved/restored state${ctx.captureGeometryRefusal ? `; Pixel capture unavailable: ${ctx.captureGeometryRefusal}` : ""}`,
            },
          ],
        }
      },
    ),
    termNeedsGeometry: true,
    // Hosted iTerm2 run 42836445788 still had this callback running at 30s.
    wallMs: 120_000,
  },

  // XTPUSHCOLORS — push color palette (CSI # P)
  {
    ...probe(
      "modes.xtpushcolors",
      (ctx) => xtColorStackHeadless(ctx, "push"),
      async (ctx) => {
        if (ctx.outerCommandLog === true) return muxColorStack(ctx, "push")
        if (ctx.capture) return xtColorStackCapture(ctx, "push")
        ctx.write("\x1b[#P")
        try {
          const pos = await ctx.queryCursorPosition()
          if (!pos) {
            return replyFailure(
              "no parsable cursor position reply; the public projection returned null and retained no bytes",
            )
          }
          raiseRefusedCapture(ctx, "Cursor responsiveness does not measure saved/restored state")
          return {
            pass: false,
            response: JSON.stringify(pos),
            tests: [
              {
                id: "criterion",
                status: "probe-todo",
                reason: `Cursor responsiveness does not measure saved/restored state${ctx.captureGeometryRefusal ? `; Pixel capture unavailable: ${ctx.captureGeometryRefusal}` : ""}`,
              },
            ],
          }
        } finally {
          ctx.write("\x1b[#Q") // pop to clean up
        }
      },
    ),
    outerCommands: { branch: MUX_COLOR_STACK_ROWS.push.branch, grade: muxColorStackGrade("push") },
    termNeedsGeometry: true,
    // 20 to 30 s on WezTerm, and on Ghostty for xtpushcolors and xtpushsgr. 34567: 66 captures at 1.158 s per capture
    // on the Nov 12 hosted image is 76 s, so 105 s is that with 20 percent headroom, rounded up to the next 15 s.
    // 34694 second fold: 66 captures, worst arm 90.8 s (cmux) in run 44200861479 = 86 percent of 105 s.
    // 90.8 x 1.20 = 109.0 rounds up to 120 s.
    wallMs: 120_000,
  },

  // XTPOPCOLORS — pop color palette (CSI # Q). Push first so the pop is meaningful.
  {
    ...probe(
      "modes.xtpopcolors",
      (ctx) => xtColorStackHeadless(ctx, "pop"),
      async (ctx) => {
        if (ctx.outerCommandLog === true) return muxColorStack(ctx, "pop")
        if (ctx.capture) return xtColorStackCapture(ctx, "pop")
        ctx.write("\x1b[#P")
        ctx.write("\x1b[#Q")
        const pos = await ctx.queryCursorPosition()
        if (!pos) {
          return replyFailure(
            "no parsable cursor position reply; the public projection returned null and retained no bytes",
          )
        }
        raiseRefusedCapture(ctx, "Cursor responsiveness does not measure saved/restored state")
        return {
          pass: false,
          response: JSON.stringify(pos),
          tests: [
            {
              id: "criterion",
              status: "probe-todo",
              reason: `Cursor responsiveness does not measure saved/restored state${ctx.captureGeometryRefusal ? `; Pixel capture unavailable: ${ctx.captureGeometryRefusal}` : ""}`,
            },
          ],
        }
      },
    ),
    outerCommands: { branch: MUX_COLOR_STACK_ROWS.pop.branch, grade: muxColorStackGrade("pop") },
    termNeedsGeometry: true,
    // 20 to 30 s on WezTerm, and on Ghostty for xtpushcolors and xtpushsgr. 34567: 66 captures at 1.158 s per capture
    // on the Nov 12 hosted image is 76 s, so 105 s is that with 20 percent headroom, rounded up to the next 15 s.
    wallMs: 105_000,
  },

  // DECSSCLS — presentation speed with no query; measured by a settled jump control and a timed
  // two-frame comparison of the same burst under the 9-lines-per-second setting.
  {
    ...probe(
      "modes.decsscls",
      (ctx) => {
        // Exact public Screen0.13.1 has no speed getter or speed key in getMode.
        // No DEC citation establishes this feature on a VT100/VT220; do not invent an engine reader.
        // Existing registry report consumers retain their own deciding path for other engines.
        if (
          (ctx.backendName === "vt100" || ctx.backendName === "vt220") &&
          (ctx.runtimeIdentity?.engineVersion === "0.13.1" ||
            ctx.runtimeIdentity?.engineVersion === "0.13.2" ||
            ctx.runtimeIdentity?.engineVersion === "0.14.0" ||
            // #38966: vt100 and vt220 0.15.0 src is identical to 0.14.0.
            ctx.runtimeIdentity?.engineVersion === "0.15.0" ||
            // #41591: 0.16.0 adds only HTS/TBC tab stops; no speed state or observer.
            ctx.runtimeIdentity?.engineVersion === "0.16.0" ||
            // #41643: 0.17.0 drops host history and prints only the DEC repertoire; no speed state or observer.
            ctx.runtimeIdentity?.engineVersion === "0.17.0" ||
            // #48690: 0.17.1 only caps the numbers of a control sequence; no speed state or observer.
            ctx.runtimeIdentity?.engineVersion === "0.17.1")
        ) {
          return declaredUntestableResult(
            `${ctx.backendName === "vt100" ? "VT100.js" : "VT220.js"} exposes no scroll-speed state or presentation-speed observer through its public Screen API.`,
            { backendName: ctx.backendName, engineVersion: ctx.runtimeIdentity.engineVersion },
          )
        }
        const expected = "CSI 9 SP p yields observable scroll-speed state or effect"
        if (!Number.isSafeInteger(ctx.cols) || ctx.cols < 8) {
          return parserStateResult(
            null,
            expected,
            { cols: ctx.cols },
            "Need eight measured columns for the parser control",
          )
        }
        ctx.feed("\x1b[2J\x1b[H")
        const seed = { text: ctx.getText(), cursor: ctx.getCursor() }
        if (seed.text.trim() !== "" || seed.cursor.x !== 0 || seed.cursor.y !== 0) {
          return parserStateResult(null, expected, seed, "DECSSCLS blank-screen control was not established")
        }
        ctx.feed("\x1b[9 pQ")
        const state = { text: ctx.getText(), cursor: ctx.getCursor() }
        const screenTop = activeScreenRow(ctx, 0)
        const line = state.text.split("\n").slice(screenTop).join("\n").trimEnd()
        if (line === "Q" && state.cursor.x === 1 && state.cursor.y === 0) {
          return parserStateResult(
            null,
            expected,
            state,
            "CSI 9 SP p consumed with no visible effect; scroll-speed presentation remains unmeasured",
            "CSI 9 SP p consumed with no visible effect; this library exposes no scroll-speed readback; decided only by an independent source review of the engine's CSI dispatcher",
          )
        }
        if (["9 pQ", "[9 pQ", "\x1b[9 pQ"].includes(line) && state.cursor.x === line.length && state.cursor.y === 0) {
          return parserStateResult(false, expected, state, "CSI 9 SP p leaked as text before the marker Q")
        }
        return parserStateResult(
          null,
          expected,
          state,
          "DECSSCLS marker was misplaced or the grid changed; scroll-speed effect unmeasured",
        )
      },
      decsscls,
    ),
    // The library measures parser consumption only; source review must decide an empty observation.
    // Neither that measurement nor a stored speed can establish timed presentation support.
    termAssertionType: "screenshot",
    libAssertionType: "buffer_state",
    termNeedsGeometry: true,
  },
]

export const modesProbes: ProbeDefinition[] = modeDefinitions.map(withUnhandledModeReport)
