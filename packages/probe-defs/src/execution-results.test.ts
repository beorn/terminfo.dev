import { finalizeCollectedDraft } from "../../terminfo.dev/src/capture-writer.ts"
/**
 * @failure A broken framed comparison is hidden as pending review, or an explicitly required unstarted review becomes FAILURE/support.
 * @level l1
 * @consumer Native/headless execution recording and pre-seal finalizer
 * @testonly none
 */
import { expect, it } from "vitest"
import { ALL_PROBES, resolveProbeIds } from "./index.ts"
import {
  sgrCaptureFrames,
  recordExecutedProbe,
  finalizeProbeResult,
  replyFailure,
  methodUnavailable,
  decrpmResult,
  unmeasuredCellResult,
  withReplyFailureEvidence,
  recordCollectionFailure,
  initializeRunDraft,
  utf8DecodingRefusal,
  sgrProbe,
  readCollectorSelection,
  describeCollectorSelection,
  readCollectorAttempt,
  recordCollectorSelection,
  recordCollectorAttempt,
  parserStateResult,
  NO_SAME_PATH_CONTROL,
  POINTER_NOT_QUALIFIED,
  POSITION_UNANSWERED,
} from "./helpers.ts"
import { extensionsProbes } from "./extensions.ts"
import { deviceProbes } from "./device.ts"
import { inertLibProbeSource } from "./testing/group-harness.ts"
import { modesProbes } from "./modes.ts"
import { resetProbes } from "./reset.ts"
import { sgrProbes, finalizeVisualResult, SGR_STATUS_REPLY_ONLY } from "./sgr.ts"
import { MUX_OUTER_UNDERLINE_COLOUR_ROWS } from "./mux-outer-rows.ts"
import { unicodeProbes } from "./unicode.ts"
import { editingProbes } from "./editing.ts"
import { textProbes } from "./text.ts"
import { cropPositionRefusal } from "./region-readback.ts"
import type {
  CollectorAttempt,
  LibProbeSource,
  NotTestedCoverageResult,
  ObservationFrame,
  ProbeCallbackResult,
  ProbeResult,
  TermProbeSource,
} from "./types.ts"
const attempt = { scope: "probe" as const, startedAt: "2026-10-21T05:00:00.000Z" }

it.each([true, false])("measures the counted OSC 720 in the library and tmux arms (%s)", async (acceptCount) => {
  const probe = extensionsProbes.find(({ id }) => id === "extensions.osc720-scroll-up")!
  const target = "\x1b]720;3\x07"
  const commands: string[] = []
  let offset = 7
  const getScrollback = () => ({ totalLines: 31, screenLines: 24, viewportOffset: offset })
  const write = (text: string) => {
    if (!text.startsWith("\x1b]720")) return
    commands.push(text)
    if (acceptCount && text === target) offset -= 3
  }
  const reset = () => {
    offset = 7
  }
  const fromLibrary = probe.lib!({
    capabilities: {},
    getScrollback,
    feed: write,
    reset,
    scrollViewport: (delta: number) => {
      offset = Math.min(7, offset + delta)
    },
  } as LibProbeSource)
  expect(commands).toEqual([target])
  expect(fromLibrary.pass).toBe(acceptCount)

  commands.length = 0
  reset()
  const fromTmux = await probe.term!({
    mux: "tmux",
    rows: 24,
    getScrollback: async () => getScrollback(),
    queryCursorPosition: async () => ({ row: 1, col: 1 }),
    input: {
      injectKey: async (key: string) => {
        if (key === "Prior") offset = 1
        if (key === "q") reset()
      },
    },
    write,
  } as TermProbeSource)
  expect(commands).toEqual(["\x1b]7207\x07", target])
  expect(fromTmux.pass).toBe(acceptCount)
  expect(offset).toBe(7)
})

it("does not send OSC 720 when the App cannot observe viewport movement", async () => {
  const probe = extensionsProbes.find(({ id }) => id === "extensions.osc720-scroll-up")!
  const writes: string[] = []
  let cursorQueries = 0
  const result = await probe.term!({
    write: (text: string) => {
      writes.push(text)
    },
    queryCursorPosition: async () => {
      cursorQueries++
      return { row: 1, col: 1 }
    },
  } as TermProbeSource)
  expect(result.pass).toBe(false)
  expect(writes).toEqual([])
  expect(cursorQueries).toBe(0)
})

it("demotes only the selected mux pixel test while preserving query, library and own-frame boundaries", () => {
  const frame: ObservationFrame = { role: "target", ref: "own-pixels.png", capturedAt: 1, label: "Own pixels" }
  for (const [featureId, criterionBranch, testId] of [
    ["sgr.bold", "sgr-attribute-same-run", "attribute"],
    ["cursor.shape", "cursor-shape-same-run", "review"],
    ["extensions.sixel", "sixel-advertised-unchanged", "criterion"],
    ["reset.sgr", "reset-saved-rendition", "reset"],
  ] as const) {
    for (const status of ["supported", "unsupported"] as const) {
      const recorded = finalizeProbeResult({
        featureId,
        criterionBranch,
        assertionType: "screenshot",
        attempt,
        reason: "Row-specific deciding observation",
        screenshotRef: frame.ref,
        tests: [
          { id: "capture", status: "supported", attempt, assertionRefs: [0] },
          { id: testId, status, attempt, assertionRefs: [1] },
        ],
      })
      expect(finalizeVisualResult(recorded, { kind: "term" }, [frame])).toEqual(recorded)
      expect(finalizeVisualResult(recorded, { kind: "lib" }, [])).toEqual(recorded)
      for (const captures of [[], [{ ...frame, ref: "foreign-pixels.png" }]]) {
        expect(finalizeVisualResult(recorded, { kind: "mux" }, captures).status).toBe("probe-todo")
      }
      for (const outerTerminal of ["Kitty", null]) {
        const target = { kind: "mux" as const, outerTerminal }
        const result = finalizeVisualResult(recorded, target, [frame])
        if (status === "supported") expect(result).toEqual(recorded)
        else {
          expect(result.status).toBe("probe-todo")
          expect(result.reason).toContain(outerTerminal ?? "Missing outer terminal identity")
          expect(result.reason).toContain(recorded.reason)
          expect(result.tests[0]).toEqual(recorded.tests[0])
          expect(result.tests[1]).toMatchObject({ id: testId, status: "probe-todo", assertionRefs: [] })
          expect(result.screenshotRef).toBe(frame.ref)
        }
      }
      if (featureId !== "sgr.bold") {
        const untagged = { ...recorded, criterionBranch: undefined }
        expect(finalizeVisualResult(untagged, { kind: "mux" }, [frame])).toEqual(untagged)
        const query = { ...recorded, assertionType: "query_reply" as const, criterionBranch: undefined }
        expect(finalizeVisualResult(query, { kind: "mux" }, [])).toEqual(query)
        const anotherFeature = { ...recorded, featureId: "modes.bracketed-paste" }
        expect(finalizeVisualResult(anotherFeature, { kind: "mux" }, [])).toEqual(anotherFeature)
      }
    }
  }
})

// #34274 (@cto a58ca2b5): a frame in the run is not enough. An app or mux style row stays decided only when the
// screenshot decided it; a parser reply or cell state beside a frame leaves it PROBE TODO with the reply kept.
it.each([
  ["sgr.italic", "Deciding observation"],
  ["extensions.truecolor", "SGR 38;2;255;128;0 (semicolon form)"],
])("requires a deciding screenshot for %s on apps and muxes", (featureId, reason) => {
  const ref = `sha256:${"e".repeat(64)}`
  const frame: ObservationFrame = { kind: "pixels", role: "target", ref, capturedAt: 1, label: "Owned target pixels" }
  for (const status of ["supported", "unsupported"] as const) {
    const decided = (assertionType: "screenshot" | "query_reply" | "buffer_state"): ProbeResult =>
      finalizeProbeResult({
        featureId,
        assertionType,
        attempt,
        reason,
        screenshotRef: ref,
        tests: [{ id: "criterion", status, attempt, assertionRefs: [0] }],
      })
    expect(finalizeVisualResult(decided("screenshot"), { kind: "term" }, [frame])).toEqual(decided("screenshot"))
    for (const assertionType of ["query_reply", "buffer_state"] as const) {
      const recorded = decided(assertionType)
      for (const kind of ["term", "mux"] as const) {
        expect(finalizeVisualResult({ ...recorded, screenshotRef: undefined }, { kind }, []).status).toBe("probe-todo")
        const result = finalizeVisualResult(recorded, { kind }, [frame])
        expect(result.status).toBe("probe-todo")
        expect(result.reason).toContain(
          assertionType === "query_reply" ? SGR_STATUS_REPLY_ONLY : "visual effect not observed in this run",
        )
        expect(result.tests[0]).toEqual(recorded.tests[0])
      }
      // Libraries stay on cell state (operator Nov 5, #32377).
      expect(finalizeVisualResult(recorded, { kind: "lib" }, [frame])).toEqual(recorded)
    }
  }
})

// Ask 2c: pixels through a mux do not attribute a negative to that mux.
it("keeps mux reverse-video pixel negatives pending without changing query or bare-App results", () => {
  const ref = `sha256:${"f".repeat(64)}`
  const frame: ObservationFrame = { kind: "pixels", role: "target", ref, capturedAt: 1, label: "Owned target pixels" }
  const result = (status: "supported" | "unsupported"): ProbeResult => ({
    featureId: "modes.reverse-video",
    status,
    attempt,
    tests: [{ id: "criterion", status, attempt }],
    screenshotRef: ref,
  })
  const negative = result("unsupported")
  const mux = finalizeVisualResult(negative, { kind: "mux" }, [frame])
  expect(mux).toMatchObject({ status: "probe-todo", reason: expect.stringContaining("outer") })
  expect(mux.reason).toContain("dump-commands")
  for (const kind of ["term", "lib"] as const) {
    expect(finalizeVisualResult(negative, { kind }, [frame])).toEqual(negative)
  }
  const positive = result("supported")
  expect(finalizeVisualResult(positive, { kind: "mux" }, [frame])).toEqual(positive)
  const query = { ...negative, screenshotRef: undefined }
  expect(finalizeVisualResult(query, { kind: "mux" }, [])).toEqual(query)
})

// #33036 (@cto case 3): on tmux, its own DECRPM 0 answers the attribution question the outer
// command trace was needed for, so 0 and the same-run no-change pixel read decide together.
it("decides tmux reverse video from its own DECRPM 0 beside the no-change pixels; an outer DA or no pixel read stays open", () => {
  const ref = `sha256:${"f".repeat(64)}`
  const frame: ObservationFrame = { kind: "pixels", role: "target", ref, capturedAt: 1, label: "Owned target pixels" }
  const witnessed = (da: string): ProbeResult => ({
    featureId: "modes.reverse-video",
    status: "unsupported",
    attempt,
    tests: [
      { id: "criterion", status: "unsupported", attempt },
      {
        id: "decrpm-zero-witness",
        status: "unsupported",
        attempt,
        reason: `DECRPM mode 5 returned Ps 0 with device attributes ?${da}c beside it`,
      },
    ],
    screenshotRef: ref,
  })
  const tmux = { kind: "mux", id: "tmux", outerTerminal: "kitty" } as const
  const decided = finalizeVisualResult(witnessed("1;2;4"), tmux, [frame])
  expect(decided.status).toBe("unsupported")
  expect(decided.reason).toBe(
    "tmux reports DEC mode 5 not recognized (DECRPM 0, its own reply) and the frame did not change when it was set.",
  )
  expect(decided.tests.some((entry) => entry.id === "outer-command-reader")).toBe(false)
  // The outer terminal's own device attributes attribute the 0 to the outer terminal, not tmux.
  const outer = finalizeVisualResult(witnessed("62;4;22"), tmux, [frame])
  expect(outer.status).toBe("probe-todo")
  expect(outer.tests.some((entry) => entry.id === "outer-command-reader")).toBe(true)
  // No pixel read in the run: the witness alone never decides here (the probe itself refuses a
  // Ps 0 without owned pixel readback as probe-invalid, covered in modes-observations).
  const noPixels = finalizeVisualResult({ ...witnessed("1;2;4"), screenshotRef: undefined }, tmux, [])
  expect(noPixels.reason).not.toBe(
    "tmux reports DEC mode 5 not recognized (DECRPM 0, its own reply) and the frame did not change when it was set.",
  )
})

// One shared owner covers the registry and status fold. Recorder failures after a callback need
// declared, not confirmed-sent wording; an unstarted row remains a generic collection diagnostic.
it("requires app and mux visual evidence while preserving library cell and non-SGR results", () => {
  const targets = [
    { target: { kind: "term", id: "fixture" }, pending: true },
    { target: { kind: "mux", id: "fixture" }, pending: true },
    { target: { kind: "lib", id: "fixture", rendering: "render-capable" }, pending: false },
    { target: { kind: "lib", id: "fixture", rendering: "parser-only" }, pending: false },
    { target: { kind: "lib", id: "fixture" }, pending: false },
  ] as const
  for (const featureId of [...sgrProbes.map(({ id }) => id), "extensions.truecolor", "modes.bracketed-paste"]) {
    const colour = featureId.includes("truecolor") || featureId.endsWith(".256") || featureId.includes("color")
    for (const status of ["supported", "unsupported", "probe-todo", "probe-invalid", "untestable"] as const) {
      const rowAttempt = status === "probe-todo" ? { scope: "none" as const } : attempt
      const recorded: ProbeResult = {
        featureId,
        status,
        attempt: rowAttempt,
        reason: "Recorded criterion cause",
        tests: [{ id: "criterion", status, attempt: rowAttempt, reason: "Recorded test cause" }],
        rawReplyRef: featureId,
      }
      for (const { target, pending } of targets) {
        const result = finalizeVisualResult(recorded, target, [])
        const conclusive = status === "supported" || status === "unsupported"
        const declaredColour = colour && rowAttempt.scope === "probe"
        if (declaredColour) {
          expect(result.reason).toContain("Recorded criterion cause")
          for (const reason of [result.reason, result.tests[0]!.reason]) {
            expect(reason).toMatch(/SGR (?:38|48|58)[;:]/)
            expect(reason).toMatch(/\((?:colon|semicolon) form\)/)
          }
          expect(result.tests[0]!.reason).toContain("Recorded test cause")
          expect(result.tests[0]).toMatchObject({ id: "criterion", status, attempt: rowAttempt })
          if (status === "probe-invalid") {
            expect(result.reason).toContain("declared, not confirmed sent")
            expect(result.tests[0]!.reason).toContain("declared, not confirmed sent")
          }
        }
        if (featureId !== "modes.bracketed-paste" && pending && conclusive) {
          expect(result.status).toBe("probe-todo")
          expect(result.reason).toContain("visual effect not observed in this run")
          if (!colour) {
            expect(result.reason).toBe("visual effect not observed in this run")
          }
          expect(result.rawReplyRef).toBe(recorded.rawReplyRef)
          if (!colour) expect(result.tests[0]).toEqual(recorded.tests[0])
        } else if (!declaredColour) {
          expect(result).toEqual(recorded)
        } else {
          expect(result).toMatchObject({ status, attempt: rowAttempt, rawReplyRef: recorded.rawReplyRef })
          expect(result.tests).toHaveLength(1)
        }
      }
    }
  }
})

