import type {
  LibProbeSource,
  TermProbeSource,
  ProbeDefinition,
  ProbeCallbackResult,
  TerminalQueryOutcome,
} from "./types.ts"
import { hasAuditedOscInterfaceAbsence } from "./extensions.ts"
import { settledTitle } from "./title-settle.ts"
import { withMuxTitleRows } from "./mux-title-rows.ts"
import {
  REPLY_AFTER_SENTINEL_NOTE,
  probe,
  replyFailure,
  readOwnedTitleOrUnavailable,
  notTestedResult,
  declaredUntestableResult,
  NO_SAME_PATH_CONTROL,
  replyFrame,
  reviewResult,
  HEADLESS_OBSERVABLE_REVIEW,
  isFencedSilence,
  fencedSilenceResult,
  sentinelAnswer,
  sentinelNegativeResult,
  sentinelSilenceResult,
  sgrReadbackResult,
  stackStateResult,
  titleResetUnseen,
  callbackReading,
  withCleanupDetail,
  DECRQSS_DECSCUSR_QUERY,
} from "./helpers.ts"
import { DECIDED_ON, decidedOn } from "./deciding-calls.ts"

/**
 * A library context has no application child by construction, so TERM_FEATURES is never observable there (@cto
 * 1265b1f4). Declared Untestable for every library (operator Nov 4 16:55).
 */
function termFeaturesLibraryReview(): ProbeCallbackResult {
  return declaredUntestableResult(
    "TERM_FEATURES: a library context spawns no application child to receive the environment export",
    {},
  )
}

/** These patterns match complete answers to the specific query, not arbitrary consumed output. */
interface DeviceReply {
  id: string
  query: string
  valid: RegExp
  malformed: RegExp
  expected: string
  refusal?: RegExp
  /**
   * #39012 (@cpo/term 2026-11-27): a complete status-0 answer is not a refusal of the resource — it shows the
   * terminal speaks this query and leaves "resource not set" unproven, so it grades PROBE TODO with this reason
   * instead of a capability negative. Unset leaves a refusal inconclusive.
   */
  notSetReason?: string
  /** A complete, well-formed answer to this query whose payload is not the expected one. */
  contradicts?: RegExp
  note?: (frame: string) => string | undefined
  direct?: boolean
  /**
   * #34937 (@cto 5380390b): the named PROBE INVALID reason for a read whose only bytes are DA1-shaped frames,
   * given how many were received. It describes the bytes and attributes none of them to this query.
   */
  da1PrefixReason?: (frames: number) => string
}