// Pixel presence cannot promote TODO/failure, and text or another feature's frame is not this
// result's screenshot. The collector tests prove the frame list itself comes from the actual probe.
it("accepts only the recorded SGR screenshot in its own pixel captures without supplying a verdict", () => {
  const ref = `sha256:${"a".repeat(64)}`
  const frame: ObservationFrame = { role: "target", ref, capturedAt: 1, label: "Fixture pixels" }
  const textFrame: ObservationFrame = {
    role: "target",
    ref,
    capturedAt: 1,
    label: "Fixture cells",
    kind: "text-cells",
    cellDigest: "cells",
    frameDigest: "frame",
    cellRectangle: { top: 1, left: 1, bottom: 1, right: 1 },
  }
  for (const status of ["supported", "unsupported", "probe-todo", "probe-invalid"] as const) {
    const recorded: ProbeResult = {
      featureId: "sgr.bold",
      status,
      attempt,
      assertionType: "screenshot",
      tests: [{ id: "criterion", status, attempt }],
      screenshotRef: ref,
    }
    const target = { kind: "term", id: "render-fixture" } as const
    expect(finalizeVisualResult(recorded, target, [frame])).toEqual(recorded)
    for (const captures of [[textFrame], [{ ...frame, ref: `sha256:${"b".repeat(64)}` }], []]) {
      expect(finalizeVisualResult(recorded, target, captures).status).toBe(
        status === "supported" || status === "unsupported" ? "probe-todo" : status,
      )
    }
  }
})

it("strips callback-only reply metadata from stored result and draft serialization", () => {
  const callback = withReplyFailureEvidence("sgr.bold", replyFailure("No cursor reply"), {
    producer: "TTY",
    attempts: [{ sequence: "\x1b[6n", received: "", timeoutMs: 37, match: null, reason: "timeout" }],
  })
  const input = {
    featureId: "sgr.bold",
    attempt,
    tests: callback.tests!.map((test) => ({
      ...test,
      attempt,
    })),
    replyFailureTestIds: ["criterion"],
  }
  const result = finalizeProbeResult(input)
  const draft = initializeRunDraft({
    runId: "reply-metadata",
    sourceRevision: "1".repeat(40),
    source: { kind: "live" },
    intendedSubject: { kind: "term", id: "kitty" },
    manifest: {
      schemaVersion: 4,
      probeHash: "reply-suite",
      adapterVersion: "3",
      catalogIds: ["sgr.bold"],
      probes: { term: ["sgr.bold"], lib: [], mux: [] },
    },
  })
  draft.results[0] = result
  expect(result.reason).toBe("No cursor reply")
  expect(result.tests[0]?.replyFailure).toEqual({
    producer: "TTY",
    attempts: [{ sent: "\x1b[6n", received: null, timeoutMs: 37, matchState: "timeout" }],
  })
  expect(result).not.toHaveProperty("replyFailureTestIds")
  expect(JSON.stringify(draft)).not.toContain("replyFailureTestIds")
})

it.each([
  ["wezterm", "termless-wezterm 0.1.0", true],
  ["wezterm", "WezTerm 2026", false],
  ["xterm", "termless-wezterm 0.1.0", false],
] as const)("XTVERSION identifies an adapter-supplied name on %s (%s)", (backendName, text, supplied) => {
  const read = deviceProbes.find((probe) => probe.id === "device.xtversion")!.lib!
  const frame = "\x1bP>|" + text + "\x1b\\"
  const result = read({ ...inertLibProbeSource(), backendName, feedCapture: () => frame })
  expect(result.observation?.outcome).toBe("supported")
  expect(result.assertions?.[0]?.observed).toBe(frame)
  expect(result.observation?.note?.includes("Termless adapter") ?? false).toBe(supplied)
})

it.each(
  (["lib", "term"] as const).flatMap((arm) =>
    (
      [
        ["bold", "SGR", "supported"],
        ["reset before bold", "SGR", "supported"],
        ["reset after bold", "DECSTBM", "supported"],
        ["fixed plain", "DECSTBM", "supported"],
        ["fixed bold", "DECSTBM", "supported"],
        ["colour index 1", "DECSTBM", "supported"],
        ["conformance only", "", "unsupported"],
        ["conformance changes", "DECSCL", "supported"],
        ["conformance then refused", "", "inconclusive"],
        ["cursor only", "DECSCUSR", "supported"],
        ["fixed cursor", "", "inconclusive"],
        ["fixed margins", "", "inconclusive"],
        ["fixed 0m only", "", "inconclusive"],
        ["refusal", "", "unsupported"],
      ] as const
    ).map(([mode, selector, outcome]) => [arm, mode, selector, outcome] as const),
  ),
)("%s DECRQSS names the deciding setting (%s)", async (arm, mode, selector, outcome) => {
  const probeDef = deviceProbes.find((probe) => probe.id === "device.decrqss")!
  const refused = "\x1bP0$r\x1b\\"
  const reply = (setting: string) => "\x1bP1$r" + setting + "\x1b\\"
  let bold = false
  let margins = "1;24r"
  let cursor = "2 q"
  let level = '62;1"p'
  let decsclQueries = 0
  const apply = (text: string) => {
    if (text.includes("\x1b[0m")) bold = false
    if (text.includes("\x1b[1m")) bold = true
    if (text.includes("\x1b[3;6r")) margins = "3;6r"
    if (text.includes("\x1b[r")) margins = "1;24r"
    if (text.includes('\x1b[63;1"p')) level = '63;1"p'
    if (text.includes('\x1b[62;1"p')) level = '62;1"p'
    if (text.includes("\x1b[6 q")) cursor = "6 q"
    if (text.includes("\x1b[0 q")) cursor = "2 q"
  }
  const answerFor = (text: string) => {
    if (mode === "refusal") return refused
    if (mode === "fixed 0m only") return text === "\x1bP$qm\x1b\\" ? reply("0m") : refused
    if (mode === "cursor only" || mode === "fixed cursor") {
      return text === "\x1bP$q q\x1b\\" ? reply(mode === "cursor only" ? cursor : "2 q") : refused
    }
    if (mode === "conformance only") return text === '\x1bP$q"p\x1b\\' ? reply('62;1"p') : refused
    if (mode === "conformance changes") return text === '\x1bP$q"p\x1b\\' ? reply(level) : refused
    if (mode === "conformance then refused") {
      if (text !== '\x1bP$q"p\x1b\\') return refused
      decsclQueries += 1
      return decsclQueries === 1 ? reply('62;1"p') : refused
    }
    if (text === "\x1bP$qr\x1b\\") return reply(mode === "fixed margins" ? "1;24r" : margins)
    if (text !== "\x1bP$qm\x1b\\") return refused
    if (mode === "colour index 1") return reply(bold ? "38;5;1m" : "0m")
    if (mode === "reset before bold") return reply(bold ? "0;22;1m" : "m")
    if (mode === "reset after bold") return reply(bold ? "1;0m" : "m")
    return reply(mode === "fixed bold" || (mode === "bold" && bold) ? "0;1m" : "0m")
  }
  const result =
    arm === "lib"
      ? probeDef.lib!({
          feed: apply,
          feedCapture: answerFor,
        } as LibProbeSource)
      : await probeDef.term!({
          write: apply,
          queryWithSentinelOutcome: async (sequence: string, pattern: RegExp) => {
            const raw = answerFor(sequence)
            return {
              raw,
              rawBase64: Buffer.from(raw).toString("base64"),
              match: pattern.exec(raw),
              reason: "reply",
            }
          },
        } as unknown as TermProbeSource)
  expect({ bold, margins, cursor, level }).toEqual({ bold: false, margins: "1;24r", cursor: "2 q", level: '62;1"p' })
  expect(result.observation?.outcome).toBe(outcome)
  if (selector) expect(result.observation?.note).toContain(selector + " reported")
  if (mode === "fixed plain") {
    expect(result.observation?.note).toContain("SGR did not track bold")
    expect(result.observation?.note).toContain("DECSTBM reported rows 3 to 6")
  }
  if (selector === "SGR") expect(result.assertions?.[0]?.observed).toBe(reply(mode === "bold" ? "0;1m" : "0;22;1m"))
  if (selector === "DECSTBM") expect(result.assertions?.[0]?.observed).toBe(reply("3;6r"))
  if (mode === "conformance only") {
    expect(result.response).toContain(refused + refused + reply('62;1"p') + reply('62;1"p') + refused)
    expect(result.observation?.note).toBe(
      `The ${arm === "lib" ? "library" : "terminal"} answers that it can't report these settings. The only one it reports never changes.`,
    )
  }
})

it("app DECRQSS restores every setting on query error and drops termWrites", async () => {
  const probeDef = deviceProbes.find((probe) => probe.id === "device.decrqss")!
  expect(probeDef.termWrites).toBeUndefined()
  expect(probeDef.termNeedsDisposable).toBeUndefined()

  for (const [failOn, expectedRestore] of [
    ["\x1bP$qm\x1b\\", "\x1b[0m"],
    ["\x1bP$qr\x1b\\", "\x1b[r"],
    ["\x1bP$q q\x1b\\", "\x1b[0 q"],
  ] as const) {
    const writes: string[] = []
    await expect(
      probeDef.term!({
        write(sequence: string) {
          writes.push(sequence)
        },
        queryWithSentinelOutcome: async (sequence: string, pattern: RegExp) => {
          if (sequence === failOn) throw new Error(`boom on ${sequence}`)
          const raw = "\x1bP0$r\x1b\\"
          return { raw, rawBase64: Buffer.from(raw).toString("base64"), match: pattern.exec(raw), reason: "reply" }
        },
      } as unknown as TermProbeSource),
    ).rejects.toThrow("boom")
    expect(writes.at(-1)).toBe(expectedRestore)
  }
})

it.each([
  ["lib", "cursor.position-report"],
  ["term", "cursor.position-report"],
  ["lib", "device.dsr-996-color-scheme"],
  ["term", "device.dsr-996-color-scheme"],
  ["lib", "device.status-report"],
  ["term", "device.status-report"],
  ["lib", "device.decrqss", "DECSTBM"],
  ["term", "device.decrqss", "DECSTBM"],
  ["lib", "device.decrqss", "DECSCL"],
  ["term", "device.decrqss", "DECSCL"],
  ["lib", "device.decrqss", "DECSCUSR"],
  ["term", "device.decrqss", "DECSCUSR"],
  ["lib", "editing.decrqcra"],
  ["term", "editing.decrqcra"],
  ["lib", "extensions.osc52-clipboard"],
  ["lib", "extensions.osc52-write"],
  ["lib", "extensions.osc52-read"],
  ["term", "extensions.osc52-clipboard"],
  ["term", "extensions.osc52-read"],
  // These registered emitters were absent from the original evidence table. Their
  // nonempty controls remain unmarked except OSC 0, which requires both target replies.
  ...(
    [
      ["lib", "extensions.osc5522-clipboard"],
      ["term", "extensions.osc5522-clipboard"],
      ["lib", "extensions.osc117-reset-highlight-bg"],
      ["term", "extensions.osc117-reset-highlight-bg"],
      ["lib", "extensions.osc119-reset-highlight-fg"],
      ["term", "extensions.osc119-reset-highlight-fg"],
      ["lib", "extensions.kitty-keyboard"],
      ["term", "extensions.kitty-keyboard"],
      ["lib", "extensions.kitty-graphics"],
      ["term", "extensions.kitty-graphics"],
      ["lib", "extensions.osc0-icon-title"],
      ["term", "extensions.osc0-icon-title"],
    ] as const
  ).flatMap(
    ([kind, id]) =>
      [
        [kind, id, undefined, undefined],
        [kind, id, undefined, "malformed"],
      ] as const,
  ),
] as const)("retains empty raw query evidence for %s %s %s", async (kind, id, refused?, rawOverride?) => {
  const definition = ALL_PROBES.find((entry) => entry.id === id)!
  const captures: { sequence: string; received: string }[] = []
  const capture = (sequence: string) => {
    const received =
      rawOverride ??
      (id === "device.decrqss" &&
      (sequence === "\x1bP$qm\x1b\\" ||
        ((refused === "DECSCL" || refused === "DECSCUSR") && sequence === "\x1bP$qr\x1b\\") ||
        (refused === "DECSCUSR" && sequence === '\x1bP$q"p\x1b\\'))
        ? "\x1bP0$r\x1b\\"
        : "")
    captures.push({ sequence, received })
    return received
  }
  const outcome = (sequence: string, pattern: RegExp) => {
    const raw = capture(sequence)
    return { raw, rawBase64: btoa(raw), match: pattern.exec(raw), reason: raw ? "reply" : "timeout" }
  }
  let clipboard = ""
  const callback =
    kind === "lib"
      ? definition.lib!({
          feed() {},
          feedCapture: capture,
          ...(id === "extensions.osc0-icon-title" && { getTitle: () => "" }),
          ...(id === "device.decrqss" && { queryWithSentinelOutcome: outcome }),
          randomUUID: () => globalThis.crypto.randomUUID(),
        } as unknown as LibProbeSource)
      : await definition.term!({
          rows: 24,
          cols: 80,
          now: () => Date.now(),
          randomUUID: () => globalThis.crypto.randomUUID(),
          write(sequence: string) {
            const frame = /\x1b\]52;c;([^\x07]+)\x07/.exec(sequence)
            if (frame) clipboard = atob(frame[1]!)
          },
          queryCursorPosition: async () => ({ row: 1, col: 1 }),
          withClipboardFixture: async (work: Parameters<NonNullable<TermProbeSource["withClipboardFixture"]>>[0]) =>
            work({
              readText: async () => clipboard,
              writeText: async (text: string) => {
                clipboard = text
              },
            }),
          queryOutcome: async (sequence: string, pattern: RegExp) => outcome(sequence, pattern),
          queryWithSentinelOutcome: async (sequence: string, pattern: RegExp) => outcome(sequence, pattern),
        } as unknown as TermProbeSource)
  expect(captures.length).toBeGreaterThan(0)
  // #32246: a library highlight reset whose initial query answered zero bytes has no same-path control in this run,
  // so it is a PROBE TODO coverage record, not a reply failure.
  const highlightZeroReply =
    kind === "lib" &&
    !rawOverride &&
    (id === "extensions.osc117-reset-highlight-bg" || id === "extensions.osc119-reset-highlight-fg")
  if (highlightZeroReply) {
    expect(callback.notTested).toEqual({ reason: "no-semantic-observable", noObservable: NO_SAME_PATH_CONTROL })
  }
  const missingOsc0State = kind === "lib" && id === "extensions.osc0-icon-title"
  // @cto 2026-11-13: a term OSC 52 read with no reply and no cited read-default is probe-todo,
  // not a reply failure. The cursor control answered, so silence is ungraded. #34932 (@cto scope ruling Nov 18): the
  // combined row whose write the fixture saw takes that same read decision, so its silence is ungraded the same way.
  const osc52ReadSilence =
    kind === "term" && (id === "extensions.osc52-read" || id === "extensions.osc52-clipboard") && !rawOverride
  const expectedReplyFailure =
    (!rawOverride || id === "extensions.osc0-icon-title") &&
    !highlightZeroReply &&
    !missingOsc0State &&
    !osc52ReadSilence
  if (osc52ReadSilence) {
    expect(callback.tests).toEqual([
      expect.objectContaining({
        id: "criterion",
        status: "probe-todo",
        reason: expect.stringContaining("timed out without a DA1 fence"),
      }),
    ])
    expect(callback.observation).toBeUndefined()
  }
  if (expectedReplyFailure) expect(callback).toHaveProperty("replyFailureTestIds", ["criterion"])
  else expect(callback).not.toHaveProperty("replyFailureTestIds")
  const result =
    kind === "lib"
      ? withReplyFailureEvidence(id, callback, {
          producer: "headless",
          attempts: captures.map((entry) => ({ ...entry, timeoutMs: null })),
        })
      : withReplyFailureEvidence(id, callback, {
          producer: "TTY",
          attempts: captures.map((entry) => ({ ...entry, timeoutMs: 37, match: null, reason: "timeout" as const })),
        })
  const stored = record(result)
  // #34012 slice 3 (@cto 1676cf8a Q3): on the term arm the OSC 0 target queries are the read-back instrument,
  // so a measured silence is an open row that still carries its attempt evidence, not a reply failure.
  const measuredSilenceOsc0Term = kind === "term" && id === "extensions.osc0-icon-title" && !rawOverride
  if (!expectedReplyFailure) {
    expect(result).toBe(callback)
    expect(stored).toEqual(record(callback))
    return
  }
  expect(stored.status).toBe(measuredSilenceOsc0Term ? "probe-todo" : "probe-invalid")
  expect(stored.tests[0]?.replyFailure).toEqual({
    producer: kind === "lib" ? "headless" : "TTY",
    attempts: captures.map((entry) => ({
      sent: entry.sequence,
      received: entry.received === "" ? null : entry.received,
      timeoutMs: kind === "lib" ? null : 37,
      matchState: kind === "lib" ? "no-match" : "timeout",
    })),
  })
  expect(stored).not.toHaveProperty("replyFailureTestIds")
})