/** The count of DA1-shaped frames when nothing else precedes the last one (the sentinel's fence), else null. */
function da1OnlyPrefix(raw: string): number | null {
  const fence = sentinelAnswer(raw)
  if (!fence || fence.start === 0 || raw.slice(fence.end).trim() !== "") return null
  const prefix = raw.slice(0, fence.start)
  const frames = prefix.match(/\x1b\[\?[0-9;]+c/gu) ?? []
  return frames.join("") === prefix ? frames.length + 1 : null
}

function deviceReplyResult(
  spec: DeviceReply,
  raw: string,
  matchedFrame: string | null,
  reason: TerminalQueryOutcome["reason"],
  sentinel?: { atMs: number; graceMs: number },
): ProbeCallbackResult {
  // F1 (27832): a frame that lands after the sentinel's DA1 answer is a late reply, graded by the frame
  // and recorded as late. Only when `sentinel` carries the measured ordering is that certain, so a
  // frame arriving after DA1 without the measurement keeps its null.
  const da1At = sentinelAnswer(raw)?.start ?? -1
  if (matchedFrame && da1At !== -1 && raw.indexOf(matchedFrame) > da1At && !sentinel) matchedFrame = null
  const ordered = { ...(sentinel && { note: REPLY_AFTER_SENTINEL_NOTE }) }
  const valid = matchedFrame ? spec.valid.exec(matchedFrame) : null
  if (valid?.[0]) {
    const note = spec.note?.(valid[0])
    const composed = [note, ordered.note].filter((part): part is string => part !== undefined).join("; ")
    return {
      pass: true,
      response: raw,
      ...(composed && { note: composed }),
      observation: { outcome: "supported", assertionType: "query_reply", ...(composed && { note: composed }) },
      assertions: [
        { assertionType: "query_reply" as const, kind: "positive", expected: spec.expected, observed: valid[0] },
      ],
    }
  }
  const refusal = matchedFrame ? spec.refusal?.exec(matchedFrame) : null
  if (refusal?.[0]) {
    if (spec.notSetReason) return notTestedResult(spec.notSetReason, { query: spec.query, raw: refusal[0] })
    const refusalNote = ["Requested setting or name refused; other settings or names unmeasured", ordered.note]
      .filter((part): part is string => part !== undefined)
      .join("; ")
    return {
      pass: false,
      response: raw,
      tests: [{ id: "criterion", status: "probe-todo", reason: refusalNote }],
      observation: {
        outcome: "inconclusive",
        reason: "insufficient-evidence",
        assertionType: "query_reply",
        note: refusalNote,
      },
    }
  }
  // A complete, surfaced answer whose payload contradicts the expectation is a measured negative.
  // matchedFrame is never a frame that arrived after the DA1 sentinel, so late output cannot be graded.
  const contradiction = matchedFrame ? (spec.contradicts?.exec(matchedFrame) ?? null) : null
  if (contradiction?.[0]) {
    return {
      pass: false,
      response: raw,
      ...(ordered.note && { note: ordered.note }),
      observation: { outcome: "unsupported", assertionType: "query_reply", ...ordered },
      assertions: [
        {
          assertionType: "query_reply" as const,
          kind: "negative",
          expected: spec.expected,
          observed: contradiction[0],
        },
      ],
    }
  }
  const silent = sentinelNegativeResult(raw, sentinel, spec.expected)
  if (silent) return silent
  // Raw bytes remain available for diagnostics.
  const hasCompleteUnmatchedFrame =
    spec.valid.test(raw) || spec.refusal?.test(raw) === true || spec.contradicts?.test(raw) === true
  const missingReason =
    !hasCompleteUnmatchedFrame && spec.malformed.test(raw)
      ? "invalid-reply"
      : reason === "timeout"
        ? "timeout"
        : "no-response"
  if (raw.length === 0) {
    return { ...replyFailure(`${missingReason}; expected ${spec.expected}`), response: raw }
  }
  const da1Frames = spec.da1PrefixReason ? da1OnlyPrefix(raw) : null
  const detail =
    da1Frames !== null && spec.da1PrefixReason
      ? spec.da1PrefixReason(da1Frames)
      : `${missingReason}; expected ${spec.expected}`
  return {
    pass: false,
    response: raw,
    tests: [
      {
        id: "criterion",
        status:
          da1Frames !== null || missingReason === "invalid-reply"
            ? ("probe-invalid" as const)
            : ("probe-todo" as const),
        reason: detail,
      },
    ],
    observation: { outcome: "inconclusive", reason: missingReason, assertionType: "query_reply" },
  }
}

/** Every complete answer shape this query accepts: the expected frame, a refusal, or a contradiction. */
function answerPattern(spec: DeviceReply): RegExp {
  const sources = [spec.valid.source, spec.refusal?.source, spec.contradicts?.source].filter(
    (source): source is string => source !== undefined,
  )
  return new RegExp(sources.join("|"), spec.valid.flags)
}

/**
 * Live's grading of one query outcome. A library probe source on a proven reply path offers the same
 * outcome through `queryWithSentinelOutcome` (#30554), so both arms grade through here; a library
 * probe source without that member keeps its capture-only reading.
 */
function deviceOutcomeResult(spec: DeviceReply, outcome: TerminalQueryOutcome): ProbeCallbackResult {
  return decidedOn(
    { read: outcome },
    deviceReplyResult(spec, outcome.raw, replyFrame(outcome), outcome.reason, outcome.sentinel),
  )
}

function deviceQuery(spec: DeviceReply): ProbeDefinition {
  const responsePattern = answerPattern(spec)
  const hostPixels = spec.query === "\x1b[14t"
  const definition = probe(
    spec.id,
    (ctx) => {
      // DA1 cannot be its own sentinel, so primary DA1 keeps the capture, as live keeps its direct query.
      const outcome = !spec.direct ? ctx.queryWithSentinelOutcome?.(spec.query, responsePattern) : undefined
      const raw = outcome ? outcome.raw : ctx.feedCapture(spec.query)
      const result = outcome
        ? deviceOutcomeResult(spec, outcome)
        : decidedOn({ read: raw }, deviceReplyResult(spec, raw, responsePattern.exec(raw)?.[0] ?? null, "sentinel"))
      if (
        spec.id === "device.xtversion" &&
        ctx.backendName === "wezterm" &&
        result.assertions?.[0]?.observed === "\x1bP>|termless-wezterm 0.1.0\x1b\\"
      ) {
        return describeDeviceReply(
          result,
          "WezTerm replies with the name and version supplied by the Termless adapter.",
        )
      }
      const zeroGeometry =
        (spec.id === "device.xtwinops-14" && /^\x1b\[4;0;0t(?:\x1b\[\?[0-9]+(?:;[0-9]+)*c)?$/.test(raw)) ||
        (spec.id === "device.xtwinops-16" && /^\x1b\[6;0;0t(?:\x1b\[\?[0-9]+(?:;[0-9]+)*c)?$/.test(raw))
      if (spec.id === "device.xtwinops-14" || spec.id === "device.xtwinops-16") {
        // #32476 (NC-R3b): vterm.js 0.13.1 replies 4;0;0 / 6;0;0 while DA1 answers in the same run.
        if (zeroGeometry && result.observation?.outcome === "inconclusive") {
          if (hasAuditedOscInterfaceAbsence(ctx, "vterm-d2") && sentinelAnswer(raw) !== null) {
            const note =
              spec.id === "device.xtwinops-14"
                ? "vterm.js has no window pixel-size input and replied 4;0;0 while DA1 answered in the same run"
                : "vterm.js has no cell pixel-size input and replied 6;0;0 while DA1 answered in the same run"
            return {
              pass: false,
              response: raw,
              note,
              observation: { outcome: "unsupported", assertionType: "query_reply", note },
              assertions: [
                {
                  assertionType: "query_reply" as const,
                  kind: "negative",
                  expected: spec.expected,
                  observed: raw,
                },
              ],
            }
          }
          return notTestedResult(NO_SAME_PATH_CONTROL, { query: spec.query, raw })
        }
      }
      // #32246: an empty host-owned pixel reply on a native artifact has no same-path control in this run.
      const empty = outcome ? sentinelSilenceResult(outcome, spec.expected) !== null : raw === ""
      if (!hostPixels || !empty || ctx.runtimeIdentity?.kind !== "native") return result
      // The measured cause: this run captured the empty reply while no pixel geometry was supplied.
      return {
        ...notTestedResult(NO_SAME_PATH_CONTROL, { query: spec.query, raw }),
        hostRecipeCauses: [
          { recipe: "text-area-size", cause: { kind: "observed", missing: "pixel-geometry", query: spec.query } },
        ],
      }
    },
    async (ctx) => {
      // Primary DA1 answers its own direct query; all other device queries use DA1 as a sentinel.
      const outcome = spec.direct
        ? await ctx.queryOutcome(spec.query, responsePattern)
        : await ctx.queryWithSentinelOutcome(spec.query, responsePattern)
      const initial = deviceOutcomeResult(spec, outcome)
      if (
        spec.id === "device.tertiary-da" &&
        initial.observation?.outcome === "inconclusive" &&
        da1OnlyPrefix(outcome.raw) !== null
      ) {
        // #34529 Piece 46 Step 3: Terminal.app 2.15 ignores '=' in CSI = c and replies with DA1, producing two
        // identical DA1 frames against the DA1 sentinel. Prove with a non-DA1 fence (DSR 5n) before and after
        // that CSI = c itself emits the single DA1 frame with no stray bytes in the pipe.
        const dsrPattern = /\x1b\[[03]n/
        const pre = await ctx.queryOutcome("\x1b[5n", dsrPattern)
        if (/^\x1b\[[03]n$/.test(pre.raw)) {
          const check = await ctx.queryOutcome("\x1b[=c\x1b[5n", dsrPattern)
          const da1Reply = /^(\x1b\[\?[0-9;]+c)\x1b\[[03]n$/.exec(check.raw)?.[1]
          if (da1Reply) {
            const post = await ctx.queryOutcome("\x1b[5n", dsrPattern)
            if (/^\x1b\[[03]n$/.test(post.raw)) {
              const note =
                "CSI = c answered with primary device attributes (DA1) instead of a DECRPTUI frame, verified against a clean DSR 5n fence."
              return decidedOn(
                { read: { initial: outcome, pre, check, post } },
                {
                  pass: false,
                  response: check.raw,
                  note,
                  observation: { outcome: "unsupported", assertionType: "query_reply", note },
                  assertions: [
                    {
                      assertionType: "query_reply",
                      kind: "negative",
                      expected: spec.expected,
                      observed: da1Reply,
                    },
                  ],
                },
              )
            }
          }
        }
      }
      return initial
    },
    "query_reply",
  )
  return {
    ...definition,
    termWrites: "query",
    libAssertionType: "query_reply",
    ...(hostPixels && {
      libHostRecipes: [{ recipe: "text-area-size" as const, query: spec.query, missing: ["pixel-geometry" as const] }],
    }),
  }
}

/**
 * Follow-up names for XTGETXRES when `saveLines` answers status 0 ("not set") (#34529 Piece 65).
 * Verified in xterm 414 (`charproc.c` / `misc.c` / `xterm.h`): `saveLines` (XtRInt), `background`
 * (Tres/XtRString), `foreground` (Tres/XtRString), `cursorColor` (Tres/XtRString), and `scrollBar`
 * (Bres/XtRBoolean) all return non-NULL values from `vt100ResourceToString`, plus one made-up name
 * that must answer status 0.
 */
const XTGETXRES_FOLLOWUP_RESOURCES = [
  { name: "background", real: true },
  { name: "foreground", real: true },
  { name: "cursorColor", real: true },
  { name: "scrollBar", real: true },
  { name: "terminfoNoSuchXres", real: false },
] as const

function asciiToHex(text: string): string {
  return Array.from(text, (ch) => ch.charCodeAt(0).toString(16).padStart(2, "0")).join("")
}

/** True only when `raw` holds `frame` at index 0 followed by nothing or a single exact DA1 sentinel. */
function exactXtgetxresReply(raw: string, frame: string): boolean {
  if (!raw.startsWith(frame)) return false
  const rest = raw.slice(frame.length)
  if (rest === "") return true
  const fence = sentinelAnswer(rest)
  return fence !== null && fence.start === 0 && fence.end === rest.length
}

/**
 * XTGETXRES's positive control (#39012, @cpo/term 2026-11-27) and all-not-set negative (#34529 Piece 65, Piece 126):
 * Both libraries and live terminals ask `saveLines` first (keeping 1-query Yes for xterm and 1-query fenced-silence No
 * for programs that ignore DCS + Q). When `saveLines` returns a clean well-formed status-0 "not set", the run asks four
 * more names xterm 414 answers (`background`, `foreground`, `cursorColor`, `scrollBar`) plus one made-up name,
 * requiring a cursor position reply (`CSI 6 n`) after each of the six questions. Any real name answering status 1 with
 * a well-formed value grades Yes; all six answering clean status 0 with a cursor position reply after each grades No; any
 * missing answer, malformed reply, missing cursor position, or value for the made-up name stays Open.
 */
function xtgetxresProbe(saveLines: DeviceReply): ProbeDefinition {
  const base = deviceQuery(saveLines)
  const decided = (result: ProbeCallbackResult): boolean =>
    result.observation?.outcome === "supported" || result.observation?.outcome === "unsupported"
  const saveLinesPattern = answerPattern(saveLines)
  const cprPattern = /\x1b\[(\d+);(\d+)R/
  const libQueryOutcome = (ctx: LibProbeSource, query: string, pattern: RegExp): TerminalQueryOutcome => {
    if (ctx.queryWithSentinelOutcome) return ctx.queryWithSentinelOutcome(query, pattern)
    const raw = ctx.feedCapture(query)
    const match = raw.match(pattern)
    return { reason: match ? "reply" : "sentinel", raw, rawBase64: "", match }
  }
  const libQueryCursorPosition = (ctx: LibProbeSource): { row: number; col: number } | null => {
    const raw = ctx.queryWithSentinelOutcome
      ? ctx.queryWithSentinelOutcome("\x1b[6n", cprPattern).raw
      : ctx.feedCapture("\x1b[6n")
    const match = cprPattern.exec(raw)
    return match ? { row: Number(match[1]), col: Number(match[2]) } : null
  }
  return {
    ...base,
    lib: (ctx) => {
      const firstOutcome = libQueryOutcome(ctx, saveLines.query, saveLinesPattern)
      const firstResult = deviceOutcomeResult(saveLines, firstOutcome)
      if (decided(firstResult)) return firstResult
      const firstFrame = replyFrame(firstOutcome)
      const cleanFirstNotSet =
        firstFrame !== null &&
        saveLines.refusal?.test(firstFrame) === true &&
        exactXtgetxresReply(firstOutcome.raw, firstFrame)
      if (!cleanFirstNotSet) return firstResult

      const firstPos = libQueryCursorPosition(ctx)
      const readings: Array<{
        name: string
        query: string
        status: "not-set" | "value" | "open"
        frame: string | null
        raw: string
        position: { row: number; col: number } | null
      }> = [
        {
          name: "saveLines",
          query: saveLines.query,
          status: "not-set",
          frame: firstFrame,
          raw: firstOutcome.raw,
          position: firstPos,
        },
      ]
      if (!firstPos) {
        return notTestedResult("XTGETXRES answered not set for saveLines, but no cursor position reply arrived after it", {
          queries: readings,
        })
      }
      const rawOutcomes: TerminalQueryOutcome[] = [firstOutcome]
      const positions: Array<{ row: number; col: number }> = [firstPos]

      for (const { name, real } of XTGETXRES_FOLLOWUP_RESOURCES) {
        const hex = asciiToHex(name)
        const query = `\x1bP+Q${hex}\x1b\\`
        const valid = new RegExp(`\\x1bP1\\+R${hex}=(?:[0-9a-f]{2})+\\x1b\\\\`, "i")
        const refusal = new RegExp(`\\x1bP0\\+R${hex}\\x1b\\\\`, "i")
        const pattern = new RegExp(`${valid.source}|${refusal.source}`, "i")
        const outcome = libQueryOutcome(ctx, query, pattern)
        const pos = libQueryCursorPosition(ctx)
        const frame = replyFrame(outcome)
        const clean = frame !== null && exactXtgetxresReply(outcome.raw, frame)

        if (clean && valid.test(frame)) {
          readings.push({ name, query, status: "value", frame, raw: outcome.raw, position: pos })
          if (!real) {
            const detail = `XTGETXRES returned a status-1 value for the made-up resource name ${name}`
            return {
              pass: false,
              response: JSON.stringify({ queries: readings }),
              tests: [{ id: "criterion", status: "probe-invalid", reason: detail }],
              observation: { outcome: "inconclusive", reason: "invalid-reply", assertionType: "query_reply", note: detail },
            }
          }
          return decidedOn(
            { read: outcome },
            {
              pass: true,
              response: JSON.stringify({ queries: readings }),
              observation: { outcome: "supported", assertionType: "query_reply" },
              assertions: [
                {
                  assertionType: "query_reply",
                  kind: "positive",
                  expected: `XTGETXRES returns a complete status-1 ${name} resource value`,
                  observed: frame,
                },
              ],
            },
          )
        }

        if (clean && refusal.test(frame)) {
          readings.push({ name, query, status: "not-set", frame, raw: outcome.raw, position: pos })
          if (!pos) {
            return notTestedResult(
              `XTGETXRES answered not set for ${name}, but no cursor position reply arrived after it`,
              { queries: readings },
            )
          }
          rawOutcomes.push(outcome)
          positions.push(pos)
          continue
        }

        readings.push({ name, query, status: "open", frame, raw: outcome.raw, position: pos })
        const malformed = /\x1bP[01]\+R/i.test(outcome.raw)
        if (malformed) {
          const detail = `invalid-reply; expected a well-formed XTGETXRES reply for ${name}`
          return {
            pass: false,
            response: JSON.stringify({ queries: readings }),
            tests: [{ id: "criterion", status: "probe-invalid", reason: detail }],
            observation: { outcome: "inconclusive", reason: "invalid-reply", assertionType: "query_reply", note: detail },
          }
        }
        return notTestedResult(
          `XTGETXRES answered not set for saveLines, but gave no well-formed reply for ${name}`,
          { queries: readings },
        )
      }

      const note = "The library answers the question, but says for every name that it isn't set."
      return decidedOn(
        { read: { outcomes: rawOutcomes, positions } },
        {
          pass: false,
          response: JSON.stringify({ queries: readings }),
          note,
          observation: { outcome: "unsupported", assertionType: "query_reply", note },
          assertions: [
            {
              assertionType: "query_reply",
              kind: "negative",
              expected:
                "XTGETXRES returns a complete status-1 value for at least one of saveLines, background, foreground, cursorColor, or scrollBar",
              observed: JSON.stringify(readings.map(({ name, frame, position }) => ({ name, frame, position }))),
            },
          ],
        },
      )
    },
    term: async (ctx) => {
      const firstOutcome = await ctx.queryWithSentinelOutcome(saveLines.query, saveLinesPattern)
      const firstResult = deviceOutcomeResult(saveLines, firstOutcome)
      if (decided(firstResult)) return firstResult
      const firstFrame = replyFrame(firstOutcome)
      const cleanFirstNotSet =
        firstFrame !== null &&
        saveLines.refusal?.test(firstFrame) === true &&
        exactXtgetxresReply(firstOutcome.raw, firstFrame)
      if (!cleanFirstNotSet) return firstResult

      const firstPos = await ctx.queryCursorPosition()
      const readings: Array<{
        name: string
        query: string
        status: "not-set" | "value" | "open"
        frame: string | null
        raw: string
        position: { row: number; col: number } | null
      }> = [
        {
          name: "saveLines",
          query: saveLines.query,
          status: "not-set",
          frame: firstFrame,
          raw: firstOutcome.raw,
          position: firstPos,
        },
      ]
      if (!firstPos) {
        return notTestedResult("XTGETXRES answered not set for saveLines, but no cursor position reply arrived after it", {
          queries: readings,
        })
      }
      const rawOutcomes: TerminalQueryOutcome[] = [firstOutcome]
      const positions: Array<{ row: number; col: number }> = [firstPos]

      for (const { name, real } of XTGETXRES_FOLLOWUP_RESOURCES) {
        const hex = asciiToHex(name)
        const query = `\x1bP+Q${hex}\x1b\\`
        const valid = new RegExp(`\\x1bP1\\+R${hex}=(?:[0-9a-f]{2})+\\x1b\\\\`, "i")
        const refusal = new RegExp(`\\x1bP0\\+R${hex}\\x1b\\\\`, "i")
        const pattern = new RegExp(`${valid.source}|${refusal.source}`, "i")
        const outcome = await ctx.queryWithSentinelOutcome(query, pattern)
        const pos = await ctx.queryCursorPosition()
        const frame = replyFrame(outcome)
        const clean = frame !== null && exactXtgetxresReply(outcome.raw, frame)

        if (clean && valid.test(frame)) {
          readings.push({ name, query, status: "value", frame, raw: outcome.raw, position: pos })
          if (!real) {
            const detail = `XTGETXRES returned a status-1 value for the made-up resource name ${name}`
            return {
              pass: false,
              response: JSON.stringify({ queries: readings }),
              tests: [{ id: "criterion", status: "probe-invalid", reason: detail }],
              observation: { outcome: "inconclusive", reason: "invalid-reply", assertionType: "query_reply", note: detail },
            }
          }
          return decidedOn(
            { read: outcome },
            {
              pass: true,
              response: JSON.stringify({ queries: readings }),
              observation: { outcome: "supported", assertionType: "query_reply" },
              assertions: [
                {
                  assertionType: "query_reply",
                  kind: "positive",
                  expected: `XTGETXRES returns a complete status-1 ${name} resource value`,
                  observed: frame,
                },
              ],
            },
          )
        }

        if (clean && refusal.test(frame)) {
          readings.push({ name, query, status: "not-set", frame, raw: outcome.raw, position: pos })
          if (!pos) {
            return notTestedResult(
              `XTGETXRES answered not set for ${name}, but no cursor position reply arrived after it`,
              { queries: readings },
            )
          }
          rawOutcomes.push(outcome)
          positions.push(pos)
          continue
        }

        readings.push({ name, query, status: "open", frame, raw: outcome.raw, position: pos })
        const malformed = /\x1bP[01]\+R/i.test(outcome.raw)
        if (malformed) {
          const detail = `invalid-reply; expected a well-formed XTGETXRES reply for ${name}`
          return {
            pass: false,
            response: JSON.stringify({ queries: readings }),
            tests: [{ id: "criterion", status: "probe-invalid", reason: detail }],
            observation: { outcome: "inconclusive", reason: "invalid-reply", assertionType: "query_reply", note: detail },
          }
        }
        return notTestedResult(
          `XTGETXRES answered not set for saveLines, but gave no well-formed reply for ${name}`,
          { queries: readings },
        )
      }

      const note =
        ctx.backendName === "iterm2"
          ? "iTerm2 answers the question, but says for every name that it isn't set."
          : "The terminal answers the question, but says for every name that it isn't set."
      return decidedOn(
        { read: { outcomes: rawOutcomes, positions } },
        {
          pass: false,
          response: JSON.stringify({ queries: readings }),
          note,
          observation: { outcome: "unsupported", assertionType: "query_reply", note },
          assertions: [
            {
              assertionType: "query_reply",
              kind: "negative",
              expected:
                "XTGETXRES returns a complete status-1 value for at least one of saveLines, background, foreground, cursorColor, or scrollBar",
              observed: JSON.stringify(readings.map(({ name, frame, position }) => ({ name, frame, position }))),
            },
          ],
        },
      )
    },
  }
}

function deviceQueryFallback(
  base: ProbeDefinition,
  alternate: ProbeDefinition,
  done: (first: ProbeCallbackResult) => boolean,
  combined: (first: ProbeCallbackResult, second: ProbeCallbackResult) => ProbeCallbackResult,
): ProbeDefinition {
  const { lib: baseLib, term: baseTerm } = base
  const { lib: alternateLib, term: alternateTerm } = alternate
  if (!baseLib || !baseTerm || !alternateLib || !alternateTerm) {
    throw new Error(`${base.id} needs both library and live callbacks for each query`)
  }
  return {
    ...base,
    lib: (ctx) => {
      const first = baseLib(ctx)
      return done(first) ? first : combined(first, alternateLib(ctx))
    },
    term: async (ctx) => {
      const first = await baseTerm(ctx)
      return done(first) ? first : combined(first, await alternateTerm(ctx))
    },
  }
}

/**
 * The size in characters is compared with a size the terminal did not write itself (#44175 row 5): any two positive
 * numbers used to pass. An app or multiplexer is compared with the size the system gives its device, which the
 * collector reads without writing, so the question stays ask-only. A library is compared with its own grid: the
 * width and the screen rows the backend reports.
 */
function textAreaSizeProbe(): ProbeDefinition {
  const query = "\x1b[18t"
  const base = deviceQuery({
    id: "device.xtwinops-18",
    query,
    valid: /\x1b\[8;[1-9][0-9]*;[1-9][0-9]*t/,
    malformed: /\x1b\[8;/,
    expected: "CSI 18 t returns a complete CSI 8;positive-rows;positive-columns t frame",
  })
  const { lib, term } = base
  if (!lib || !term) throw new Error(`${base.id} needs both library and live callbacks`)
  type Size = { rows: number; cols: number }
  const words = (size: Size) => `${size.rows} rows by ${size.cols} columns`
  const compared = (result: ProbeCallbackResult, actual: Size | undefined, source: string): ProbeCallbackResult => {
    const frame = result.assertions?.[0]?.observed
    const reply = typeof frame === "string" ? /^\x1b\[8;(\d+);(\d+)t$/.exec(frame) : null
    if (result.observation?.outcome !== "supported" || !reply) return result
    if (!actual) {
      const upper = source.charAt(0).toUpperCase() + source.slice(1)
      return notTestedResult(`${upper} was not read, so the numbers in the reply were not checked`, {
        query,
        raw: result.response,
      })
    }
    const said = { rows: Number(reply[1]), cols: Number(reply[2]) }
    const expected = `CSI 18 t reports ${source}, ${words(actual)}`
    if (said.rows === actual.rows && said.cols === actual.cols) {
      return {
        ...result,
        assertions: [{ assertionType: "query_reply", kind: "positive", expected, observed: reply[0] }],
      }
    }
    const note = `The reply says ${words(said)}; ${source} is ${words(actual)}`
    return {
      pass: false,
      ...(result.response !== undefined && { response: result.response }),
      note,
      observation: { outcome: "unsupported", assertionType: "query_reply", note },
      assertions: [{ assertionType: "query_reply", kind: "negative", expected, observed: reply[0] }],
    }
  }
  return {
    ...base,
    lib: (ctx) => {
      const result = lib(ctx)
      if (result.observation?.outcome !== "supported") return result
      return compared(result, { rows: ctx.getScrollback().screenLines, cols: ctx.cols }, "the library's own grid")
    },
    term: async (ctx) => {
      const result = await term(ctx)
      if (result.observation?.outcome !== "supported") return result
      return compared(result, await ctx.readSystemSize?.(), "the size the system gives this terminal")
    },
  }
}

/**
 * DECRPM asks a second mode before silence means "no" (#44175). Zellij 0.46.0 reports modes 2026, 2027 and 2031 and
 * drops a request for any other mode without a reply, so silence on mode 7 alone read Unsupported for a terminal
 * that does send mode reports. Mode 2026 is asked only after a fenced silence on mode 7; a terminal that answers
 * mode 7, with a state or with "unknown", keeps its one-query evidence.
 */
function decrpmProbe(): ProbeDefinition {
  const autoWrap = deviceQuery({
    id: "device.decrpm",
    query: "\x1b[?7$p",
    valid: /\x1b\[\?7;[1-4]\$y/,
    refusal: /\x1b\[\?7;0\$y/,
    malformed: /\x1b\[\?[0-9]+;[0-9]*\$y|\x1b\[\?7(?:;|\$)/,
    expected: "complete DECRPM for DECAWM mode 7 with recognized state 1–4",
  })
  const synchronizedOutput = deviceQuery({
    id: autoWrap.id,
    query: "\x1b[?2026$p",
    valid: /\x1b\[\?2026;[1-4]\$y/,
    refusal: /\x1b\[\?2026;0\$y/,
    malformed: /\x1b\[\?[0-9]+;[0-9]*\$y|\x1b\[\?2026(?:;|\$)/,
    expected: "complete DECRPM for synchronized output mode 2026 with recognized state 1–4",
  })
  const silent = (result: ProbeCallbackResult) => isFencedSilence(result.observation)
  const answered = (first: ProbeCallbackResult) => !silent(first)
  return deviceQueryFallback(autoWrap, synchronizedOutput, answered, (first, second) => {
    const response = JSON.stringify([first.response, second.response])
    if (second.observation?.outcome === "supported") {
      const note = ["Mode 7 got no reply; mode 2026 was reported", second.note]
        .filter((part): part is string => part !== undefined)
        .join("; ")
      return { ...second, response, note, observation: { ...second.observation, note } }
    }
    // Anything but silence on mode 2026 too leaves the question open; silence on mode 7 alone never decides.
    if (!silent(second)) return { ...second, response }
    const observed = `mode 7: ${String(first.assertions?.[0]?.observed)}; mode 2026: ${String(second.assertions?.[0]?.observed)}`
    return fencedSilenceResult(
      response,
      observed,
      "a complete DECRPM reply to the request for mode 7 or for mode 2026",
      observed,
    )
  })
}

function xtgettcapProbe(): ProbeDefinition {
  const terminalName = deviceQuery({
    id: "device.xtgettcap",
    query: "\x1bP+q544e\x1b\\",
    valid: /\x1bP1\+r544e=(?:[0-9a-f]{2})+\x1b\\/i,
    refusal: /\x1bP0\+r\x1b\\/,
    malformed: /\x1bP[01]\+r/,
    expected: "complete XTGETTCAP status 1 for TN with even-length hex value and ST",
  })
  const colors = deviceQuery({
    id: terminalName.id,
    query: "\x1bP+q436f\x1b\\",
    valid: /\x1bP1\+r436f=(?:3[0-9])+\x1b\\/i,
    refusal: /\x1bP0\+r\x1b\\/,
    malformed: /\x1bP[01]\+r/,
    expected: "complete XTGETTCAP status 1 for Co with a hex-encoded decimal color count and ST",
  })
  // Zellij 0.46.1 answers for this one name and refuses every other.
  const clipboard = deviceQuery({
    id: terminalName.id,
    query: "\x1bP+q4d73\x1b\\",
    valid: /\x1bP1\+r4d73=(?:[0-9a-f]{2})+\x1b\\/i,
    refusal: /\x1bP0\+r\x1b\\/,
    malformed: /\x1bP[01]\+r/,
    expected: "complete XTGETTCAP status 1 for Ms with even-length hex value and ST",
    note: () => "It answers for Ms (clipboard) and refuses TN (name) and Co (number of colors).",
  })
  const supported = (result: ProbeCallbackResult) => result.observation?.outcome === "supported"
  const replies = (result: ProbeCallbackResult) => JSON.parse(String(result.response)) as string[]
  const bothRefused = (result: ProbeCallbackResult) =>
    !supported(result) && replies(result).every((raw) => /\x1bP0\+r\x1b\\/.test(raw))
  const nameOrColors = deviceQueryFallback(terminalName, colors, supported, (first, second) => {
    const firstInvalid = first.tests?.some(({ status }) => status === "probe-invalid") === true
    // A refused name is an answer. Silence on Co cannot turn it into silence on XTGETTCAP.
    const refusedThenSilent =
      first.observation?.reason === "insufficient-evidence" && isFencedSilence(second.observation)
    const useSecond =
      supported(second) || (!firstInvalid && !refusedThenSilent && second.observation?.outcome !== "unsupported")
    return { ...(useSecond ? second : first), response: JSON.stringify([first.response, second.response]) }
  })
  return deviceQueryFallback(
    nameOrColors,
    clipboard,
    (result) => !bothRefused(result),
    (first, third) => ({
      ...(supported(third) ? third : first),
      response: JSON.stringify([...replies(first), third.response]),
    }),
  )
}

const DECRQSS_SGR: DeviceReply = {
  id: "device.decrqss",
  query: "\x1bP$qm\x1b\\",
  valid: /\x1bP1\$r[0-9:;]*m\x1b\\/,
  refusal: /\x1bP0\$r\x1b\\/,
  malformed: /\x1bP[01]\$r/,
  expected: "complete DECRQSS status 1 SGR parameters ending m and ST",
}

const DECRQSS_DECSTBM: DeviceReply = {
  id: "device.decrqss",
  query: "\x1bP$qr\x1b\\",
  valid: /\x1bP1\$r[0-9]+;[0-9]+r\x1b\\/,
  refusal: /\x1bP0\$r\x1b\\/,
  malformed: /\x1bP[01]\$r/,
  expected: "complete DECRQSS status 1 DECSTBM margins ending r and ST",
}

const DECRQSS_DECSCL: DeviceReply = {
  id: "device.decrqss",
  query: '\x1bP$q"p\x1b\\',
  valid: /\x1bP1\$r[0-9]+;[0-9]+"p\x1b\\/,
  refusal: /\x1bP0\$r\x1b\\/,
  malformed: /\x1bP[01]\$r/,
  expected: 'complete DECRQSS status 1 DECSCL conformance parameters ending "p and ST',
}

// 32569: tmux refuses SGR, DECSTBM and DECSCL and answers only SP q. Its input.c replies `1$r q%d q`, an extra ` q`
// before the style, so take the status and the ending, not a strict digit form (@cto third-table ruling 2026-11-06).
const DECRQSS_DECSCUSR: DeviceReply = {
  id: "device.decrqss",
  query: DECRQSS_DECSCUSR_QUERY,
  valid: /\x1bP1\$r[^\x1b]* q\x1b\\/,
  refusal: /\x1bP0\$r\x1b\\/,
  malformed: /\x1bP[01]\$r/,
  expected: "complete DECRQSS status 1 DECSCUSR reply ending SP q and ST",
}

function titleStackHeadless(ctx: LibProbeSource, expected: string): ProbeCallbackResult {
  const before = ctx.getTitle()
  const saved = before === "pushed-title" ? "other-pushed-title" : "pushed-title"
  const set = (title: string) => ctx.feed(`\x1b]2;${title}\x07`)
  let pushed = false
  try {
    // #32323: both IDs grade the joint round trip; the second fixture excludes a stale saved title.
    const fixture = (originalTitle: string, changedTitle: string) => {
      set(saved)
      set(originalTitle)
      const original = ctx.getTitle()
      ctx.feed("\x1b[22;0t")
      pushed = true
      set(changedTitle)
      const changed = ctx.getTitle()
      pushed = false
      ctx.feed("\x1b[23;0t")
      return { original, changed, restored: ctx.getTitle() }
    }
    const popFixture = fixture(saved, "new-title")
    const pushFixture = fixture("new-title", "next-title")
    const state = { before, popFixture, pushFixture }
    if (
      popFixture.original !== saved ||
      popFixture.changed !== "new-title" ||
      pushFixture.original !== "new-title" ||
      pushFixture.changed !== "next-title"
    ) {
      const note =
        "Open: this test first sets a window title, then tests whether the command under test changes it. We could not read the first title back"
      return reviewResult(HEADLESS_OBSERVABLE_REVIEW, `${note}, so this run cannot decide it`, note, state)
    }
    const pass = popFixture.restored === saved && pushFixture.restored === "new-title"
    return stackStateResult({ pass, ...(!pass && { note: "push/pop round trip does not restore" }) }, expected, state)
  } finally {
    try {
      if (pushed) ctx.feed("\x1b[23;0t")
    } finally {
      set(before)
    }
  }
}

/** OSC 1 with an empty name clears the icon title; the separator is required, or the terminal drops it. */
const CLEAR_ICON_TITLE = "\x1b]1;\x07"

/** Both App IDs measure the same two joint fixtures, through the owned title surface. */
async function titleStackApp(ctx: TermProbeSource): Promise<ProbeCallbackResult> {
  const read = ctx.readTitle
  if (!read) {
    const note = "No owned title reader is installed for this run"
    return {
      ...notTestedResult(note, {}),
      tests: [
        {
          id: "criterion",
          status: "probe-todo",
          reason: ctx.captureGeometryRefusal ? `Pixel capture unavailable: ${ctx.captureGeometryRefusal}` : note,
        },
      ],
    }
  }
  const initial = await readOwnedTitleOrUnavailable(read)
  if (!initial.ok) return initial.result
  const before = initial.title
  const saved = before === "pushed-title" ? "other-pushed-title" : "pushed-title"
  const set = (title: string) => ctx.write(`\x1b]2;${title}\x07`)
  // The fixture sets its own start state instead of depending on probe order: an icon title left by
  // an earlier probe would be shown in place of every OSC 2 control (#33035, @cto e9641d54).
  ctx.write(CLEAR_ICON_TITLE)
  let pushed = false
  const state: Record<string, unknown> = { before }
  let result: ProbeCallbackResult | undefined
  let failure: unknown
  // #34932: the terminal applies each title asynchronously, so every read after a write settles past what the
  // surface showed before it (WezTerm 13:06Z read the previous "test-title" as the first control). Each kind of write
  // that never arrives costs one bounded budget, and later writes of that kind then read once: a restore that never
  // comes (no title stack), and a plain OSC 2 set the reader never shows (Screen's own-title reader, @dev/fixer
  // f4aa844d: four full budgets ran past the test's 5 s). The two are separate: a stackless terminal still shows sets.
  let shown = before
  let restoreBudget: number | undefined
  let setBudget: number | undefined
  const settleRestore = async (written: string) => {
    const settled = await settledTitle(read, written, [shown], restoreBudget)
    if (settled.value !== written) restoreBudget = 0
    return settled.value
  }
  const settleSet = async (written: string, previous: readonly string[]) => {
    const settled = await settledTitle(read, written, previous, setBudget)
    if (settled.value !== written) setBudget = 0
    return settled.value
  }
  try {
    const fixture = async (originalTitle: string, changedTitle: string) => {
      set(saved)
      set(originalTitle)
      const original = await settleSet(originalTitle, [shown, saved])
      pushed = true
      ctx.write("\x1b[22;0t")
      set(changedTitle)
      const changed = await settleSet(changedTitle, [original])
      shown = changed
      ctx.write("\x1b[23;0t")
      pushed = false
      const restored = await settleRestore(original)
      shown = restored
      return { original, changed, restored }
    }
    const popFixture = await fixture(saved, "new-title")
    state.popFixture = popFixture
    const pushFixture = await fixture("new-title", "next-title")
    state.pushFixture = pushFixture
    const controlled =
      popFixture.original === saved &&
      popFixture.changed === "new-title" &&
      pushFixture.original === "new-title" &&
      pushFixture.changed === "next-title"
    result = controlled
      ? stackStateResult(
          { pass: popFixture.restored === saved && pushFixture.restored === "new-title" },
          "XTWINOPS 22/23 restores both controlled pushed titles",
          state,
        )
      : { ...replyFailure("Owned title reader failed the OSC 2 controls"), response: JSON.stringify(state) }
    if (!controlled) result.criterionBranch = "app-title-control"
  } catch (error) {
    failure = error
    throw error
  } finally {
    try {
      if (pushed) ctx.write("\x1b[23;0t")
    } finally {
      set(before)
      // The cleanup is a plain OSC 2 write, not a 23t pop: a stackless terminal still applies it, so it takes the set
      // budget and never inherits a zero restore budget (@dev/4 review of slice 1).
      state.restored = await settleSet(before, [shown])
      if (state.restored !== before) {
        // A cleanup failure is recorded on the reading, or on the error already propagating, never in place of
        // either. `result` is undefined here only because the try threw; a plain return added inside that try
        // would leave neither, so this branch names that invariant instead of assuming it.
        const cleanup = `Owned title restoration mismatch: ${JSON.stringify(state)}`
        if (result) result = titleResetUnseen(result, cleanup, state)
        else if (failure !== undefined) throw withCleanupDetail(failure, cleanup)
        else throw withCleanupDetail(new Error("cleanup ran with neither a reading nor a propagating failure"), cleanup)
      }
    }
  }
  return { ...callbackReading(result), response: JSON.stringify(state) }
}

function refusedFrame(spec: DeviceReply, matchedFrame: string | null): boolean {
  return Boolean(matchedFrame && spec.refusal?.exec(matchedFrame)?.[0])
}

/** An earlier selector refusal proves DECRQSS speaks; later silence is never a facility-wide F1 negative. */
function decrqssAfterRefusal(
  spec: DeviceReply,
  second: TerminalQueryOutcome,
  refused: string,
  retainedRefusals = "",
): ProbeCallbackResult {
  const setting = spec === DECRQSS_DECSTBM ? "DECSTBM" : spec === DECRQSS_DECSCL ? "DECSCL" : "DECSCUSR"
  if (second.raw.length === 0) {
    return {
      ...replyFailure(`${refused}; ${setting} unanswered; DECRQSS facility still speaks; expected ${spec.expected}`),
      response: second.raw,
    }
  }
  const secondFrame = replyFrame(second)
  const graded = deviceReplyResult(spec, second.raw, secondFrame, second.reason, second.sentinel)
  if (graded.observation?.outcome === "supported") {
    const note = [refused, graded.observation.note].filter(Boolean).join("; ")
    return {
      pass: true,
      response: retainedRefusals + second.raw,
      note,
      observation: { ...graded.observation, note },
      assertions: graded.assertions,
    }
  }
  const refusal = secondFrame ? spec.refusal?.exec(secondFrame)?.[0] : undefined
  if (secondFrame && refusal) {
    const da1At = sentinelAnswer(second.raw)?.start ?? -1
    const afterDa1 = da1At !== -1 && second.raw.indexOf(secondFrame) > da1At
    const late = Boolean(second.sentinel) && afterDa1
    const note = [`${refused}; ${setting} refused`, late ? REPLY_AFTER_SENTINEL_NOTE : undefined]
      .filter((part): part is string => part !== undefined)
      .join("; ")
    // 32569: DECSCUSR is the last selector, so four refusals are the facility's own answer: Unsupported, retaining
    // all four. F1 (27832): a frame after DA1 decides only with the measured order.
    if (spec === DECRQSS_DECSCUSR && (late || !afterDa1)) {
      return {
        pass: false,
        response: retainedRefusals + second.raw,
        note,
        observation: { outcome: "unsupported", assertionType: "query_reply", note },
        assertions: [
          { assertionType: "query_reply" as const, kind: "negative", expected: spec.expected, observed: refusal },
        ],
      }
    }
    return {
      pass: false,
      response: second.raw,
      observation: {
        outcome: "inconclusive",
        reason: "insufficient-evidence",
        assertionType: "query_reply",
        note,
      },
    }
  }
  const hasCompleteUnmatchedFrame = spec.valid.test(second.raw) || spec.refusal?.test(second.raw) === true
  const reason =
    !hasCompleteUnmatchedFrame && spec.malformed.test(second.raw)
      ? "invalid-reply"
      : second.reason === "timeout"
        ? "timeout"
        : "insufficient-evidence"
  return {
    pass: false,
    response: second.raw,
    observation: {
      outcome: "inconclusive",
      reason,
      assertionType: "query_reply",
      note: `${refused}; ${setting} unanswered; DECRQSS facility still speaks`,
    },
  }
}

function describeDeviceReply(result: ProbeCallbackResult, setting: string): ProbeCallbackResult {
  if (!result.observation || result.observation.outcome !== "supported") return result
  const note = [result.observation.note, setting].filter(Boolean).join("; ")
  return { ...result, note, observation: { ...result.observation, note } }
}

interface DecrqssStep {
  readonly set?: string
  readonly restore?: string
  readonly sequence: string
  readonly pattern: RegExp
}

function decrqssFacilityProbe(): ProbeDefinition {
  const sgrPattern = answerPattern(DECRQSS_SGR)
  const decstbmPattern = answerPattern(DECRQSS_DECSTBM)
  const decsclPattern = answerPattern(DECRQSS_DECSCL)
  const decscusrPattern = answerPattern(DECRQSS_DECSCUSR)

  // Shared byte-for-byte state machine for both library and live app runs: every mutating
  // query is paired with its restore sequence so the caller wraps it in try/finally.
  function* program(subject: "library" | "terminal"): Generator<DecrqssStep, ProbeCallbackResult, TerminalQueryOutcome> {
    const sgr = yield { set: "\x1b[0m\x1b[1m", restore: "\x1b[0m", sequence: DECRQSS_SGR.query, pattern: sgrPattern }
    const refused = refusedFrame(DECRQSS_SGR, replyFrame(sgr))
    let earlier = sgr.raw
    if (!refused) {
      const bold = deviceOutcomeResult(DECRQSS_SGR, sgr)
      if (bold.observation?.outcome !== "supported") return bold
      const plain = yield { sequence: DECRQSS_SGR.query, pattern: sgrPattern }
      earlier += plain.raw
      // Read complete SGR tokens so colour index 1 never counts as bold.
      const matches = (answer: TerminalQueryOutcome, on: boolean) => {
        const parameters = /^\x1bP1\$r([0-9:;]*)m\x1b\\$/.exec(replyFrame(answer) ?? "")?.[1]
        return (
          parameters !== undefined &&
          sgrReadbackResult(
            DECRQSS_SGR.id,
            on ? "\x1b[1m" : "\x1b[0m",
            // Kitty writes 0;22;1. Leading resets precede the setting, later ones cancel it.
            parameters.replace(/^(?:(?:0|22);)+/, "").split(";"),
            on ? { require: [1], forbid: [0, 22] } : { require: [], forbid: [1] },
          ).observation?.outcome === "supported"
        )
      }
      if (deviceOutcomeResult(DECRQSS_SGR, plain).pass && matches(sgr, true) && matches(plain, false)) {
        return describeDeviceReply({ ...bold, response: earlier }, "SGR reported bold and its reset")
      }
    }
    const style = refused ? "SGR refused" : "SGR did not track bold"
    const second = yield {
      set: "\x1b[3;6r",
      restore: "\x1b[r",
      sequence: DECRQSS_DECSTBM.query,
      pattern: decstbmPattern,
    }
    const marginsRefused = refusedFrame(DECRQSS_DECSTBM, replyFrame(second))
    if (!marginsRefused) {
      const margins = decrqssAfterRefusal(DECRQSS_DECSTBM, second, style, earlier)
      if (!margins.pass) return margins
      if (replyFrame(second) === "\x1bP1$r3;6r\x1b\\")
        return describeDeviceReply(margins, "DECSTBM reported rows 3 to 6")
    }
    const previous = style + (marginsRefused ? "; DECSTBM refused" : "; DECSTBM did not report rows 3 to 6")
    earlier += second.raw
    const third = yield { sequence: DECRQSS_DECSCL.query, pattern: decsclPattern }
    const levelRefused = refusedFrame(DECRQSS_DECSCL, replyFrame(third))
    let levelUnchangedAfterChange = false
    let levelRaw = third.raw
    if (!levelRefused) {
      const level = decrqssAfterRefusal(DECRQSS_DECSCL, third, previous, earlier)
      if (!level.pass) return level
      // #34529 Piece 80 point 2: try changing the conformance level (keeping 7-bit controls Pc=1) and restore it.
      const initialLevel = replyFrame(third)
      const parsedLevel = /^\x1bP1\$r([0-9]+);([0-9]+)"p\x1b\\$/.exec(initialLevel ?? "")
      if (parsedLevel) {
        const [, initialPl, initialPc] = parsedLevel
        const targetPl = initialPl === "62" ? "63" : "62"
        const changed = yield {
          set: `\x1b[${targetPl};1"p`,
          restore: `\x1b[${initialPl};${initialPc}"p`,
          sequence: DECRQSS_DECSCL.query,
          pattern: decsclPattern,
        }
        levelRaw += changed.raw
        const changedFrame = replyFrame(changed)
        if (changedFrame === `\x1bP1$r${targetPl};1"p\x1b\\` && changedFrame !== initialLevel) {
          const changedResult = decrqssAfterRefusal(DECRQSS_DECSCL, changed, previous, earlier + third.raw)
          if (changedResult.pass) return describeDeviceReply(changedResult, "DECSCL reported the changed level")
        }
        if (changedFrame === initialLevel && !refusedFrame(DECRQSS_DECSCL, changedFrame)) {
          levelUnchangedAfterChange = true
        }
      }
    }
    // A fixed DECSCL answer says nothing about a change. Try a setting we can change and restore.
    const prior =
      previous +
      (levelRefused
        ? "; DECSCL refused"
        : levelUnchangedAfterChange
          ? "; DECSCL stayed unchanged after a change attempt"
          : "; DECSCL answered without a change of level")
    const fourth = yield {
      set: "\x1b[6 q",
      restore: "\x1b[0 q",
      sequence: DECRQSS_DECSCUSR.query,
      pattern: decscusrPattern,
    }
    const cursor = decrqssAfterRefusal(DECRQSS_DECSCUSR, fourth, prior, earlier + levelRaw)
    // #34529 Piece 80 point 2: all three changeable settings (SGR, DECSTBM, DECSCUSR) explicitly refused with 0$r
    // AND the one answered setting (DECSCL) stayed the exact same text after a change attempt -> Unsupported (No).
    if (
      refused &&
      marginsRefused &&
      !levelRefused &&
      levelUnchangedAfterChange &&
      cursor.observation?.outcome === "unsupported"
    ) {
      const note = `The ${subject} answers that it can't report these settings. The only one it reports never changes.`
      return {
        pass: false,
        response: cursor.response,
        note,
        observation: { outcome: "unsupported", assertionType: "query_reply", note },
        assertions: cursor.assertions,
      }
    }
    // Only four explicit refusals (or three refusals plus a DECSCL constant proven unchanged above) refuse the facility.
    const staleCursor = cursor.pass && cursor.assertions?.[0]?.observed !== "\x1bP1$r6 q\x1b\\"
    if (
      staleCursor ||
      ((!refused || !marginsRefused || !levelRefused) && cursor.observation?.outcome === "unsupported")
    ) {
      return {
        pass: false,
        response: cursor.response,
        observation: {
          outcome: "inconclusive",
          reason: "insufficient-evidence",
          assertionType: "query_reply",
          note: staleCursor ? prior + "; DECSCUSR did not report the requested cursor style" : cursor.note,
        },
      }
    }
    return describeDeviceReply(cursor, "DECSCUSR reported the cursor style")
  }

  const definition = probe(
    "device.decrqss",
    (ctx) => {
      // A constant default is a well-formed reply even when the setting never follows a change.
      const query = (sequence: string, pattern: RegExp): TerminalQueryOutcome => {
        if (ctx.queryWithSentinelOutcome) return ctx.queryWithSentinelOutcome(sequence, pattern)
        const raw = ctx.feedCapture(sequence)
        const match = pattern.exec(raw)
        return { raw, rawBase64: Buffer.from(raw).toString("base64"), match, reason: match ? "reply" : "sentinel" }
      }
      const run = program("library")
      let step = run.next()
      while (!step.done) {
        const { set, restore, sequence, pattern } = step.value
        let answer: TerminalQueryOutcome
        if (set !== undefined) ctx.feed(set)
        try {
          answer = query(sequence, pattern)
        } finally {
          if (restore !== undefined) ctx.feed(restore)
        }
        step = run.next(answer)
      }
      return step.value
    },
    async (ctx) => {
      const run = program("terminal")
      let step = run.next()
      while (!step.done) {
        const { set, restore, sequence, pattern } = step.value
        let answer: TerminalQueryOutcome
        if (set !== undefined) ctx.write(set)
        try {
          answer = await ctx.queryWithSentinelOutcome(sequence, pattern)
        } finally {
          if (restore !== undefined) ctx.write(restore)
        }
        step = run.next(answer)
      }
      return step.value
    },
    "query_reply",
  )
  return { ...definition, libAssertionType: "query_reply" }
}

const iconLabelReply: DeviceReply = {
  id: "device.xtwinops-20",
  query: "\x1b[20t",
  valid: /\x1b\]Ltest-icon(?:\x07|\x1b\\)/,
  malformed: /\x1b\]L/,
  // A complete, terminated OSC L frame is a measured negative when its whole payload is not the
  // exact label; the payload class keeps the match on one frame so it cannot span a truncated starter.
  contradicts: /\x1b\]L[^\x07\x1b]*(?:\x07|\x1b\\)/,
  expected: "OSC 1 + CSI 20 t round trip returns the exact icon label",
}

const windowTitleReply: DeviceReply = {
  id: "device.xtwinops-21",
  query: "\x1b[21t",
  valid: /\x1b\]ltest-title(?:\x07|\x1b\\)/,
  malformed: /\x1b\]l/,
  contradicts: /\x1b\]l[^\x07\x1b]*(?:\x07|\x1b\\)/,
  expected: "CSI 21 t returns the exact window title set by OSC 2",
}

const deviceDefinitions: ProbeDefinition[] = [
  deviceQuery({
    id: "device.primary-da",
    query: "\x1b[c",
    // Kitty includes a trailing empty parameter: CSI ? 62 ; 52 ; c.
    valid: /\x1b\[\?[0-9]+(?:;[0-9]+)*;?c/,
    malformed: /\x1b\[\?/,
    expected: "complete DA1 CSI ? numeric attributes c",
    direct: true, // DA1 is also the normal sentinel; it must be queried directly.
  }),
  deviceQuery({
    id: "device.status-report",
    query: "\x1b[5n",
    valid: /\x1b\[(?:0|3)n/,
    malformed: /\x1b\[[0-9]*n/,
    expected: "complete DSR 5 status 0 (ready) or 3 (malfunction)",
    note: (frame) => (frame === "\x1b[3n" ? "Terminal reports malfunction" : undefined),
  }),
  deviceQuery({
    id: "device.secondary-da",
    query: "\x1b[>c",
    valid: /\x1b\[>[0-9]+;[0-9]+;[0-9]+c/,
    malformed: /\x1b\[>/,
    expected: "complete DA2 CSI > three numeric fields c",
  }),
  deviceQuery({
    id: "device.tertiary-da",
    query: "\x1b[=c",
    valid: /\x1bP!\|[0-9A-Fa-f]{8}\x1b\\/,
    malformed: /\x1bP!\|/,
    expected: "complete DECRPTUI DCS !| followed by four hexadecimal pairs and ST",
    da1PrefixReason: (frames) =>
      `DA3 expected a DECRPTUI frame; ${String(frames)} DA1-shaped frames were received, leaving unmatched output before the last DA1 fence`,
  }),
  decrqssFacilityProbe(),
  xtgettcapProbe(),
  decrpmProbe(),
  deviceQuery({
    id: "device.xtversion",
    query: "\x1b[>0q",
    valid: /\x1bP>\|[\x20-\x7e]+\x1b\\/,
    malformed: /\x1bP>\|/,
    expected: "complete XTVERSION DCS >| printable name/version ST",
  }),
  probe(
    "device.term-features",
    termFeaturesLibraryReview,
    async (ctx) => {
      if (!ctx.readTermFeatures) return notTestedResult("terminal child environment", {})
      const reading = await ctx.readTermFeatures()
      if (reading.status === "unavailable") return notTestedResult(reading.reason, {})
      if (reading.status === "invalid") {
        return {
          pass: false,
          note: reading.reason,
          tests: [{ id: "terminal-child-environment", status: "probe-invalid", reason: reading.reason }],
        }
      }
      // 32569: inside a mux the value may come from the outer terminal, and presence cannot be attributed without an
      // authenticated source, so it stays PROBE TODO naming the outer; absence with this run's marker seen is
      // Unsupported, as on a bare App (@cto third-table ruling 2026-11-06).
      if (reading.present && reading.mux) {
        return notTestedResult(
          `TERM_FEATURES present inside ${reading.mux}; it may come from the outer terminal, and presence cannot be attributed without an authenticated source`,
          { present: true, mux: reading.mux },
        )
      }
      const supported = reading.present
      const note = supported
        ? "TERM_FEATURES exported by this terminal child"
        : "TERM_FEATURES absent with this terminal child's same-run control"
      return {
        pass: supported,
        note,
        response: JSON.stringify(reading),
        observation: { outcome: supported ? "supported" : "unsupported", assertionType: "process_environment", note },
        assertions: [
          {
            assertionType: "process_environment",
            kind: supported ? "positive" : "negative",
            expected: "TERM_FEATURES exported by the terminal",
            observed: reading.present ? JSON.stringify(reading.value) : "absent",
            [DECIDED_ON]: { read: reading },
          },
        ],
      }
    },
    "process_environment",
  ),

  // DSR ?996 — color-scheme query: CSI ? 996 n → CSI ? 997 ; Ps n
  {
    ...probe(
      "device.dsr-996-color-scheme",
      (ctx) => {
        if (ctx.queryWithSentinelOutcome) {
          const silence = sentinelSilenceResult(
            ctx.queryWithSentinelOutcome("\x1b[?996n", /\x1b\[\?997;([12])n/),
            "DSR ?996 yields complete DSR ?997;1n or ?997;2n",
          )
          if (silence) return silence
        }
        const response = ctx.feedCapture("\x1b[?996n")
        const match = /\x1b\[\?997;([12])n/.exec(response)
        if (!match?.[0]) {
          return {
            pass: false,
            note: "No valid DSR ?997 color-scheme response",
            response,
            ...(response.length === 0
              ? replyFailure("no usable DSR ?997 color-scheme reply")
              : {
                  observation: {
                    outcome: "inconclusive",
                    assertionType: "query_reply",
                    reason: response.includes("\x1b[?997;") ? "invalid-reply" : "no-response",
                  },
                }),
          }
        }
        return {
          pass: true,
          note: match[1] === "1" ? "dark" : "light",
          response,
          observation: {
            outcome: "supported",
            assertionType: "query_reply",
            note: "Current scheme queried; unsolicited change events were not tested",
          },
          assertions: [
            {
              assertionType: "query_reply" as const,
              kind: "positive",
              expected: "DSR ?996 yields complete DSR ?997;1n or ?997;2n",
              observed: match[0],
            },
          ],
        }
      },
      async (ctx) => {
        const reply = await ctx.queryWithSentinelOutcome("\x1b[?996n", /\x1b\[\?997;([12])n/)
        const match = reply.match
        if (!match?.[0]) {
          const silent = sentinelNegativeResult(
            reply.raw,
            reply.sentinel,
            "DSR ?996 yields complete DSR ?997;1n or ?997;2n",
          )
          if (silent) return silent
          return {
            pass: false,
            note: "No valid DSR ?997 color-scheme response",
            response: reply.raw,
            ...(reply.raw.length === 0
              ? replyFailure("no usable DSR ?997 color-scheme reply")
              : {
                  observation: {
                    outcome: "inconclusive",
                    assertionType: "query_reply",
                    reason: reply.raw.includes("\x1b[?997;")
                      ? "invalid-reply"
                      : reply.reason === "timeout"
                        ? "timeout"
                        : "no-response",
                  },
                }),
          }
        }
        return {
          pass: true,
          note: match[1] === "1" ? "dark" : "light",
          response: match[0],
          observation: {
            outcome: "supported",
            assertionType: "query_reply",
            note: "Current scheme queried; unsolicited change events were not tested",
          },
          assertions: [
            {
              assertionType: "query_reply" as const,
              kind: "positive",
              expected: "DSR ?996 yields complete DSR ?997;1n or ?997;2n",
              observed: match[0],
            },
          ],
        }
      },
      "query_reply",
    ),
    termWrites: "query",

    libAssertionType: "query_reply",
  },

  // XTWINOPS 14 — report text-area size in pixels: CSI 14 t → CSI 4 ; H ; W t
  deviceQuery({
    id: "device.xtwinops-14",
    query: "\x1b[14t",
    valid: /\x1b\[4;[1-9][0-9]*;[1-9][0-9]*t/,
    malformed: /\x1b\[4;/,
    expected: "CSI 14 t reports text-area pixels as CSI 4;positive-height;positive-width t",
  }),

  // XTWINOPS 16 — report cell size in pixels: CSI 16 t → CSI 6 ; H ; W t
  deviceQuery({
    id: "device.xtwinops-16",
    query: "\x1b[16t",
    valid: /\x1b\[6;[1-9][0-9]*;[1-9][0-9]*t/,
    malformed: /\x1b\[6;/,
    expected: "CSI 16 t returns a complete CSI 6;positive-height;positive-width t frame",
  }),

  // XTWINOPS 18 — report text area size in chars: CSI 18 t → CSI 8 ; rows ; cols t
  textAreaSizeProbe(),

  // XTWINOPS 20 — report icon label: CSI 20 t → OSC L label ST
  // Set icon label via OSC 1, then query with CSI 20 t and verify response.
  {
    ...probe(
      "device.xtwinops-20",
      (ctx) => {
        ctx.feed("\x1b]1;test-icon\x07")
        if (ctx.queryWithSentinelOutcome) {
          return deviceOutcomeResult(
            iconLabelReply,
            ctx.queryWithSentinelOutcome(iconLabelReply.query, answerPattern(iconLabelReply)),
          )
        }
        const raw = ctx.feedCapture(iconLabelReply.query)
        return deviceReplyResult(iconLabelReply, raw, answerPattern(iconLabelReply).exec(raw)?.[0] ?? null, "sentinel")
      },
      async (ctx) => {
        ctx.write("\x1b]1;test-icon\x07")
        try {
          const reply = await ctx.queryWithSentinelOutcome(iconLabelReply.query, answerPattern(iconLabelReply))
          return deviceOutcomeResult(iconLabelReply, reply)
        } finally {
          // Clear what this probe set, so no later probe starts with an icon title: a terminal that
          // shows the icon title in preference to OSC 2 hid every later title control (#33035).
          ctx.write(CLEAR_ICON_TITLE)
        }
      },
    ),
    libAssertionType: "query_reply",
  },

  // XTWINOPS 21 — report window title: CSI 21 t → OSC l title ST
  // Set a known title via OSC 2, then query to verify it's reported back.
  {
    ...probe(
      "device.xtwinops-21",
      (ctx) => {
        ctx.feed("\x1b]2;test-title\x07")
        if (ctx.queryWithSentinelOutcome) {
          return deviceOutcomeResult(
            windowTitleReply,
            ctx.queryWithSentinelOutcome(windowTitleReply.query, answerPattern(windowTitleReply)),
          )
        }
        const raw = ctx.feedCapture(windowTitleReply.query)
        return deviceReplyResult(
          windowTitleReply,
          raw,
          answerPattern(windowTitleReply).exec(raw)?.[0] ?? null,
          "sentinel",
        )
      },
      async (ctx) => {
        // #44175 A9: Screen stores OSC 2 as its hardstatus, but CSI 21 t reports Screen's own window
        // title, which ESC k sets (5.0.0 ansi.c, case 21 / win->w_title). Screen stores and reports the ESC k
        // text byte for byte, so it carries no padding (a padded title read as Unsupported, @cpo/term d03f5adb).
        ctx.write(ctx.mux === "screen" ? "\x1bktest-title\x1b\\" : "\x1b]2;test-title\x07")
        const reply = await ctx.queryWithSentinelOutcome(windowTitleReply.query, answerPattern(windowTitleReply))
        return deviceOutcomeResult(windowTitleReply, reply)
      },
    ),
    libAssertionType: "query_reply",
  },

  // XTWINOPS 22 — push title/icon stack: CSI 22 ; 0 t
  // A successful push/pop round trip establishes both operations; failure cannot identify either
  // unless the loaded artifact's source is audited to implement neither operation (#31735, @cto 863bef67).
  {
    ...probe(
      "device.xtwinops-22",
      (ctx) => titleStackHeadless(ctx, "XTWINOPS 22/23 restores the pushed title after a controlled title change"),
      titleStackApp,
      "buffer_state",
    ),
    libAssertionType: "buffer_state",
  },

  // XTWINOPS 23 — pop title/icon stack: CSI 23 ; 0 t (no response, partial)
  {
    ...probe(
      "device.xtwinops-23",
      (ctx) => titleStackHeadless(ctx, "XTWINOPS 22/23 restores the pushed title after a controlled title change"),
      titleStackApp,
      "buffer_state",
    ),
    libAssertionType: "buffer_state",
  },

  // XTREPORTCOLORS — report palette-stack current entry and stored palette count.
  deviceQuery({
    id: "device.xtreportcolors",
    query: "\x1b[#R",
    // xterm's own reply carries a DEC-private `?` before the parameters (measured:
    // CSI ? 0 ; 1 # Q on xterm 411); kitty answers without it (CSI 0 ; 0 # Q).
    // The `?` is part of the reference implementation's reply, so the matcher accepts
    // it rather than grading xterm's own extension as an invalid reply.
    valid: /\x1b\[\??[0-9]+;[0-9]+#Q/,
    malformed: /\x1b\[\??[0-9;]*#|#Q/,
    expected: "CSI # R reports palette-stack entry and stored count as CSI [optional ?] entry;count # Q",
  }),

  // XTGETXRES — query xterm resource value: DCS + Q Pt ST → DCS response
  // Added in xterm; documented in patches 401/402 (2025).
  xtgetxresProbe({
    id: "device.xtgetxres",
    // "saveLines" is encoded as two hex digits per character, per XTGETXRES. It is an integer resource, and xterm
    // answers every integer resource with its %d value; a string resource such as termName is unset by default and
    // answers status 0, which graded xterm 411/412 Unsupported (#38772). The value is hex of decimal digits.
    query: "\x1bP+Q736176654c696e6573\x1b\\",
    valid: /\x1bP1\+R736176654c696e6573=(?:3[0-9])+\x1b\\/i,
    refusal: /\x1bP0\+R736176654c696e6573\x1b\\/i,
    // #39012 (@cpo/term 2026-11-27): a well-formed status-0 reply shows the terminal speaks XTGETXRES; "resource
    // not set" is then unproven, not a refusal, so it reads To do with that reason.
    notSetReason: "Answered; resource not set",
    // A status-1 reply carrying a complete value that is not the decimal saveLines count is the measured negative:
    // the resource answered, and its payload contradicts the contract.
    contradicts: /\x1bP1\+R736176654c696e6573=(?:[0-9a-f]{2})+\x1b\\/i,
    // The name is hex-encoded, so a terminal may echo it in either case; valid and
    // refusal are already case-insensitive, and a case-sensitive malformed pattern
    // graded the same frame no-response instead of invalid-reply.
    malformed: /\x1bP[01]\+R/i,
    expected: "XTGETXRES returns a complete status-1 saveLines resource value",
  }),
]

export const deviceProbes: ProbeDefinition[] = deviceDefinitions.map(withMuxTitleRows)