it.each([
  ["cursor.ansi-save", [null], undefined],
  ["cursor.ansi-save", [[3, 5], null], "\x1b[u"],
  ["cursor.ansi-save", [[3, 5], [10, 15], null], "\x1b[u"],
  ["cursor.ansi-restore", [[4, 6], [12, 18], null], "\x1b[u"],
  ["cursor.save-restore", [[3, 5], null], "\x1b8"],
  ["cursor.reverse-wrap", [null], "\x1b[?45l"],
  ["cursor.cup-boundaries", [null], undefined],
  ["cursor.cup-boundaries", [[1, 1], null], undefined],
  ["cursor.cup-boundaries", [[1, 1], [24, 80], null], undefined],
  ["cursor.cup-boundaries", [[1, 1], [24, 80], [1, 1], null], undefined],
  ["cursor.cud-past-bottom", [null], undefined],
  ["cursor.cup-scroll-region", [null, [2, 1], [11, 1]], "\x1b[r"],
  ["reset.sgr", [null], undefined],
  ["reset.ris", [null], undefined],
  ["reset.ris", [[5, 5], null], undefined],
  ["scrollback.accumulate", [null], undefined],
  ["scrollback.total-lines", [null], undefined],
  ["unicode.wrap-boundary", [null], undefined],
  ["unicode.tab-stops", [null], undefined],
  ["unicode.tab-stops", [[1, 2], null], undefined],
  ["sgr.underline-color-indexed", [null], "\u001b[0m"],
  ["sgr.underline-color-reset", [null], "\u001b[0m"],
  ["sgr.selective-reset.bold", [null], "\u001b[0m"],
  ["text.newline", [null, [4, 5]], undefined],
  ["text.newline", [[3, 5], null], undefined],
  ["text.cr", [null, [1, 1]], undefined],
  ["text.cr", [[1, 3], null], undefined],
  ["text.backspace", [null, [1, 4]], undefined],
  ["text.backspace", [[1, 5], null], undefined],
  ["text.index", [null, [4, 5]], undefined],
  ["text.index", [[3, 5], null], undefined],
  ["text.next-line", [null, [4, 1]], undefined],
  ["text.next-line", [[3, 5], null], undefined],
  ["text.wrap", [[1, 1], null], undefined],
  ["text.wrap", [[1, 1], [1, 80], null], undefined],
  ["text.tbc", [null, [1, 17], [1, 25], [1, 80]], undefined],
  ["text.tbc", [[1, 9], null, [1, 25], [1, 80]], undefined],
  ["text.tbc", [[1, 9], [1, 17], null, [1, 80]], undefined],
  ["text.tbc", [[1, 9], [1, 17], [1, 25], null], undefined],
  ["text.cht", [null], undefined],
  ["text.cht", [[1, 1], null], undefined],
  ["text.cbt", [null], undefined],
  ["text.cbt", [[1, 21], null], undefined],
  ["extensions.osc66-text-sizing", [null], undefined],
  ["extensions.osc66-text-sizing", [[1, 1], null, [1, 5]], undefined],
  ["extensions.osc66-text-sizing", [[1, 1], [1, 3], null], undefined],
  ["extensions.osc66-text-sizing", [[1, 1], null, null], undefined],
  ["cursor.move.back", [null], undefined],
  ["cursor.move.back", [[1, 1], null], undefined],
  ["cursor.move.back", [[1, 1], [1, 4], null], undefined],
  ["modes.altscreen-1048", [null], undefined],
  ["modes.altscreen-1048", [[5, 10], null], "\x1b[?1048l"],
] as const)("retains erased cursor evidence for %s with readings %j", async (id, readings, cleanup) => {
  const definition = ALL_PROBES.find((entry) => entry.id === id)!
  const writes: string[] = []
  const attempts: {
    sequence: string
    received: string
    timeoutMs: number
    match: string[] | null
    reason: "reply" | "timeout"
  }[] = []
  let cursorReads = 0
  const callback = await definition.term!({
    rows: 24,
    cols: 80,
    write: (sequence: string) => writes.push(sequence),
    ...((id === "reset.sgr" || id.startsWith("sgr.")) && {
      queryWithSentinelOutcome: async (sequence: string) => {
        attempts.push({ sequence, received: "", timeoutMs: 37, match: null, reason: "timeout" })
        return { raw: "", rawBase64: "", match: null, reason: "timeout" }
      },
    }),
    ...(id === "text.wrap" && {
      queryMode: async (mode: number) => {
        const received = `\x1b[?${mode};1$y`
        attempts.push({ sequence: `\x1b[?${mode}$p`, received, timeoutMs: 37, match: [received], reason: "reply" })
        return "set"
      },
    }),
    queryCursorPosition: async () => {
      if (cursorReads >= readings.length) throw new Error(`Unexpected extra CPR for ${id}`)
      const reading = readings[cursorReads++]!
      const received = reading ? `\x1b[${reading[0]};${reading[1]}R` : "\x1b?"
      attempts.push({
        sequence: "\x1b[6n",
        received,
        timeoutMs: 37,
        match: reading ? [received] : null,
        reason: reading ? "reply" : "timeout",
      })
      return reading ? { row: reading[0], col: reading[1] } : null
    },
  } as unknown as TermProbeSource)
  expect(cursorReads).toBe(readings.length)
  expect(attempts).toHaveLength(
    // The indexed underline witness never asks DECRQSS; its fallback retains only the actual CPR.
    readings.length +
      (id === "reset.sgr" || (id.startsWith("sgr.") && id !== "sgr.underline-color-indexed") || id === "text.wrap"
        ? 1
        : 0),
  )
  if (cleanup) expect(writes.at(-1)).toBe(cleanup)
  if (["unicode.tab-stops", "text.tbc", "text.cht", "text.cbt"].includes(id)) {
    expect(writes.at(-1)).toMatch(/^\x1b\[3g.*\x1b\[1;1H$/s)
  }
  expect(callback).toHaveProperty("replyFailureTestIds", ["criterion"])
  if (id === "cursor.move.back") {
    expect(callback.note).toBe(
      [
        "Cursor origin readback returned null",
        "Cursor setup readback returned null",
        "Cursor movement readback returned null",
      ][readings.length - 1],
    )
  }
  const stored = record(withReplyFailureEvidence(id, callback, { producer: "TTY", attempts }))
  expect(stored.status).toBe("probe-invalid")
  expect(stored.reason).toContain(
    "no parsable cursor position reply; the public projection returned null and retained no bytes",
  )
  expect(stored.tests[0]?.replyFailure).toEqual({
    producer: "TTY",
    attempts: attempts.map((entry) => ({
      sent: entry.sequence,
      received: entry.received === "" ? null : entry.received,
      timeoutMs: entry.timeoutMs,
      matchState: entry.match !== null ? "matched" : "timeout",
    })),
  })
  expect(stored).not.toHaveProperty("replyFailureTestIds")
})

it("retains erased DECAWM evidence when wrap cursor controls cannot qualify", async () => {
  const writes: string[] = []
  const callback = await ALL_PROBES.find((entry) => entry.id === "text.wrap")!.term!({
    rows: 24,
    cols: 80,
    write: (sequence: string) => writes.push(sequence),
    queryMode: async () => null,
    queryCursorPosition: async () => null,
  } as unknown as TermProbeSource)
  expect(writes).toEqual(["\x1b[?7l\x1b[2J\x1b[H", "W".repeat(79), "\x1b[?7h"])
  expect(callback).toHaveProperty("replyFailureTestIds", ["criterion"])
  expect(JSON.parse(callback.response!)).toEqual({ decrpm: null, cols: 80, home: null, control: null })
  const stored = record(
    withReplyFailureEvidence("text.wrap", callback, {
      producer: "TTY",
      attempts: [{ sequence: "\x1b[?7$p", received: "\x1b?", timeoutMs: 37, match: null, reason: "timeout" }],
    }),
  )
  expect(stored.status).toBe("probe-todo")
  expect(stored.reason).toContain("Auto-wrap cursor control did not measure home and ordinary text")
  expect(stored.tests[0]?.replyFailure).toEqual({
    producer: "TTY",
    attempts: [{ sent: "\x1b[?7$p", received: "\x1b?", timeoutMs: 37, matchState: "timeout" }],
  })
  expect(stored).not.toHaveProperty("replyFailureTestIds")
})

it.each([
  ["modes.color-scheme-reporting", 2031, null],
  ["modes.color-scheme-reporting", 2031, 1],
  ["modes.decsclm", 4, 0],
  ["modes.decsclm", 4, 1],
  ["reset.soft", 1, null],
  ["reset.soft", 1, 0],
] as const)("retains initial mode evidence for %s with Ps %s/%s", async (id, mode, ps) => {
  const writes: string[] = []
  const sequence = `\x1b[?${mode}$p`
  const received = ps === null ? "\x1b?" : `\x1b[?${mode};${ps}$y`
  const callback = await ALL_PROBES.find((entry) => entry.id === id)!.term!({
    rows: 24,
    cols: 80,
    write: (s: string) => writes.push(s),
    queryWithSentinel: async (sent: string, pattern: RegExp) => {
      expect(sent).toBe(sequence)
      return ps === null ? null : pattern.exec(received)
    },
  } as unknown as TermProbeSource)
  expect(writes).toEqual([])
  expect(callback.observation).toBeUndefined()
  expect(callback.assertions).toBeUndefined()
  if (id !== "reset.soft" || ps === 0) expect(callback).not.toHaveProperty("replyFailureTestIds")
  else expect(callback).toHaveProperty("replyFailureTestIds", ["criterion"])
  const stored = callback.notTested
    ? recordExecutedProbe({
        featureId: id,
        attempt,
        coverage: { ...callback.notTested, featureId: id },
        assertions: [],
      })
    : record(
        withReplyFailureEvidence(id, callback, {
          producer: "TTY",
          attempts: [
            {
              sequence,
              received,
              timeoutMs: 37,
              match: ps === null ? null : [received],
              reason: ps === null ? "timeout" : "reply",
            },
          ],
        }),
      )
  expect(stored.status).toBe("probe-todo")
  if (id !== "reset.soft") {
    const reason = id === "modes.decsclm" ? "scroll cadence" : ps === null ? "no DECRPM reply" : "scheme-change report"
    expect(stored.reason).toContain(reason)
  } else if (id === "reset.soft" && ps === 0) {
    expect(stored.reason).toBe("Soft-reset effect needs owned key injection and input readback")
    expect(callback.note).toContain("DECRPM mode 1 returned Ps 0")
  } else if (id === "reset.soft") {
    expect(stored.reason).toBe("Soft-reset effect needs owned key injection and input readback")
    expect(stored.tests[0]?.replyFailure).toEqual({
      producer: "TTY",
      attempts: [
        {
          sent: sequence,
          received,
          timeoutMs: 37,
          matchState: ps === null ? "timeout" : "matched",
        },
      ],
    })
  }
  expect(stored).not.toHaveProperty("replyFailureTestIds")
})

it.each(["modes.decsclm", "modes.synchronized-output"])(
  "%s accepts a permanently reset reply without pictures, including in a multiplexer",
  async (id) => {
    const mode = id === "modes.decsclm" ? 4 : 2026
    for (const insideMultiplexer of [false, true]) {
      const callback = await modesProbes.find((item) => item.id === id)!.term!({
        insideMultiplexer,
        queryWithSentinel: async (_sent: string, pattern: RegExp) => pattern.exec(`\x1b[?${mode};4$y`),
      } as unknown as TermProbeSource)
      expect(callback.observation).toMatchObject({ outcome: "unsupported", assertionType: "query_reply" })
      expect(callback.note).toContain("permanently reset")
      expect(record(callback, id).status).toBe("unsupported")
    }
  },
)

it.each([
  ["smooth", 2, "supported"],
  ["smooth", 4, "probe-todo"],
  ["jump", 2, "probe-todo"],
  ["jump", 0, "unsupported"],
  ["jump", 4, "unsupported"],
  ["late third", 4, "unsupported"],
  ["missing marker", 4, "unsupported"],
  ["mixed", 4, "probe-todo"],
  ["changed reply", 4, "probe-todo"],
  ["jump", null, "unsupported"],
  ["jump at limit", 0, "unsupported"],
  // An app that claims mode 4 needs a key that arrives after the pictures (@failure it stayed open forever, #34529).
  // About the same time with the mode on is no No against the app's own claim (@failure it read No without its manual).
  ["jump, key arrives", 2, "probe-todo"],
  // Ghostty 1.4.0's source was read for this (@cpo/term 086872f5); no other version was.
  ["jump, key arrives", 2, "unsupported", "ghostty 1.4.0"],
  ["jump, key arrives", 2, "probe-todo", "ghostty 1.4.1"],
  ["jump, each line drawn", 2, "supported", "ghostty 1.4.0"],
  ["jump, times unclear", 2, "probe-todo", "ghostty 1.4.0"],
  // xterm draws each line by itself with the mode on, without a pause a picture could catch (@failure it read No).
  ["jump, each line drawn", 2, "supported"],
  ["jump, times unclear", 2, "probe-todo"],
  // Five times as long, but only by 8 ms: too little to tell from chance.
  ["jump, tiny times", 2, "probe-todo"],
  ["jump, no answer after the lines", 2, "probe-todo"],
  ["jump, key is lost", 2, "probe-todo"],
  ["jump", 2, "probe-todo"],
  ["mixed", 0, "probe-todo"],
  ["mixed", 2, "probe-todo"],
  ["stale", 0, "probe-todo"],
  ["stale control", 0, "probe-todo"],
  ["invalid", 0, "probe-todo"],
  ["late third", 0, "probe-todo"],
  ["no movement", 0, "probe-todo"],
  ["always smooth", 0, "probe-todo"],
  ["always smooth", 4, "probe-todo"],
] as const)(
  "measures DECSCLM scroll cadence (%s, report %s, %s, %s)",
  async (behavior, ps, expected, app = "other 1") => {
    let clock = 0
    let smooth = false
    let remaining = 0
    let row = -1
    let trials = 0
    let longScrolls = 0
    const source: Partial<TermProbeSource> = {
      backendName: app.split(" ")[0],
      backendVersion: app.split(" ")[1],
      now: () => clock,
      captureKind: "pixels",
      captureGeometry: {
        geometry: { cellWidth: 8, cellHeight: 16, textWidth: 640, textHeight: 384 },
        source: "measured by complete raster calibration",
        sentinel: { form: "basic", rgb: [181, 0, 181] },
      },
      queryWithSentinel: async (_, pattern) => {
        const reported = behavior === "changed reply" && smooth ? 0 : ps === 2 && smooth ? 1 : ps
        return reported === null ? null : pattern.exec(`\x1b[?4;${reported}$y`)
      },
      write: (text) => {
        if (text.includes("\x1b[?4h")) smooth = true
        if (text.includes("\x1b[?4l")) smooth = false
        if (text.includes("\x1b[2J")) row = -1
        if (text.includes("\x1b[45m ") && behavior !== "missing marker") row = 23
        const lines = text.split("\n").length - 1
        if (lines === 9 && smooth) trials++
        if (lines > 100) {
          longScrolls++
          const drawn =
            behavior === "jump, each line drawn" || (behavior === "jump, times unclear" && longScrolls === 2)
          clock += behavior === "jump, tiny times" ? (smooth ? 10 : 2) : smooth && drawn ? 120 : 15
        } else if (behavior !== "no movement") remaining += lines
      },
      queryCursorPosition: async () =>
        behavior === "jump, no answer after the lines" && longScrolls > 0 ? null : { row: 24, col: 1 },
      capture: async ({ role, label }) => {
        clock += behavior === "late third" && trials === 3 ? 251 : behavior === "jump at limit" ? 250 : 100
        const step =
          (behavior === "always smooth" && label.endsWith(": scroll")) ||
          (smooth && (behavior === "smooth" || (behavior === "mixed" && trials === 2)))
            ? Math.min(3, remaining)
            : remaining
        row -= step
        remaining -= step
        const stale = behavior === "stale" || (behavior === "stale control" && label.includes("paced control"))
        const capturedAt = stale ? clock - 101 : behavior === "invalid" ? NaN : clock
        return {
          kind: "pixels",
          role,
          label,
          capturedAt,
          ref: `frame:${clock}`,
          located: row < 0 ? null : { box: { x: 2, y: 2 + 16 * row, width: 8, height: 16 }, pixels: 128 },
        }
      },
    }
    if (behavior !== "jump") {
      let key = ""
      source.input = { injectKey: async (text) => void (key = text), injectClick: async () => {} }
      source.readInput = async (pattern, _timeoutMs, inject) => {
        await inject?.()
        return behavior === "jump, key is lost" ? null : pattern.exec(key)
      }
    }
    const callback = await modesProbes.find((item) => item.id === "modes.decsclm")!.term!(source as TermProbeSource)
    expect(callback.observation?.outcome ?? callback.tests?.[0]?.status).toBe(expected)
    if (behavior === "jump, key arrives" && expected === "unsupported")
      expect(callback.response).toContain("src/terminal/modes.zig:367")
    if (behavior === "jump, key arrives" && expected === "probe-todo")
      expect(callback.tests?.[0]?.reason).toMatch(/names mode 4, .* about as long .*15 ms on, 15 ms off/)
    if (behavior === "jump, each line drawn")
      expect(callback.observation?.note).toBe("With the mode on, the text moves one line at a time.")
    // The record names the focus whether or not the app claims the mode.
    if (behavior === "jump at limit") expect(callback.response).toContain(`"focus":"a key reached the window"`)
    if (behavior === "jump" && ps === 0) expect(callback.response).toContain(`"focus":"this run cannot press a key`)
    if (behavior === "always smooth") expect(callback.note).toContain("trial 1, mode off")
    if (expected !== "probe-todo" && ps !== 4) expect(trials).toBe(3)
    if (expected === "unsupported" && ps === 4) expect(callback.observation?.assertionType).toBe("query_reply")
    expect(smooth).toBe(false)
  },
)

it("retains unusable cursor-style reply evidence without a pixel fallback", async () => {
  const writes: string[] = []
  const sequence = "\x1bP$q q\x1b\\"
  const received = "\x1bP0$r\x1b\\"
  const callback = await ALL_PROBES.find((entry) => entry.id === "cursor.shape")!.term!({
    write: (s: string) => writes.push(s),
    queryWithSentinelOutcome: async (sent: string) => {
      expect(sent).toBe(sequence)
      return { raw: received, rawBase64: btoa(received), match: null, reason: "timeout" }
    },
  } as unknown as TermProbeSource)
  expect(writes).toEqual(["\x1b[6 q", "\x1b[0 q"])
  expect(callback).toHaveProperty("replyFailureTestIds", ["criterion"])
  const stored = record(
    withReplyFailureEvidence("cursor.shape", callback, {
      producer: "TTY",
      attempts: [{ sequence, received, timeoutMs: 37, match: null, reason: "timeout" }],
    }),
  )
  expect(stored.status).toBe("probe-invalid")
  expect(stored.reason).toContain("no usable DECRQSS cursor-style reply")
  expect(stored.tests[0]?.replyFailure).toEqual({
    producer: "TTY",
    attempts: [{ sent: sequence, received, timeoutMs: 37, matchState: "timeout" }],
  })
  expect(stored).not.toHaveProperty("replyFailureTestIds")
})

it.each([6, 2])("leaves App cursor shape open when DECRQSS alone reports %i", async (style) => {
  const writes: string[] = []
  const probe = ALL_PROBES.find((entry) => entry.id === "cursor.shape")!
  const raw = `\x1bP1$r${style} q\x1b\\`
  const callback = await probe.term!({
    write: (text: string) => writes.push(text),
    queryWithSentinelOutcome: async (sequence: string, pattern: RegExp) => {
      expect(sequence).toBe("\x1bP$q q\x1b\\")
      return { raw, rawBase64: btoa(raw), match: pattern.exec(raw), reason: "reply" }
    },
  } as unknown as TermProbeSource)
  expect(writes).toEqual(["\x1b[6 q", "\x1b[0 q"])
  expect(callback.pass).toBe(false)
  const stored = record(callback, probe.id)
  expect(stored.status).toBe("probe-todo")
  expect(stored.reason).toContain(`DECRQSS reported cursor style ${style} after CSI 6 SP q`)
  expect(stored.reason).toContain("no screenshot measured the cursor shape")
})

it("retains each query's own state when a failed query is followed by a matching cleanup reply", () => {
  const result = withReplyFailureEvidence("cursor.fixture", replyFailure("no parsable cursor position reply"), {
    producer: "TTY",
    attempts: [
      { sequence: "\x1b[6n", received: "\x1b[1;1R", timeoutMs: 41, match: ["\x1b[1;1R", "1", "1"], reason: "reply" },
      { sequence: "\x1b[6n", received: "garbage", timeoutMs: 37, match: null, reason: "timeout" },
      { sequence: "\x1b[6n", received: "\x1b[2;3R", timeoutMs: 53, match: ["\x1b[2;3R", "2", "3"], reason: "reply" },
    ],
  })
  expect(result.tests?.[0]).toMatchObject({
    id: "criterion",
    status: "probe-invalid",
    reason: "no parsable cursor position reply",
    replyFailure: {
      producer: "TTY",
      attempts: [
        { sent: "\x1b[6n", received: "\x1b[1;1R", timeoutMs: 41, matchState: "matched" },
        { sent: "\x1b[6n", received: "garbage", timeoutMs: 37, matchState: "timeout" },
        { sent: "\x1b[6n", received: "\x1b[2;3R", timeoutMs: 53, matchState: "matched" },
      ],
    },
  })
})

it.each([
  {
    kind: "cursor",
    result: () => unmeasuredCellResult(null, "changed cells"),
    reason: "no parsable cursor position reply",
  },
  { kind: "DECRPM", result: () => decrpmResult(null, 7), reason: "no usable DECRPM reply" },
])("marks an erased $kind reading without asserting silence", ({ result, reason }) => {
  const callback = result()
  expect(callback).toHaveProperty("replyFailureTestIds", ["criterion"])
  expect(callback.tests?.[0]).toMatchObject({ status: "probe-invalid", reason: expect.stringContaining(reason) })
  expect(callback.tests?.[0]?.reason).toContain("the public projection returned null and retained no bytes")
})

it.each([
  {
    producer: "TTY" as const,
    attempts: [{ sequence: "\x1b[6n", received: "", timeoutMs: 37, match: null, reason: "timeout" as const }],
    expected: {
      producer: "TTY" as const,
      attempts: [{ sent: "\x1b[6n", received: null, timeoutMs: 37, matchState: "timeout" as const }],
    },
  },
  {
    producer: "headless" as const,
    attempts: [{ sequence: "\x1b[6n", received: "\x1b?", timeoutMs: null }],
    expected: {
      producer: "headless" as const,
      attempts: [{ sent: "\x1b[6n", received: "\x1b?", timeoutMs: null, matchState: "no-match" as const }],
    },
  },
  {
    producer: "TTY" as const,
    attempts: [
      { sequence: "\x1b[6n", received: "\x1b[?1;2c", timeoutMs: 37, match: null, reason: "sentinel" as const },
    ],
    expected: {
      producer: "TTY" as const,
      attempts: [{ sent: "\x1b[6n", received: "\x1b[?1;2c", timeoutMs: 37, matchState: "no-match" as const }],
    },
  },
  {
    producer: "TTY" as const,
    attempts: [],
    expected: { producer: "TTY" as const, attempts: [] },
  },
  {
    producer: "headless" as const,
    attempts: [],
    expected: { producer: "headless" as const, attempts: [] },
  },
])("retains only explicitly marked $producer failure evidence", (evidence) => {
  const { expected } = evidence
  const callback = replyFailure("No cursor reply")
  const unrelated = { id: "setup", status: "probe-invalid" as const, reason: "Fixture not established" }
  callback.tests.push(unrelated)
  const result = withReplyFailureEvidence("cursor.position-report", callback, evidence)
  expect(result.tests?.[0]).toMatchObject({ id: "criterion", status: "probe-invalid" })
  expect(result.tests?.[0]?.reason).toBe("No cursor reply")
  expect(result.tests?.[0]?.replyFailure).toEqual(expected)
  expect(result.tests?.[1]).toBe(unrelated)
  const unmarked: ProbeCallbackResult = { pass: false, tests: [unrelated] }
  expect(withReplyFailureEvidence("cursor.position-report", unmarked, evidence)).toBe(unmarked)
  expect(callback.tests[0].reason).toBe("No cursor reply")
})

it("names a callback defect instead of ignoring an invalid reply marker", () => {
  // An execution-only callback can only name an open or invalid test, so the marker check is proved through a
  // measured result that carries no tests at all: the marker must name a row that exists.
  const measured = {
    pass: false,
    observation: { outcome: "inconclusive" as const, assertionType: "query_reply" as const },
    replyFailureTestIds: ["criterion"],
  }
  expect(() => withReplyFailureEvidence("device.geometry", measured, { producer: "TTY", attempts: [] })).toThrow(
    /device\.geometry.*criterion.*open or invalid/,
  )
  const markedCoverage = {
    pass: false,
    notTested: { reason: "no-semantic-observable" as const, noObservable: "test fixture" },
    replyFailureTestIds: ["criterion"],
  }
  // @ts-expect-error Coverage cannot carry failure-evidence intent, even via structural assignment.
  const forbiddenCoverage: NotTestedCoverageResult = markedCoverage
  void forbiddenCoverage
})

// An unavailable read method stays open (@cto 91ec1211): the probe ran and nothing was readable here, so the row
// must not count as a broken probe. The formatter still attaches the producer's evidence, and fixture breakage
// keeps probe-invalid, so the two classes never merge.
it("keeps a read-method gap open while a broken fixture stays invalid", () => {
  const gap = withReplyFailureEvidence(
    "input.mouse-1000",
    methodUnavailable("Mouse tracking effect needs owned click injection and input readback"),
    {
      producer: "TTY",
      attempts: [{ sequence: "\x1b[?1000h", received: "", timeoutMs: 37, match: null, reason: "timeout" }],
    },
  )
  const open = recordExecutedProbe({
    featureId: "input.mouse-1000",
    assertions: [],
    tests: gap.tests,
    attempt: { scope: "probe", startedAt: "2026-11-13T00:00:00.000Z" },
  })
  expect(open.status).toBe("probe-todo")
  expect(open.reason).toBe("Mouse tracking effect needs owned click injection and input readback")
  expect(open.tests[0]?.replyFailure).toEqual({
    producer: "TTY",
    attempts: [{ sent: "\x1b[?1000h", received: null, timeoutMs: 37, matchState: "timeout" }],
  })
  const broken = recordExecutedProbe({
    featureId: "input.mouse-1000",
    assertions: [],
    tests: replyFailure("Cursor shape fixture CPR did not locate row 2 column 3").tests,
    attempt: { scope: "probe", startedAt: "2026-11-13T00:00:00.000Z" },
  })
  expect(broken.status).toBe("probe-invalid")
})

it("resolves explicit probe IDs once in catalogue order with typed invalid and empty outcomes", () => {
  const first = ALL_PROBES[0]!
  const second = ALL_PROBES[1]!
  expect(resolveProbeIds([second.id, first.id])).toEqual({ result: "resolved", probes: [first, second] })
  expect(resolveProbeIds([])).toEqual({ result: "empty", probes: [] })
  expect(resolveProbeIds([first.id, "unknown", first.id, "unknown"])).toEqual({
    result: "invalid",
    unknownIds: ["unknown"],
    duplicateIds: [first.id, "unknown"],
  })
})

// AC3: callbacks alone cannot preserve an empty/pre-start attempt or distinguish it from legacy absence.
it.each([
  { ids: [], result: "empty" },
  { ids: ["selected"], result: "failed", error: "original\ntransport error" },
  { ids: ["selected"], result: "cancelled", error: "SIGINT", startedAt: attempt.startedAt },
  { ids: ["selected"], result: "completed", startedAt: attempt.startedAt, hostInputs: { clipboard: "not-supplied" } },
] satisfies CollectorAttempt[])("retains selected intent and $result without inventing output", (collection) => {
  const draft = initializeRunDraft({
    runId: "selected-attempt",
    sourceRevision: "1".repeat(40),
    source: { kind: "live" },
    intendedSubject: { kind: "term", id: "kitty" },
    manifest: {
      schemaVersion: 4,
      probeHash: "subset-suite",
      adapterVersion: "3",
      catalogIds: ["selected", "untouched"],
      probes: { term: ["selected", "untouched"], lib: [], mux: [] },
    },
  })
  recordCollectorSelection(draft, collection.ids)
  recordCollectorAttempt(draft, collection)
  expect(readCollectorSelection(draft.rawReplies)?.ids).toEqual(collection.ids)
  expect(readCollectorAttempt(draft.rawReplies)).toEqual(collection)
  expect(draft.results.map((result) => result.attempt)).toEqual([{ scope: "none" }, { scope: "none" }])
  // Raw-row acceptance: run-level selection alone cannot explain an untouched row.
  for (const result of draft.results) {
    expect(result.reason).toMatch(
      collection.ids.some((id) => id === result.featureId) ? /has not started/i : /not selected/i,
    )
  }
  expect(draft.runId).toBe("selected-attempt")
  // The accepted raw contract must be stable when native dispatch records the same schedule again.
  const retained = JSON.stringify(draft)
  recordCollectorSelection(draft, collection.ids)
  expect(JSON.stringify(draft)).toBe(retained)
})

it("keeps legacy absence distinct from malformed or newly completed collection evidence", () => {
  expect(readCollectorSelection({})).toBeUndefined()
  expect(readCollectorAttempt({})).toBeUndefined()
  const legacy = { ids: ["selected"], startedAt: attempt.startedAt }
  expect(readCollectorAttempt({ "collector.collectionAttempt": JSON.stringify(legacy) })).toEqual(legacy)
  expect(() => readCollectorSelection({ "collector.selection": "broken JSON" })).toThrow("collector.selection")
  expect(() =>
    readCollectorAttempt({ "collector.collectionAttempt": JSON.stringify({ ids: [], result: "completed" }) }),
  ).toThrow("recorded start")
})
// #45070: an explicit list must say which cohort ids it omitted, and a stored run without a source is named.
it("records a selection's source and the cohort ids an explicit list omits", () => {
  const cohort = ["sgr.reset", "sgr.italic", "sgr.hidden"]
  const fresh = () =>
    initializeRunDraft({
      runId: "provenance",
      sourceRevision: "1".repeat(40),
      source: { kind: "live" },
      intendedSubject: { kind: "term", id: "alacritty" },
      manifest: {
        schemaVersion: 4,
        probeHash: "provenance-suite",
        adapterVersion: "3",
        catalogIds: cohort,
        probes: { term: cohort, lib: [], mux: [] },
      },
    })
  const full = fresh()
  recordCollectorSelection(full, cohort)
  expect(readCollectorSelection(full.rawReplies)).toEqual({ ids: cohort, source: "cohort" })
  expect(describeCollectorSelection(readCollectorSelection(full.rawReplies)!)).toBe("cohort, 3 ids")
  const explicit = fresh()
  recordCollectorSelection(explicit, ["sgr.reset", "sgr.italic"], cohort)
  expect(readCollectorSelection(explicit.rawReplies)).toEqual({
    ids: ["sgr.reset", "sgr.italic"],
    source: "explicit",
    cohortMissingIds: ["sgr.hidden"],
  })
  expect(describeCollectorSelection(readCollectorSelection(explicit.rawReplies)!)).toBe(
    "explicit, 2 of 3, missing sgr.hidden",
  )
  // A run recorded before the source existed reads unknown, never an inferred cohort.
  const legacy = { ...full.rawReplies }
  delete legacy["collector.selectionSource"]
  expect(readCollectorSelection(legacy)).toEqual({ ids: cohort, source: "unknown" })
  expect(describeCollectorSelection(readCollectorSelection(legacy)!)).toMatch(/source unknown/)
  // A malformed source is refused by name rather than guessed.
  expect(() => readCollectorSelection({ ...full.rawReplies, "collector.selectionSource": "guess" })).toThrow(
    "collector.selectionSource",
  )
})
// Full-catalog drafts previously let a failed subset dispatch mark unscheduled capabilities failed.
it("records collection failure only for delegated unfinished IDs", () => {
  const draft = initializeRunDraft({
    runId: "subset",
    sourceRevision: "1".repeat(40),
    source: { kind: "live" },
    intendedSubject: { kind: "term", id: "kitty" },
    manifest: {
      schemaVersion: 4,
      probeHash: "subset-suite",
      adapterVersion: "3",
      catalogIds: ["selected", "unscheduled", "unimplemented", "decided"],
      probes: { term: ["selected", "unscheduled", "decided"], lib: [], mux: [] },
    },
  })
  const decided = {
    ...draft.results[3]!,
    status: "supported" as const,
    attempt,
    tests: [{ id: "criterion", status: "supported" as const, attempt }],
  }
  draft.results[3] = decided
  recordCollectionFailure(draft, attempt.startedAt, "transport broke", ["selected", "decided"])
  expect(draft.results.map((result) => result.status)).toEqual([
    "probe-invalid",
    "probe-todo",
    "probe-todo",
    "supported",
  ])
  expect(draft.results[0]?.attempt).toEqual({
    scope: "collection",
    startedAt: attempt.startedAt,
    diagnosticRef: "collector.failure",
  })
  expect(draft.results[1]?.attempt).toEqual({ scope: "none" })
  expect(draft.results[2]?.attempt).toEqual({ scope: "none" })
  expect(draft.results[3]).toBe(decided)
  // Raw selection must preserve attempted results while a still-unstarted native schedule changes.
  const failed = structuredClone(draft.results[0])
  recordCollectorSelection(draft, ["unscheduled"])
  expect(draft.results[0]).toEqual(failed)
  expect(draft.results[3]).toBe(decided)
  expect(draft.results[1]!.reason).toMatch(/has not started/i)
  expect(draft.results[2]!.reason).toMatch(/not selected/i)
  recordCollectorSelection(draft, ["unimplemented"])
  expect(draft.results[1]!.reason).toMatch(/not selected/i)
  expect(draft.results[2]!.reason).toMatch(/has not started/i)
})
const frames: ObservationFrame[] = [
  {
    role: "control",
    label: "normal glyph",
    ref: `sha256:${"a".repeat(64)}`,
    capturedAt: 1,
    regionRectangle: { x: 0, y: 0, width: 10, height: 20 },
  },
  {
    role: "target",
    label: "bold glyph",
    ref: `sha256:${"b".repeat(64)}`,
    capturedAt: 2,
    regionRectangle: { x: 0, y: 26, width: 10, height: 20 },
  },
]
const record = (callback: ProbeCallbackResult, featureId = "sgr.bold") =>
  recordExecutedProbe({
    featureId,
    attempt,
    rawReplyRef: featureId,
    ...(callback.observation && {
      observation: { ...callback.observation, featureId, rawReplyRef: featureId },
    }),
    tests: callback.tests,
    criterionBranch: callback.criterionBranch,
    assertions: (callback.assertions ?? []).map((assertion) => ({
      ...assertion,
      featureId,
      rawReplyRef: featureId,
    })),
  })

const REFUSED = "\x1bP0+r\x1b\\"
it.each<{ name: string; color: string; clipboard?: string; status: string }>([
  { name: "\x1bP0+r\x1b\\", color: "\x1b[?62c", status: "probe-todo" },
  { name: "\x1bP0+r\x1b\\", color: "\x1bP1+r436f=323536\x1b\\", status: "supported" },
  // Zellij 0.46.1: Ms is asked only after both refusals, and its value decides.
  { name: REFUSED, color: REFUSED, clipboard: "\x1bP1+r4d73=1b5d35323b\x1b\\", status: "supported" },
  { name: REFUSED, color: REFUSED, clipboard: REFUSED, status: "probe-todo" },
  { name: REFUSED, color: REFUSED, clipboard: "\x1b[?62c", status: "probe-todo" },
  { name: "\x1b[?62c", color: "\x1b[?62c", status: "unsupported" },
])("records XTGETTCAP name, color and clipboard replies as $status", async ({ name, color, clipboard, status }) => {
  const probe = deviceProbes.find(({ id }) => id === "device.xtgettcap")!
  const callback = await probe.term!({
    queryWithSentinelOutcome: async (query: string, pattern: RegExp) => {
      const raw = query.includes("544e") ? name : query.includes("436f") ? color : clipboard
      if (raw === undefined) throw new Error("asked for Ms although TN and Co were not both refused")
      const match = pattern.exec(raw)
      return {
        raw,
        rawBase64: btoa(raw),
        match,
        ...(match ? { reason: "reply" } : { reason: "sentinel", sentinel: { atMs: 1, graceMs: 20 } }),
      }
    },
  } as unknown as TermProbeSource)
  expect(JSON.parse(callback.response!)).toEqual([name, color, ...(clipboard === undefined ? [] : [clipboard])])
  expect(record(callback, probe.id).status).toBe(status)
})

// Existing callback tests checked statuses, but did not pass these native fallbacks through the
// recorder. Removing their consumed observations must preserve the old persisted reason exactly.
it("preserves producer-specific native geometry refusal reasons without appending to query failures", async () => {
  const rows = [
    sgrProbe("fixture.sgr", "\x1b[1m", () => true),
    ...sgrProbes,
    ...extensionsProbes,
    ...deviceProbes,
    ...modesProbes,
    ...resetProbes,
  ]
  const cases = [
    ["fixture.sgr", "Cursor advance does not verify SGR styling", 2],
    ["sgr.underline-color-indexed", "SGR 58:5:2 (colon form); Cursor advance does not verify SGR styling", 2],
    [
      "sgr.underline-color-reset",
      "SGR 59 after setup SGR 58:2::255:0:128 (colon form); Cursor advance does not verify the reset rendered",
      3,
    ],
    ["sgr.selective-reset.bold", "Cursor advance does not verify SGR reset", 3],
    [
      "extensions.truecolor",
      "extensions.truecolor: SGR 38;2;255;128;0 (semicolon form); SGR 38;2;17;97;201 (semicolon form) is the secondary contrasting library sample; SGR was consumed; RGB cell color was not measured",
      2,
    ],
    ["extensions.osc720-scroll-up", "Scrollback viewport was not measured", 2],
    ["extensions.osc8", "Cursor movement cannot verify OSC 8 link metadata or click behavior", 2],
    ...["xtpushsgr", "xtpopsgr", "xtsave", "xtrestore", "xtpushcolors", "xtpopcolors"].map(
      (name) => [`modes.${name}`, "Cursor responsiveness does not measure saved/restored state", 2] as const,
    ),
    ["reset.sgr", "Cursor advance does not measure SGR styling after reset", 2],
  ] as const
  // 34675 (@cto go-r2-1341): on a pixel run, an arm whose own pixel reading is the missing one now raises the named
  // FrameUnavailable diagnostic instead of returning the note. A text-cells run, and the arms whose missing reading
  // is not pixels (OSC 720 viewport, OSC 8 click), keep the note exactly as before.
  const notPixelCaused = new Set(["extensions.osc720-scroll-up", "extensions.osc8"])
  for (const [id, priorNote, col] of cases) {
    const term = rows.find((row) => row.id === id)?.term
    if (!term) throw new Error(`Missing native callback ${id}`)
    for (const runCaptureKind of [undefined, "pixels", "text-cells"] as const) {
      for (const refusal of [undefined, "", "calibration G"]) {
        const label = `${id}: ${String(refusal)} ${String(runCaptureKind)}`
        const run = term({
          rows: 24,
          cols: 80,
          write() {},
          captureGeometryRefusal: refusal,
          runCaptureKind,
          queryCursorPosition: async () => ({ row: 1, col }),
          queryWithSentinelOutcome: async () => ({ reason: "timeout", raw: "", match: null }),
        } as unknown as TermProbeSource)
        if (refusal && runCaptureKind !== "text-cells" && !notPixelCaused.has(id)) {
          await expect(run, label).rejects.toMatchObject({
            name: "FrameUnavailable",
            message: expect.stringContaining(`this run refused capture geometry: ${refusal}`),
          })
          continue
        }
        const callback = await run
        expect(record(callback).reason, label).toBe(
          `${priorNote}${refusal ? `; Pixel capture unavailable: ${refusal}` : ""}`,
        )
        expect(record(callback).status, id).toBe("probe-todo")
        expect(callback.observation, id).toBeUndefined()
      }
    }
  }
  // 34698 (@cto 8df7c6d0): reset.sgr's control must finish at row 1, column 2. A reply at the wrong row or column
  // is an independent failed control: it keeps the ordinary note and never takes the capture-refused attribution,
  // whether or not this run refused capture geometry.
  const resetTerm = rows.find((row) => row.id === "reset.sgr")!.term!
  for (const wrongAt of [
    { row: 1, col: 9 },
    { row: 9, col: 2 },
  ]) {
    for (const runCaptureKind of [undefined, "pixels", "text-cells"] as const) {
      for (const refusal of [undefined, "calibration G"]) {
        const label = `reset.sgr at ${wrongAt.row};${wrongAt.col}: ${String(refusal)} ${String(runCaptureKind)}`
        const callback = await resetTerm({
          rows: 24,
          cols: 80,
          write() {},
          captureGeometryRefusal: refusal,
          runCaptureKind,
          queryCursorPosition: async () => wrongAt,
          queryWithSentinelOutcome: async () => ({ reason: "timeout", raw: "", match: null }),
        } as unknown as TermProbeSource)
        expect(record(callback), label).toMatchObject({
          status: "probe-todo",
          reason: `Cursor advance does not measure SGR styling after reset${refusal ? `; Pixel capture unavailable: ${refusal}` : ""}`,
        })
      }
    }
  }
  const term = sgrProbes.find((row) => row.id === "sgr.underline-color-indexed")!.term!
  const wrong = await term({
    rows: 24,
    cols: 80,
    write() {},
    captureGeometryRefusal: "calibration G",
    queryCursorPosition: async () => ({ row: 1, col: 9 }),
    queryWithSentinelOutcome: async () => ({ reason: "timeout", raw: "", match: null }),
  } as unknown as TermProbeSource)
  expect(record(wrong)).toMatchObject({
    status: "probe-invalid",
    reason: "SGR 58:5:2 (colon form); Cursor advance does not verify SGR styling",
  })
  for (const [id, col, reason] of [
    [
      "sgr.underline-color-reset",
      9,
      "SGR 59 after setup SGR 58:2::255:0:128 (colon form); Cursor advance does not verify the reset rendered",
    ],
    ["sgr.selective-reset.bold", 9, "Cursor did not reach the expected position"],
    [
      "fixture.sgr",
      null,
      "no parsable cursor position reply; the public projection returned null and retained no bytes",
    ],
    [
      "sgr.underline-color-indexed",
      null,
      "SGR 58:5:2 (colon form); no parsable cursor position reply; the public projection returned null and retained no bytes",
    ],
    [
      "sgr.underline-color-reset",
      null,
      "SGR 59 after setup SGR 58:2::255:0:128 (colon form); no parsable cursor position reply; the public projection returned null and retained no bytes",
    ],
    [
      "sgr.selective-reset.bold",
      null,
      "no parsable cursor position reply; the public projection returned null and retained no bytes",
    ],
    [
      "modes.xtpushsgr",
      null,
      "no parsable cursor position reply; the public projection returned null and retained no bytes",
    ],
    ["reset.sgr", null, "no parsable cursor position reply; the public projection returned null and retained no bytes"],
  ] as const) {
    const callback = await rows.find((row) => row.id === id)!.term!({
      rows: 24,
      cols: 80,
      write() {},
      captureGeometryRefusal: "calibration G",
      queryCursorPosition: async () => (col === null ? null : { row: 1, col }),
      queryWithSentinelOutcome: async () => ({ reason: "timeout", raw: "", match: null }),
    } as unknown as TermProbeSource)
    expect(record(callback), id).toMatchObject({ status: "probe-invalid", reason })
  }
  const helperWrong = await rows[0]!.term!({
    rows: 24,
    cols: 80,
    write() {},
    captureGeometryRefusal: "calibration G",
    queryCursorPosition: async () => ({ row: 1, col: 9 }),
  } as unknown as TermProbeSource)
  expect(helperWrong.pass).toBe(false)
  expect(record(helperWrong)).toMatchObject({
    status: "probe-todo",
    reason: "Cursor advance does not verify SGR styling; Pixel capture unavailable: calibration G",
  })
})

it("keeps native missing-observation note overrides and prompt consumption branches exact", async () => {
  for (const id of ["extensions.osc8", "device.xtwinops-22", "device.xtwinops-23"]) {
    const term = [...extensionsProbes, ...deviceProbes].find((row) => row.id === id)?.term
    if (!term) throw new Error(`Missing native callback ${id}`)
    for (const pos of [null, { row: 1, col: 2 }]) {
      // OSC8 has its own observation note when CPR is present; the title-stack callbacks never did.
      if (id === "extensions.osc8" && pos) continue
      for (const refusal of [undefined, "calibration G"]) {
        const callback = await term({
          rows: 24,
          cols: 80,
          write() {},
          captureGeometryRefusal: refusal,
          queryCursorPosition: async () => pos,
        } as unknown as TermProbeSource)
        expect(record(callback)).toMatchObject({
          status: "probe-todo",
          reason: refusal ? `Pixel capture unavailable: ${refusal}` : callback.note,
        })
      }
    }
  }
  const prompt = extensionsProbes.find((row) => row.id === "extensions.osc133-a")!.term!
  for (const pos of [null, { row: 1, col: 1 }]) {
    const callback = await prompt({
      write() {},
      captureGeometryRefusal: "calibration G",
      queryCursorPosition: async () => pos,
    } as unknown as TermProbeSource)
    expect(record(callback)).toMatchObject(
      pos
        ? {
            status: "probe-todo",
            reason:
              "Marker consumption was not confirmed; shell prompt integration was not observed; Pixel capture unavailable: calibration G",
          }
        : { status: "probe-invalid", reason: "No cursor reply after semantic prompt marker" },
    )
  }
  const libPrompt = extensionsProbes.find((row) => row.id === "extensions.osc133-a")!.lib!
  const libCallback = await libPrompt({
    feed() {},
    getCursor: () => ({ x: 0, y: 0 }),
    getCell: () => ({ char: "X" }),
    capabilities: { extensions: new Set<string>() },
    captureGeometryRefusal: "calibration G",
    randomUUID: () => globalThis.crypto.randomUUID(),
  } as unknown as LibProbeSource)
  expect(record(libCallback)).toMatchObject({
    status: "probe-todo",
    reason: "Marker was consumed; shell prompt integration was not observed",
  })
})

it("preserves native callback note fallback for unmeasured widths and TERM_FEATURES", async () => {
  // These native callbacks retained no deciding cells. Their final failure reason previously
  // came from callback.note; status-only fixtures miss that producer-to-recorder loss.
  // OSC22 uses selected-shape replies now; extensions-osc22-app.test.ts owns its silent cases.
  for (const id of ["editing.decsace"]) {
    const term = [...extensionsProbes, ...editingProbes].find((row) => row.id === id)?.term
    if (!term) throw new Error(`Missing native callback ${id}`)
    const missing = await term({
      write() {},
      queryCursorPosition: async () => null,
    } as unknown as TermProbeSource)
    expect(missing).toHaveProperty("replyFailureTestIds", ["criterion"])
    expect(record(missing)).toMatchObject({
      status: "probe-invalid",
      reason: expect.stringMatching(
        /^no parsable cursor position reply after .*; the public projection returned null and retained no bytes$/,
      ),
    })
  }
  for (const row of unicodeProbes) {
    if (!["unicode.east-asian-ambiguous", "unicode.grapheme-cursor"].includes(row.id)) continue
    if (!row.term) continue
    const callback = await row.term({
      cols: 80,
      locale: () => "en_US.UTF-8",
      measureRenderedWidth: async () => ({ kind: "no-reply", step: "sample" }) as const,
    } as unknown as TermProbeSource)
    expect(record(callback)).toMatchObject({
      status: "probe-todo",
      reason: "sample width: no cursor-position readback at sample",
    })
  }
  const callback = await deviceProbes.find((row) => row.id === "device.term-features")!.term!({} as TermProbeSource)
  expect(callback.notTested).toEqual({
    reason: "no-semantic-observable",
    noObservable: "terminal child environment",
  })
  expect(
    recordExecutedProbe({
      featureId: "device.term-features",
      attempt,
      rawReplyRef: "device.term-features",
      assertions: [],
      coverage: {
        featureId: "device.term-features",
        ...callback.notTested!,
        rawReplyRef: "device.term-features",
      },
    }),
  ).toMatchObject({ status: "probe-todo", reason: "terminal child environment" })
  for (const id of ["unicode.wrap-boundary", "unicode.tab-stops"]) {
    const term = unicodeProbes.find((row) => row.id === id)?.term
    if (!term) throw new Error(`Missing native callback ${id}`)
    const missing = await term({
      rows: 24,
      cols: 80,
      write() {},
      queryCursorPosition: async () => null,
    } as unknown as TermProbeSource)
    expect(record(missing)).toMatchObject({
      status: "probe-invalid",
      reason: "no parsable cursor position reply; the public projection returned null and retained no bytes",
    })
  }
})

it.each([
  [[1, 61], [1, 63], null, "probe-todo"],
  [[1, 61], [2, 2], [1, 61], "unsupported"],
  [[1, 61], [2, 2], [2, 3], "supported"],
] as const)("wide wrap grades only after the ASCII edge control (%s, %s, %s)", async (edge, ascii, wide, status) => {
  const wrap = unicodeProbes.find((row) => row.id === "unicode.wrap-boundary")?.term
  if (!wrap) throw new Error("Missing wide-wrap callback")
  const positions = [edge, ascii, wide]
  const callback = await wrap({
    rows: 24,
    cols: 61,
    write() {},
    queryCursorPosition: async () => {
      const pos = positions.shift()
      return pos ? { row: pos[0], col: pos[1] } : null
    },
  } as TermProbeSource)
  const featureId = "unicode.wrap-boundary"
  const recorded = callback.notTested
    ? recordExecutedProbe({ featureId, attempt, coverage: { ...callback.notTested, featureId }, assertions: [] })
    : record(callback, featureId)
  expect(recorded.status).toBe(status)
})

// @failure unicode.tab-stops took any position but column 10 for a missing tab, so the late answer of the row before
//   it read as Unsupported (#34529).
it.each([
  ["the tab reaches the stop", [1, 2], [1, 10], "supported"],
  ["the tab does nothing", [1, 2], [1, 3], "unsupported"],
  ["the tab runs to the right edge", [1, 2], [1, 80], "unsupported"],
  ["another row's position answers for the letter", [2, 3], [1, 2], "probe-todo"],
  ["the letter's position answers for the tab", [1, 2], [1, 2], "probe-todo"],
  ["another row's position answers for the tab", [1, 2], [2, 10], "probe-todo"],
] as const)("tab stops grade only positions that fit the two letters: %s", async (_case, letter, tab, status) => {
  const positions = [letter, tab]
  const callback = await unicodeProbes.find((row) => row.id === "unicode.tab-stops")!.term!({
    rows: 24,
    cols: 80,
    write() {},
    queryCursorPosition: async () => {
      const [row, col] = positions.shift()!
      return { row, col }
    },
  } as unknown as TermProbeSource)
  const featureId = "unicode.tab-stops"
  const recorded = callback.notTested
    ? recordExecutedProbe({
        featureId,
        attempt,
        coverage: { ...callback.notTested, featureId, rawReplyRef: featureId },
        assertions: [],
      })
    : record(callback, featureId)
  expect(recorded.status).toBe(status)
  if (status === "unsupported") expect(callback.note).toContain("A alone ended at col 2")
})

// Tab and checksum replies publish
// explicit reply failures, so their reason is independent of the callback note.
it("preserves explicit tab and checksum reply failures", async () => {
  for (const [id, startCol] of [
    ["text.cht", 1],
    ["text.cbt", 21],
  ] as const) {
    const term = textProbes.find((row) => row.id === id)?.term
    if (!term) throw new Error(`Missing native callback ${id}`)
    let reads = 0
    const callback = await term({
      cols: 80,
      write() {},
      queryCursorPosition: async () => (++reads === 1 ? { row: 1, col: startCol } : null),
    } as unknown as TermProbeSource)
    expect(reads).toBe(2)
    expect(record(callback)).toMatchObject({
      status: "probe-invalid",
      reason: "no parsable cursor position reply; the public projection returned null and retained no bytes",
    })
  }
  const checksum = editingProbes.find((row) => row.id === "editing.decrqcra")!
  const native = await checksum.term!({
    write() {},
    queryOutcome: async () => ({ reason: "timeout", raw: "", match: null }),
    queryWithSentinelOutcome: async () => ({ reason: "timeout", raw: "", match: null }),
  } as unknown as TermProbeSource)
  expect(record(native)).toMatchObject({
    status: "probe-invalid",
    reason: "no usable checksum reply; the DA1 asked alone just before request 1 got no lone DA1 answer within 2000 ms",
  })
  const lib = await checksum.lib!({ feed() {}, feedCapture: () => "" } as unknown as LibProbeSource)
  expect(record(lib)).toMatchObject({ status: "probe-invalid", reason: "no usable checksum reply" })
})
// 34664 (@cto f5e2b27c): iTerm2 3.6.11 in run 44178738960 answered neither the checksum request nor the DA1 written
// beside it (sent "\x1b[1;1;1;1;1;5*y\x1b[c", received "", timeout 2000 ms), and the row read "no usable checksum
// reply" whatever the terminal did. Each graded request now gets a DA1 asked alone just before it, and a request that
// drew no byte gets one just after it; these drive the live arm and the recorder over each outcome of those controls.
const DA1_REPLY = "\x1b[?62;4;22c"
const TIMED_OUT = { reason: "timeout", raw: "", match: null }
const da1 = (raw: string | null) =>
  raw === null
    ? TIMED_OUT
    : { reason: "reply", raw, match: /\x1b\[\?[0-9;]+c/.exec(raw) ? [/\x1b\[\?[0-9;]+c/.exec(raw)![0]] : null }
const checksum = (raw: string) => ({ reason: "reply", raw, match: [raw] })
const runChecksum = async (alone: readonly (string | null)[], pair: readonly object[]) => {
  const order: string[] = []
  let a = 0
  let p = 0
  const result = await editingProbes.find((row) => row.id === "editing.decrqcra")!.term!({
    write() {},
    queryOutcome: async (sequence: string) => {
      order.push(`alone ${JSON.stringify(sequence)}`)
      return da1(alone[a++] ?? null)
    },
    queryWithSentinelOutcome: async () => {
      order.push("request")
      return pair[p++] ?? TIMED_OUT
    },
  } as unknown as TermProbeSource)
  return { order, result }
}
it("brackets a checksum request that drew no byte with DA1 asked alone, and grades only on both controls", async () => {
  // Both controls answered alone: the fenced silence, graded by the row's rule (none declared: Unsupported).
  const inert = await runChecksum([DA1_REPLY, DA1_REPLY], [])
  expect(inert.order).toEqual(['alone "\\u001b[c"', "request", 'alone "\\u001b[c"'])
  expect(inert.result.response).toBe(
    JSON.stringify({ request: 1, sent: "\x1b[1;1;1;1;1;5*y\x1b[c", da1Before: DA1_REPLY, da1After: DA1_REPLY }),
  )
  expect(inert.result.observation).toMatchObject({ outcome: "inconclusive", reason: "fenced-silence" })
  expect(record(inert.result)).toMatchObject({ status: "unsupported" })

  // The control before went unanswered: its own measured failure.
  const noBefore = await runChecksum([null], [])
  expect(noBefore.order).toEqual(['alone "\\u001b[c"', "request", 'alone "\\u001b[c"'])
  expect(record(noBefore.result)).toMatchObject({
    status: "probe-invalid",
    reason: "no usable checksum reply; the DA1 asked alone just before request 1 got no lone DA1 answer within 2000 ms",
  })

  // The control after went unanswered: named as that, never as proof the terminal stopped for good.
  const noAfter = await runChecksum([DA1_REPLY, null], [])
  expect(record(noAfter.result)).toMatchObject({
    status: "probe-invalid",
    reason:
      "no usable checksum reply; the DA1 asked alone just before request 1 answered, and the one asked after it got no answer within 2000 ms",
  })

  // A late checksum frame, or any other bytes, beside the control after: unattributed, so inconclusive.
  for (const after of [`\x1bP1!~014F\x1b\\${DA1_REPLY}`, "\x1bP1!~01"]) {
    const late = await runChecksum([DA1_REPLY, after], [])
    expect(late.result.observation).toMatchObject({ outcome: "inconclusive", reason: "invalid-reply" })
    expect(record(late.result).status).not.toBe("unsupported")
  }
})
// 34664 (@cto d0b31f18): the request's own DA1 answering alone through its window is the sentinel negative, and it
// used to grade Unsupported before the control asked just before it was consulted. A control that went unanswered
// keeps the row invalid on that branch too (f5e2b27c); a control that answered still lets the window decide.
it("grades a sentinel-only checksum request only when the DA1 asked alone before it answered", async () => {
  const sentinelOnly = { reason: "reply", raw: DA1_REPLY, match: null, sentinel: { atMs: 12, graceMs: 250 } }
  const healthy = await runChecksum([DA1_REPLY], [sentinelOnly])
  expect(healthy.order).toEqual(['alone "\\u001b[c"', "request"])
  expect(record(healthy.result)).toMatchObject({ status: "unsupported" })

  const failed = await runChecksum([null], [sentinelOnly])
  expect(failed.order).toEqual(['alone "\\u001b[c"', "request"])
  expect(failed.result.response).toBe(
    JSON.stringify({ request: 1, sent: "\x1b[1;1;1;1;1;5*y\x1b[c", da1Before: "", reply: DA1_REPLY }),
  )
  expect(record(failed.result)).toMatchObject({
    status: "probe-invalid",
    reason:
      "no usable checksum reply; the DA1 asked alone just before request 1 got no lone DA1 answer within 2000 ms; the DA1 written with the request did answer",
  })
})
// The first request was answered, so the terminal can send checksums: silence on the second is no No (#34529).
it("takes the DA1 baseline before each graded request, and a silent second request leaves nothing to compare", async () => {
  const first = checksum("\x1bP1!~014F\x1b\\")
  const second = await runChecksum([DA1_REPLY, DA1_REPLY, DA1_REPLY], [first])
  expect(second.order).toEqual(['alone "\\u001b[c"', "request", 'alone "\\u001b[c"', "request", 'alone "\\u001b[c"'])
  expect(JSON.parse(second.result.response as string)).toMatchObject({ request: 2 })
  const reason = "request 1 got its checksum and request 2 got no answer, so there are no two checksums to compare"
  expect(record(second.result)).toMatchObject({ status: "probe-invalid", reason })
  const sentinelOnly = { reason: "reply", raw: DA1_REPLY, match: null, sentinel: { atMs: 12, graceMs: 250 } }
  const answeredDa1 = await runChecksum([DA1_REPLY, DA1_REPLY], [first, sentinelOnly])
  expect(record(answeredDa1.result)).toMatchObject({ status: "probe-invalid", reason })

  const working = await runChecksum(
    [DA1_REPLY, DA1_REPLY],
    [checksum("\x1bP1!~014F\x1b\\"), checksum("\x1bP1!~0150\x1b\\")],
  )
  expect(working.order).toEqual(['alone "\\u001b[c"', "request", 'alone "\\u001b[c"', "request"])
  expect(working.result).toMatchObject({ pass: true })
})
// Prior tests only inspected the retained frames/inconclusive observation. These exercise both real
// callback branches through the production result recorder and seal boundary, where the bug lived.
it("records the actual unequal-crop comparison as PROBE INVALID despite two retained frames", () => {
  const callback = cropPositionRefusal({
    id: "sgr.bold",
    compared: frames.map((frame) => ({ role: frame.role, rectangle: frame.regionRectangle })),
    response: "measured unequal crop positions",
    frames,
    screenshotRef: frames[1]!.ref,
  })
  if (!callback) throw new Error("Expected actual crop-position refusal")
  const result = record(callback)
  expect(result.status).toBe("probe-invalid")
  expect(result.frames).toEqual(frames)
  expect(result.tests).toContainEqual(expect.objectContaining({ id: "comparison", status: "probe-invalid", attempt }))
})
it("keeps an explicit unattempted visual review TODO when the capture seals", async () => {
  let next = 0
  const callback = await sgrCaptureFrames(
    { write() {}, capture: async () => frames[next++]! } as unknown as TermProbeSource,
    "control",
    "target",
    "bold target",
    {},
    undefined,
    "normal control",
  )
  expect(callback.tests).toContainEqual(expect.objectContaining({ id: "review", status: "probe-todo" }))
  const result = record(callback)
  expect(result.status).toBe("probe-todo")
  expect(result.tests.find((check) => check.id === "review")?.attempt).toEqual({ scope: "none" })
  expect(callback.assertions?.[0]?.expected).toContain("bold target")
  expect(callback.assertions?.[0]?.observed).toContain(frames[1]!.ref)
  const draft = initializeRunDraft({
    runId: "pending-review",
    sourceRevision: "1".repeat(40),
    manifest: {
      schemaVersion: 4,
      probeHash: "explicit-check-suite",
      adapterVersion: "3",
      catalogIds: ["sgr.bold"],
      probes: { term: ["sgr.bold"], lib: [], mux: [] },
    },
    source: { kind: "live" },
    intendedSubject: { kind: "term", id: "kitty" },
  })
  draft.subject = {
    kind: "term",
    id: "kitty",
    version: "1",
    os: "macos",
    osVersion: null,
    outerTerminal: null,
    mux: null,
    config: null,
    permissions: null,
  }
  draft.identity = "unverified"
  draft.measuredAt = attempt.startedAt
  draft.origin = { kind: "collector" }
  draft.results = [result]
  expect(finalizeCollectedDraft(draft as Parameters<typeof finalizeCollectedDraft>[0]).results[0]!.status).toBe(
    "probe-todo",
  )
})

// #31740: row-emission tests cannot pin whose reason the writer synthesizes when a callback forgets its rows.
// #32060 (@cto 32ad122f rule 1): a note the writer supplied outranks that default; only a noteless row takes it.
it("keeps the writer's note, and names the writer default only without one, when a callback omits its test rows", async () => {
  let next = 0
  const aligned = frames.map((frame) => ({ ...frame, regionRectangle: frames[0]!.regionRectangle }))
  const callback = await sgrCaptureFrames(
    { write() {}, capture: async () => aligned[next++]! } as unknown as TermProbeSource,
    "control",
    "target",
    "bold target",
    {},
    undefined,
    "normal control",
  )
  if (!callback.observation) throw new Error("Expected the existing captured visual-review observation")
  expect(callback.observation?.outcome).toBe("inconclusive")
  const { tests: _omitted, ...rowless } = callback
  const note = callback.observation.note
  if (!note) throw new Error("Expected the captured visual-review observation to carry its writer note")
  const result = record(rowless)
  expect(result).toMatchObject({
    status: "probe-invalid",
    reason: note,
    tests: [{ id: "criterion", status: "probe-invalid", reason: note }],
  })
  expect(result.frames).toEqual(aligned)
  const { note: _dropped, ...noteless } = callback.observation
  expect(record({ ...rowless, observation: noteless })).toMatchObject({
    status: "probe-invalid",
    reason: "writer default: inconclusive observation without test rows; callback defect",
    tests: [
      {
        id: "criterion",
        status: "probe-invalid",
        reason: "writer default: inconclusive observation without test rows; callback defect",
      },
    ],
  })
})

// #32246: a former source-negative review site no longer grades or reviews from source; the record is the PROBE TODO
// coverage record with no observation and no review branch, whatever its stated reason.
it("keeps a former source-review parser-state result as a PROBE TODO coverage record with no observation", () => {
  const sentence = "DECCARA not honoured, extent unobservable"
  const callback = parserStateResult(false, "DECCARA applies bold", { cells: [] }, undefined, sentence)
  expect(callback.notTested).toEqual({ reason: "no-semantic-observable", noObservable: NO_SAME_PATH_CONTROL })
  expect(callback.observation).toBeUndefined()
  expect(callback.criterionBranch).toBeUndefined()
  expect(callback.tests).toBeUndefined()
})

// The existing visual-review fixture does not exercise the measured, repairable locale prerequisite.
it("keeps measured 8-bit decoding as unmet UTF-8 prerequisite TODO without inventing a review", async () => {
  const callback = await utf8DecodingRefusal(
    { utf8Decoding: async () => "8-bit" } as unknown as TermProbeSource,
    "sgr.bold",
  )
  if (!callback) throw new Error("Expected measured 8-bit prerequisite")
  const result = record(callback)
  expect(result.status).toBe("probe-todo")
  expect(result.criterionBranch).toBe("utf8-prerequisite")
  expect(result.tests).toEqual([
    expect.objectContaining({ id: "utf8-context", status: "probe-todo", attempt: { scope: "none" } }),
  ])
  expect(result.tests.some((check) => check.id === "review")).toBe(false)
})

it("records adapted C154 semantic-mark callback outcomes as TODO or FAILURE with rawReplyRef and no unreviewed Untestable", async () => {
  const osc133a = extensionsProbes.find((entry) => entry.id === "extensions.osc133-a")
  if (!osc133a?.term) throw new Error("Expected extensions.osc133-a app callback")
  const recordC154 = (callback: ProbeCallbackResult) =>
    recordExecutedProbe({
      featureId: osc133a.id,
      attempt,
      rawReplyRef: osc133a.id,
      ...(callback.observation && {
        observation: { ...callback.observation, featureId: osc133a.id, rawReplyRef: osc133a.id },
      }),
      ...(callback.notTested && {
        coverage: { featureId: osc133a.id, ...callback.notTested, rawReplyRef: osc133a.id },
      }),
      tests: callback.tests,
      criterionBranch: callback.criterionBranch,
      assertions: [],
    })

  // 1. Consumed-but-unqualified (home 1;1 -> target 1;2 -> control 1;2) stays PROBE TODO, never Unsupported or Untestable.
  const unqualifiedReads = [
    { row: 1, col: 1 },
    { row: 1, col: 2 },
    { row: 1, col: 2 },
  ]
  let unqualifiedIndex = 0
  const unqualifiedCallback = await osc133a.term({
    write() {},
    queryCursorPosition: async () => unqualifiedReads[unqualifiedIndex++] ?? null,
  } as unknown as TermProbeSource)
  const unqualifiedRecorded = recordC154(unqualifiedCallback)
  expect(unqualifiedRecorded.status).toBe("probe-todo")
  expect(unqualifiedRecorded.assertionType).toBeUndefined()
  expect(unqualifiedRecorded.rawReplyRef).toBe("extensions.osc133-a")
  expect(unqualifiedRecorded.tests).toEqual([
    expect.objectContaining({
      id: "criterion",
      status: "probe-todo",
      attempt: { scope: "none" },
      rawReplyRef: "extensions.osc133-a",
    }),
  ])

  // 2. Null CPR reply records PROBE INVALID with query evidence and rawReplyRef, never Unsupported or Untestable.
  const nullCallback = await osc133a.term({
    write() {},
    queryCursorPosition: async () => null,
  } as unknown as TermProbeSource)
  const nullRecorded = recordC154(nullCallback)
  expect(nullRecorded.status).toBe("probe-invalid")
  expect(nullRecorded.assertionType).toBeUndefined()
  expect(nullRecorded.rawReplyRef).toBe("extensions.osc133-a")
  expect(nullRecorded.reason).toBe("No cursor reply after semantic prompt marker")
  expect(nullRecorded.tests).toEqual([
    expect.objectContaining({
      id: "criterion",
      status: "probe-invalid",
      attempt,
      rawReplyRef: "extensions.osc133-a",
      reason: "No cursor reply after semantic prompt marker",
    }),
  ])

  // 3. Qualified home/target/control sequence emits no-semantic-observable coverage, which records as PROBE TODO
  // (never automatic Untestable without a downstream resolved reviewRef).
  const qualifiedReads = [
    { row: 1, col: 1 },
    { row: 1, col: 2 },
    { row: 1, col: 1 },
  ]
  let qualifiedIndex = 0
  const qualifiedCallback = await osc133a.term({
    write() {},
    queryCursorPosition: async () => qualifiedReads[qualifiedIndex++] ?? null,
  } as unknown as TermProbeSource)
  expect(qualifiedCallback.notTested).toEqual({
    reason: "no-semantic-observable",
    noObservable: "OSC 133;A prompt-start mark registration",
  })
  const qualifiedRecorded = recordC154(qualifiedCallback)
  expect(qualifiedRecorded.status).toBe("probe-todo")
  expect(qualifiedRecorded.rawReplyRef).toBe("extensions.osc133-a")
  expect(qualifiedRecorded.reason).toBe("OSC 133;A prompt-start mark registration")
  expect(qualifiedRecorded.tests).toEqual([
    expect.objectContaining({
      id: "criterion",
      status: "probe-todo",
      attempt: { scope: "none" },
      rawReplyRef: "extensions.osc133-a",
      reason: "OSC 133;A prompt-start mark registration",
    }),
  ])
})

// Existing tests all supplied an observation or coverage. Execution-only callbacks must preserve
// their criterion facts without manufacturing either. Forward legacy pass to the real recorder
// so this case catches a future pass-based promotion instead of dropping the contradictory input.
it("records execution-only TODO and FAILURE tests, ignoring legacy pass even when true", () => {
  for (const status of ["probe-todo", "probe-invalid"] as const) {
    const callback = {
      pass: true,
      response: "retained callback state",
      tests: [{ id: "criterion", status, reason: "No deciding observable was retained" }],
    } satisfies ProbeCallbackResult
    const result = recordExecutedProbe({
      ...callback,
      featureId: "sgr.bold",
      attempt,
      rawReplyRef: "sgr.bold",
      assertions: [],
    })
    expect(result.status).toBe(status)
    expect(result.tests).toEqual([
      {
        id: "criterion",
        status,
        reason: "No deciding observable was retained",
        attempt: status === "probe-todo" ? { scope: "none" } : attempt,
        assertionRefs: [],
        rawReplyRef: "sgr.bold",
      },
    ])
    expect(result).not.toHaveProperty("assertionType")
  }
})

// Source identity was previously absent. The writer must name it rather than infer live or
// accept a trace with no retained artifact and capture identity.
it("starts schema 4 drafts with explicit live source and rejects an unbound trace", () => {
  const input = {
    runId: "source-boundary",
    sourceRevision: "1".repeat(40),
    source: { kind: "live" as const },
    intendedSubject: { kind: "term" as const, id: "kitty" },
    manifest: {
      schemaVersion: 4 as const,
      probeHash: "source-suite",
      adapterVersion: "4",
      catalogIds: ["sgr.bold"],
      probes: { term: ["sgr.bold"], lib: [], mux: [] },
    },
  }
  expect(initializeRunDraft(input)).toMatchObject({
    schemaVersion: 4,
    source: { kind: "live" },
    intendedSubject: { kind: "term", id: "kitty" },
  })
  expect(() => initializeRunDraft({ ...input, source: { kind: "trace" } } as never)).toThrow(/trace/i)
})

// A wall cut off the callback, so the harness has no reading of the terminal; grading the row
// probe-invalid would name a terminal failure that nobody measured (#33431).
it("grades a callback abandoned at its wall as probe-todo with the wall as its reason", () => {
  const result = recordExecutedProbe({
    featureId: "reset.ris",
    attempt: { scope: "probe", startedAt: "2026-11-11T06:00:00.000Z" },
    harnessOutcome: "probe-exceeded",
    assertions: [],
  })
  expect(result).toMatchObject({
    status: "probe-todo",
    harnessOutcome: "probe-exceeded",
    reason: "The callback exceeded its wall; the harness abandoned it before it recorded a result",
  })
  expect(result.tests).toEqual([expect.objectContaining({ id: "criterion", status: "probe-todo" })])
})

it("records an IncompleteReplay diagnostic as unfinished-calls", () => {
  const result = recordExecutedProbe({
    featureId: "sgr.reset",
    attempt: { scope: "probe", startedAt: "2026-10-21T05:00:00.000Z" },
    diagnostic: {
      kind: "collector-error",
      name: "IncompleteReplay",
      message: "Incomplete: call log has unfinished asynchronous calls",
    },
    assertions: [],
  })
  expect(result.harnessOutcome).toBe("unfinished-calls")
})

// #30723 (@cto 6f02561b): a hosted Windows run installs keys only until a pointer witness exists, so its pointer verbs
// refuse by design. Run 46158937517 graded those 8 cells PROBE INVALID, because the refusal reached the grader as
// a collector-error (bare, or wrapped by the TTY trace as IncompleteReplay). A deliberate keys-only refusal is the
// harness declining a route it has not qualified: the named PROBE TODO, never a broken reading.
it.each([
  { name: "WindowsInputRefused", wrap: (message: string) => message },
  {
    name: "IncompleteReplay",
    wrap: (message: string) =>
      `TTY trace could not finish: Incomplete: call log has unfinished asynchronous calls; scope failed: ${message}`,
  },
])("a keys-only pointer refusal reaching the grader as $name is the named PROBE TODO", ({ name, wrap }) => {
  const message = `Windows pointer placement refused: ${POINTER_NOT_QUALIFIED}; a key echo is not pointer proof`
  const graded = recordExecutedProbe({
    featureId: "input.xtest-click",
    attempt: { scope: "probe", startedAt: "2026-11-28T15:19:25.132Z" },
    assertions: [],
    diagnostic: { kind: "collector-error", name, message: wrap(message) },
  })
  expect(graded.status).toBe("probe-todo")
  expect(graded.harnessOutcome).toBeUndefined()
  // #45070: the refusal is typed at its source, so the projection carries the older verdict without reading text.
  expect(graded.hostGap).toBe("pointer-not-qualified")
  expect(graded.tests?.every((test) => test.status === "probe-todo")).toBe(true)
  expect(graded.tests?.[0]?.reason).toContain("pointer route not yet qualified for this context (#30723)")
  expect(graded.tests?.[0]?.reason).toContain(message)
})

// #44175 A (@cto de6e7fa1): the collector asks the cursor position before it presses a key or clicks. With no answer
// it presses nothing, so there is nothing to grade: the named PROBE TODO, never a broken reading or Unsupported.
it.each([
  { name: "Error", wrap: (message: string) => message },
  {
    name: "IncompleteReplay",
    wrap: (message: string) =>
      `TTY trace could not finish: Incomplete: call log has unfinished asynchronous calls; scope failed: ${message}`,
  },
])("an unanswered position question reaching the grader as $name is the named PROBE TODO", ({ name, wrap }) => {
  const graded = recordExecutedProbe({
    featureId: "modes.application-cursor",
    attempt: { scope: "probe", startedAt: "2026-12-23T22:00:00.000Z" },
    assertions: [],
    diagnostic: { kind: "collector-error", name, message: wrap(POSITION_UNANSWERED) },
  })
  expect(graded).toMatchObject({ status: "probe-todo", reason: POSITION_UNANSWERED })
  expect(graded.harnessOutcome).toBeUndefined()
  expect(graded.hostGap).toBeUndefined()
  expect(graded.tests).toMatchObject([{ id: "criterion", status: "probe-todo", reason: POSITION_UNANSWERED }])
})

it("any other Windows refusal or unfinished trace stays PROBE INVALID", () => {
  const graded = recordExecutedProbe({
    featureId: "input.xtest-click",
    attempt: { scope: "probe", startedAt: "2026-11-28T15:19:25.132Z" },
    assertions: [],
    diagnostic: {
      kind: "collector-error",
      name: "WindowsInputRefused",
      message: "keyboard focus is not on the run's TermControl (UIA HasKeyboardFocus is false)",
    },
  })
  expect(graded.status).toBe("probe-invalid")
})

// #33630 Slice B (@cto 04909b3f) & #34529 Piece 131 (a): on Screen and Herdr the four underline-colour rows are
// decided by the outer command record, which takes no frame, so the mux paint gate passes their outer-row branch
// through; the paint branch still demotes, and tmux still demotes as before.
it("keeps an underline-colour outer-row result on a mux subject and still demotes its frameless paint result", () => {
  for (const [featureId, row] of Object.entries(MUX_OUTER_UNDERLINE_COLOUR_ROWS)) {
    const outer = finalizeProbeResult({
      featureId,
      criterionBranch: row.branch,
      assertionType: "query_reply",
      attempt,
      reason: `Unsupported: the multiplexer did not forward ${row.label}`,
      tests: [{ id: "parser", status: "unsupported", attempt, assertionRefs: [0] }],
    })
    for (const muxId of ["screen", "herdr"] as const) {
      const subject = { kind: "mux" as const, id: muxId, outerTerminal: "kitty" }
      expect(finalizeVisualResult(outer, subject, []), `${muxId} ${featureId}`).toEqual(outer)
      const paint = { ...outer, criterionBranch: "visual-review" }
      expect(finalizeVisualResult(paint, subject, []).status, `${muxId} paint ${featureId}`).toBe("probe-todo")
    }
    // @cto e6fa5a2c control: the arm is Screen/Herdr-only, and the same result on tmux still demotes as today.
    const tmux = { kind: "mux" as const, id: "tmux", outerTerminal: "kitty" }
    expect(finalizeVisualResult(outer, tmux, []).status).toBe("probe-todo")
  }
})

// #34529 Piece 131 (c): Herdr renders SGR 7 (inverse) as swapped RGB colours rather than emitting
// `select_graphic_rendition 7`, so `sgr.overline` uses SGR 4 (single underline) as its handled phase when
// `outerCommandLog` is active (keeping SGR 7 when no outer command log is being read).
it("uses SGR 4 as sgr.overline's handled phase when outerCommandLog is active", async () => {
  const probe = ALL_PROBES.find((entry) => entry.id === "sgr.overline")!
  const runWrites = async (outerCommandLog?: true) => {
    const writes: string[] = []
    let tick = 0
    let witnessTick = 0
    await probe.term!({
      rows: 24,
      cols: 80,
      captureGeometry: { geometry: { cellWidth: 8, cellHeight: 16, textWidth: 640, textHeight: 384 }, source: "test" },
      ...(outerCommandLog ? { outerCommandLog } : {}),
      randomUUID: () => "01234567-89ab-cdef-0123-456789abcdef",
      now: () => tick * 10,
      sleep: async () => {},
      write: (bytes: string) => void writes.push(bytes),
      queryWithSentinelOutcome: async () => ({
        raw: "\x1b[?62;22c",
        rawBase64: btoa("\x1b[?62;22c"),
        match: null,
        reason: "sentinel",
        sentinel: { atMs: 1, graceMs: 10 },
      }),
      queryCursorPosition: async () => ({ row: 1, col: 1 }),
      capture: async ({ role, label, region }) => {
        tick += 1
        const isWitness = label.includes("paint witness") || label.includes("—")
        const key = isWitness
          ? ++witnessTick % 2 === 1
            ? "w1"
            : "w2"
          : label.includes("capture stability")
            ? "stable"
            : (label.split(":").at(-1)?.trim() ?? label)
        const hex = Buffer.from(key).toString("hex").padEnd(64, "0").slice(0, 64)
        const digest = `sha256:${hex}`
        return {
          kind: "pixels",
          role,
          label,
          capturedAt: tick,
          ref: digest,
          pixelsDigest: digest,
          regionDigest: digest,
          regionRectangle: {
            x: ((region?.left ?? 1) - 1) * 8,
            y: ((region?.top ?? 1) - 1) * 16,
            width: (region ? region.right - region.left + 1 : 1) * 8,
            height: (region ? region.bottom - region.top + 1 : 1) * 16,
          },
        }
      },
    } as unknown as TermProbeSource)
    return writes
  }
  const paintPattern = /^\x1b\[0m\x1b\[2J\x1b\[3;3H((?:\x1b\[[0-9;:]*m)*)([^\x1b]*)\x1b\[0m\x1b\[2;1H\x1b\[1;1H $/
  const phasesOf = (writes: string[]) =>
    writes.flatMap((value) => {
      const match = paintPattern.exec(value)
      return match ? [match[1]!] : []
    })
  expect(phasesOf(await runWrites(true))[3]).toBe("\x1b[4m")
  expect(phasesOf(await runWrites(undefined))[3]).toBe("\x1b[7m")
})

it("reset.ris cursor-setup miss supplies explicit probe-todo test row instead of writer default (#39486)", async () => {
  const probe = ALL_PROBES.find((entry) => entry.id === "reset.ris")!
  const calls = [
    { row: 2, col: 2 },
    { row: 1, col: 1 },
  ]
  const callback = await probe.term!({
    rows: 24,
    cols: 80,
    write: () => {},
    queryCursorPosition: async () => calls.shift() ?? { row: 1, col: 1 },
  } as unknown as TermProbeSource)
  expect(callback.tests).toEqual([{ id: "criterion", status: "probe-todo", reason: expect.stringContaining("2;2") }])
  const stored = recordExecutedProbe({
    featureId: "reset.ris",
    attempt: { scope: "probe", startedAt: "2026-11-29T12:00:00.000Z" },
    ...(callback.observation && { observation: { ...callback.observation, featureId: "reset.ris" } }),
    assertions: [],
    ...(callback.tests && { tests: callback.tests }),
  })
  expect(stored.status).toBe("probe-todo")
  expect(stored.reason).not.toContain("writer default")
})

it("keyboardFlagsResult names the missing required flag mask on Unsupported results (#39486)", async () => {
  const probe = ALL_PROBES.find((entry) => entry.id === "extensions.kitty-keyboard.report-events")!
  const unsupported = await probe.term!({
    write: () => {},
    queryWithSentinelOutcome: async () => ({
      raw: "\x1b[?1u\x1b[?62c",
      rawBase64: btoa("\x1b[?1u\x1b[?62c"),
      match: ["\x1b[?1u"],
      reason: "reply",
    }),
  } as unknown as TermProbeSource)
  expect(unsupported.observation?.outcome).toBe("unsupported")
  expect(unsupported.note).toContain("flags=1")
  expect(unsupported.note).toContain("missing required flag mask 2")
  expect(unsupported.observation?.note).toContain("missing required flag mask 2")

  // #44175 row 9: a stored flag decides nothing without a key; this source has no key route.
  const stored = await probe.term!({
    write: () => {},
    queryWithSentinelOutcome: async () => ({
      raw: "\x1b[?3u\x1b[?62c",
      rawBase64: btoa("\x1b[?3u\x1b[?62c"),
      match: ["\x1b[?3u"],
      reason: "reply",
    }),
  } as unknown as TermProbeSource)
  expect(stored.observation).toBeUndefined()
  expect(stored.notTested?.noObservable).toBe("The terminal stored the setting; no key was pressed.")
  expect(stored.response).toBe("\x1b[?3u\x1b[?62c")
  expect(stored.note).not.toContain("missing required flag mask")
})

it.each(["extensions.osc2-title", "extensions.osc0-icon-title", "extensions.osc7-cwd"])(
  "%s grades Hosted Darwin title read unavailability as probe-todo (#39486)",
  async (id) => {
    const probe = ALL_PROBES.find((entry) => entry.id === id)!
    const reason = "Hosted Darwin title read unavailable for Cursor: titleRead none"
    const callback = await probe.term!({
      write: () => {},
      readTitle: async () => {
        throw new Error(reason)
      },
    } as unknown as TermProbeSource)
    expect(callback.tests).toEqual([{ id: "criterion", status: "probe-todo", reason }])
  },
)

// The committed content/ tree publishes every recorded string, so a collector's own paths never leave the host (#30568).
it("redacts a person's host paths from a recorded reason, keeping the runner account", () => {
  const draft = initializeRunDraft({
    runId: "host-path-redaction",
    sourceRevision: "1".repeat(40),
    source: { kind: "live" },
    intendedSubject: { kind: "term", id: "terminal-app" },
    manifest: {
      schemaVersion: 4,
      probeHash: "host-path-suite",
      adapterVersion: "3",
      catalogIds: ["input.xtest-click"],
      probes: { term: ["input.xtest-click"], lib: [], mux: [] },
    },
  })
  const attempt = { scope: "probe" as const, startedAt: "2026-12-13T00:00:00.000Z" }
  const reason = "Capture command /Users/alice/Library/x failed; kept /Users/runner/Library/y and /hh/var/z"
  draft.subject = {
    kind: "term",
    id: "terminal-app",
    version: "2.15",
    os: "macos",
    osVersion: null,
    outerTerminal: null,
    mux: null,
    config: null,
    permissions: null,
  }
  draft.identity = "unverified"
  draft.measuredAt = attempt.startedAt
  draft.origin = { kind: "collector" }
  draft.results = [
    {
      featureId: "input.xtest-click",
      status: "unsupported",
      attempt,
      reason,
      tests: [{ id: "criterion", status: "unsupported", attempt, reason }],
    },
  ] as Parameters<typeof finalizeCollectedDraft>[0]["results"]
  const ownership = JSON.stringify({ muxAttachment: { chain: [{ executablePath: "/Users/alice/.bun/bin/bun" }] } })
  draft.rawReplies["collector.terminalOwnership"] = ownership
  draft.rawReplies["input.xtest-click.callLog"] = "helper /Users/alice/Library/x failed"
  const captured = finalizeCollectedDraft(draft)
  expect(captured.results[0]!.reason).toContain("Capture command ~/Library/x failed")
  expect(captured.results[0]!.reason).toContain("/Users/runner/Library/y")
  expect(captured.results[0]!.reason).toContain("./var/z")
  expect(captured.rawReplies["input.xtest-click.callLog"]).toBe("helper ~/Library/x failed")
  // Custody replies are relativized like every other recorded string, and the parsers admit the `~` form, so
  // no reply is exempt and no host path leaks (#44970).
  expect(captured.rawReplies["collector.terminalOwnership"]).toBe(
    JSON.stringify({ muxAttachment: { chain: [{ executablePath: "~/.bun/bin/bun" }] } }),
  )
  // Two host paths in reason (stored on row + test = 4), one in callLog and one in the custody reply = 6.
  expect(captured.rawReplies["collector.hostPathsRedacted"]).toBe("6")
})
