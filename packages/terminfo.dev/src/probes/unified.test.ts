/**
 * @failure A callback's explicit result or exact TTY reply bytes are discarded, or a failed owned restoration is graded as success.
 * @level l1
 * @consumer Real-terminal app, daemon, and inline probe batch
 * @testonly none
 * @reach fs-walk <fixture-only: /tmp/terminfo-disposable-receipts>
 * @reach fs-read vendor/terminfo.dev/content/probes-apps/iterm2-3.6.11-macos-baafb08bace3486d4f97bacbae912412.json
 * @reach fs-read vendor/terminfo.dev/content/suites/8533e1c9630b.json
 */
import { POINTER_OVER_OTHER_WINDOW, WINDOW_SIZE_LOST } from "../darwin-input.ts"
import { WindowsInputNotInserted } from "../windows-input.ts"
import { createHash, randomUUID } from "node:crypto"
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import * as nodeFs from "node:fs"
import {
  appSemanticDeclarations,
  declarations as preparedEntries,
  readSessionBus,
  readWezTermCwd,
} from "../app-semantic-state.ts"
import { detectOS } from "../detect.ts"
import { tmpdir } from "node:os"
import { basename, join } from "node:path"
import { zstdDecompressSync } from "node:zlib"
import { mapITermBufferLinks, type ITermLineContents } from "../darwin-terminal-text.ts"
import { afterEach, beforeEach, describe, expect, it, vi, type TestContext } from "vitest"
import { createCallLog, readCallLog, withCallLog } from "viprobe"
import {
  ALL_PROBES,
  HOSTED_PAGE_ROUTES,
  TEXT_QUALIFICATION_SPEC,
  initializeRunDraft,
  type ProbeSuiteManifest,
  type CapturedRunDraft,
  type ProbeCallbackResult,
  type Observation,
  type ObservationFrame,
  type TextQualification,
  type TermProbeSource,
  type CaptureRequest,
  type AppSemanticReading,
  type ProbeDefinition,
  POSITION_UNANSWERED,
  POINTER_NOT_QUALIFIED,
  BACKGROUND_NOT_CALIBRATED,
  TRACED_COMMANDS,
} from "@terminfo/probe-defs"
import {
  replyFailure,
  notTestedResult,
  declaredUntestableResult,
  isDeclaredUntestable,
  recordExecutedProbe,
  NO_SAME_PATH_CONTROL,
} from "../../../probe-defs/src/helpers.ts"
import { finalizeVisualResult } from "../../../probe-defs/src/sgr.ts"
import { raiseRefusedCapture } from "../../../probe-defs/src/refused-capture.ts"
import { DECIDED_ON } from "../../../probe-defs/src/deciding-calls.ts"
import { parseRun, parseSuiteManifest, decodeCollectorDraft } from "@terminfo/run-parser"
import * as terminalOwnership from "../owned-terminal.ts"
import * as windowsFonts from "../windows-fonts.ts"
import { verifyTerminalIdentity } from "../identity-guard.ts"
import { ANSWER_STILL_OWED, measureUtf8Decoding, withTTYOperation, writeTTY } from "../tty.ts"
import {
  captureAdapterEligible,
  createTermProbeSource,
  effectiveProbeWallMs,
  MAX_CAPTURE_BUDGET_SCALE,
  REFERENCE_CAPTURE_MS,
  runProbeBatch,
  selectAppProbes,
  syncOutputRenderedSubject,
  rowTimingOf,
  wallExceededReasonOf,
  type HeldViewportReaderFor,
  type ProbeCapture,
  type ProbeWallBudget,
} from "./unified.ts"
import { saveDaemonProbeRun } from "../capture-writer.ts"
import { retainCollectedRun } from "../../../admin/src/collected-run.ts"
import { readCaptureBinding, readProbeCapture, resolveReference } from "../../../probes/erase-capture.ts"
import { runEraseReplay } from "../../../probes/erase-run.ts"
import { replayRow, shadowStoredRun } from "../../../probes/stored-run-shadow.ts"
import { shadowCollectedRun, shadowReportPath } from "../../../admin/src/collected-run.ts"
import * as serveModule from "../serve.ts"
import { currentTrace } from "../../../../docs/data/run-trace.ts"
import * as headlessIdentity from "../../../probes/headless-identity.ts"
import { derivedSuiteManifest, sourceSuiteEnvironment } from "../../../admin/versions.ts"
import { readStored } from "../../../admin/stored-files.ts"
import { finishCapture } from "../capture-core.ts"
import { calibrateCaptureOrigin } from "../capture-calibration.ts"
import { collectTextQualification, recordTextQualificationTests } from "../text-qualification.ts"
import { createClipboardTransaction, type ClipboardAdapter } from "../linux-clipboard.ts"
import { darwinPasteRoute } from "../darwin-clipboard.ts"

// Most cases stub only decode-context measurement; its evidence owner below exercises the real
// round trip. Every other tty export stays real, so the batch path under test is unchanged.
vi.mock("../tty.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../tty.ts")>()
  return { ...actual, measureUtf8Decoding: vi.fn(actual.measureUtf8Decoding) }
})

// The prerequisite read needs deterministic permission errors; all other filesystem calls stay real.
vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>()
  return { ...actual, statSync: vi.fn(actual.statSync) }
})

const linuxGeometrySource = "stty size on a /proc/self/fd reopen of the verified output device" as const

// @failure The font test on Windows never hears whether the font is installed, or the run doesn't say what was found.
it.each([
  ["windows", true],
  ["linux", undefined],
] as const)("asks for installed fonts for an app on %s: %s", async (os, expected) => {
  const id = "device.term-features"
  verifiedBatchFixture()
  const definition = ALL_PROBES.find((probe) => probe.id === id)!
  const original = definition.term
  const reading = { installed: true, basis: "listed" }
  const read = vi.spyOn(windowsFonts, "readInstalledFont").mockReturnValue(reading)
  let heard: boolean | undefined
  try {
    definition.term = async (ctx) => {
      heard = await ctx.installedFont?.("Courier New")
      return notTestedResult("only the font was asked for", {})
    }
    const batch = await runProbeBatch({ ids: [id], subject: { kind: "term", id: "conhost", os } })
    expect(heard).toBe(expected)
    const stored = batch.rawReplies["collector.installedFont"]
    expect(stored && JSON.parse(stored)).toEqual(expected && { family: "Courier New", ...reading })
  } finally {
    definition.term = original
    read.mockRestore()
  }
})

it("leaves unobserved flag drawing open on the owned App path", async () => {
  const id = "text.wide.emoji-flags"
  verifiedBatchFixture()
  process.stdout.write = (() => true) as typeof process.stdout.write
  const batch = await runProbeBatch({ ids: [id], ownedTerminal: geometryOwner(measured(24, 80)) })
  expect(batch.results.find((result) => result.featureId === id)).toMatchObject({
    status: "probe-todo",
    reason: expect.stringContaining("Flag drawing needs a screenshot route"),
  })
  expect(batch.assertions.filter((assertion) => assertion.featureId === id)).toEqual([])
})

// @failure A pane that always sends numeric keypad bytes gets a No when the outer control is missing.
// @level l1
// @consumer The keypad result after collector replay, before recording an assertion.
it("leaves constant mux keypad reports open without a matched outer control", async () => {
  const id = "modes.application-keypad"
  const definition = ALL_PROBES.find((probe) => probe.id === id)!
  const original = { term: definition.term, termWrites: definition.termWrites }
  try {
    definition.termWrites = "query"
    definition.term = async () => {
      const samples = ["a", "+", "+a", "+a", "+a"]
      return original.term!({
        insideMultiplexer: true,
        inputMechanism: "XTEST",
        input: { injectKey: async () => {} },
        write: () => {},
        readInjected: async () => {
          const raw = samples.shift()!
          return { raw, rawBase64: btoa(raw), reason: "timeout", match: null }
        },
      } as unknown as TermProbeSource)
    }
    const batch = await runProbeBatch({ ids: [id], subject: { kind: "mux", id: "zellij", os: "linux" } })
    expect(batch.results.find((row) => row.featureId === id)).toMatchObject({
      status: "probe-todo",
      reason: expect.stringContaining("direct three-mode control"),
    })
    expect(JSON.parse(batch.rawReplies[`${id}.callbackResponse`]!)).toMatchObject({
      numeric: { raw: "+a" },
      application: { raw: "+a" },
      restored: { raw: "+a" },
    })
    expect(batch.assertions.some((a) => a.featureId === id)).toBe(false)
  } finally {
    definition.term = original.term
    definition.termWrites = original.termWrites
  }
})

/** Every prepared entry as if it had been reviewed: its routing and wording stay covered while no real one has (#34529). */
const reviewedEntries = preparedEntries.map((entry) => ({
  ...entry,
  reviewed: { on: "2026-12-30", build: entry.version },
}))

// @failure A reason prepared from source alone turns a test that was cut off, or has no reader, into Untestable (#34529).
// The cases below hand the recorder a ready map; none asks whether the entry behind it was ever reviewed.
// @level l1
// @consumer appSemanticDeclarations -> runProbeBatch canonical recorder.
it.each([
  { end: "was cut off at its time limit", reviewed: false, reason: "Probe exceeded 80ms" },
  { end: "has no reader", reviewed: false, reason: "No semantic reader for this App" },
  { end: "was cut off at its time limit", reviewed: true, reason: undefined },
  { end: "has no reader", reviewed: true, reason: undefined },
])(
  "a test that $end takes a prepared reason only from a reviewed entry (reviewed: $reviewed)",
  async ({ end, reviewed, reason }) => {
    verifiedBatchFixture()
    const id = "extensions.osc7-cwd"
    const subject = { kind: "term" as const, id: "xterm", version: "412", os: "linux" as const }
    const { reviewed: _review, ...prepared } = preparedEntries.find(
      (entry) => entry.id === subject.id && entry.version === subject.version && entry.featureId === id,
    )!
    const entry = reviewed ? { ...prepared, reviewed: { on: "2026-12-30", build: "xterm 412" } } : prepared
    const probe = ALL_PROBES.find((candidate) => candidate.id === id)!
    const original = {
      term: probe.term,
      termWrites: probe.termWrites,
      termNeedsDisposable: probe.termNeedsDisposable,
      wallMs: probe.wallMs,
    }
    let release!: () => void
    const held = new Promise<void>((resolve) => (release = resolve))
    try {
      probe.termWrites = "query"
      probe.termNeedsDisposable = undefined
      probe.wallMs = 80
      probe.term = async () => {
        if (end === "was cut off at its time limit") await held
        return notTestedResult("No semantic reader for this App", { source: "fixture" })
      }
      const batch = await runProbeBatch({
        ids: [id],
        subject,
        appDeclarations: appSemanticDeclarations(subject, undefined, [entry]),
        ownedTerminal: geometryOwner(measured(30, 100)),
      })
      expect(batch.results.find((row) => row.featureId === id)).toMatchObject(
        reviewed ? { status: "untestable", reason: prepared.reason } : { status: "probe-todo", reason },
      )
    } finally {
      release()
      Object.assign(probe, original)
    }
  },
)

// @failure The list the collector uses hands over an entry that names no review.
it("hands the collector no prepared reason without a review", () => {
  const absent = {
    observedAt: new Date().toISOString(),
    address: "absent" as const,
    socket: { path: "/fixture/bus", outcome: "absent" as const, code: "ENOENT" },
  }
  const unreviewed = preparedEntries.filter((entry) => entry.reason !== undefined && entry.reviewed === undefined)
  expect(unreviewed.length).toBeGreaterThan(0)
  for (const { kind, id, version, os, featureId } of unreviewed) {
    const subject = { kind: kind as "term" | "mux", id, version, os }
    expect(appSemanticDeclarations(subject, absent), `${id} ${version} ${os}`).not.toHaveProperty([featureId])
  }
})

// @failure iTerm2's clipboard question stays open for ever, or its reason reaches the write, another version or a real answer.
// @consumer appSemanticDeclarations -> runProbeBatch canonical recorder.
describe("iTerm2 3.7.10 asks before a program may read the clipboard", () => {
  const iterm = { kind: "term" as const, id: "iterm2", version: "3.7.10", os: "macos" as const }
  const ids = ["extensions.osc52-read", "extensions.osc52-clipboard"]
  const sentence =
    "Untestable (no setup): iTerm2 asks before a program may read the clipboard. Allowing it for good needs an administrator’s password, so our test can’t get past the question."

  it("names the read and the round trip only (plus the reviewed OSC 9 notification row), for this version on macOS only", () => {
    const selected = appSemanticDeclarations(iterm)
    expect(Object.keys(selected).sort()).toEqual([...ids, "extensions.notifications"].sort())
    for (const id of ids) expect(selected[id]).toBe(sentence)
    expect(selected["extensions.osc777-notify"]).toBeUndefined()
    expect(appSemanticDeclarations({ ...iterm, version: "3.7.9" })).toEqual({})
    expect(appSemanticDeclarations({ ...iterm, os: "linux" })).toEqual({})
  })

  it.each(
    ids.flatMap((id) => [
      { id, answer: "no answer", status: "untestable" },
      { id, answer: "half a reply", status: "probe-todo" },
      { id, answer: "another text", status: "probe-todo" },
      { id, answer: "the clipboard's text", status: "supported" },
    ]),
  )("$id with $answer is $status", async ({ id, answer, status }) => {
    verifiedBatchFixture()
    const probe = ALL_PROBES.find((candidate) => candidate.id === id)!
    const original = { term: probe.term, termWrites: probe.termWrites, termNeedsDisposable: probe.termNeedsDisposable }
    // The ends of the read as extensions.ts writes them; run 52852495780 ended with the first, picture included.
    const open = (reason: string, observation: Pick<Observation, "reason" | "assertionType">): ProbeCallbackResult => ({
      pass: false,
      note: reason,
      tests: [{ id: "criterion", status: "probe-todo", reason }],
      observation: { outcome: "inconclusive", note: reason, ...observation },
    })
    const silence = open("OSC 52 c query timed out without a DA1 fence", {
      reason: "no-response",
      assertionType: "screenshot",
    })
    const ends: Record<string, ProbeCallbackResult> = {
      "no answer": { ...silence, response: "" },
      "half a reply": { ...silence, response: "\x1b]52;c;dGVz" },
      "another text": open("OSC 52 reply carried a value other than the independently written nonce", {
        reason: "insufficient-evidence",
        assertionType: "query_reply",
      }),
      "the clipboard's text": {
        pass: true,
        response: "\x1b]52;c;dGVzdA==\x07",
        observation: { outcome: "supported", assertionType: "query_reply" },
        assertions: [
          {
            assertionType: "query_reply",
            kind: "positive",
            expected: "OSC 52 c returns the independently written nonce",
            observed: "\x1b]52;c;dGVzdA==\x07",
          },
        ],
      },
    }
    try {
      probe.termWrites = "query"
      probe.termNeedsDisposable = undefined
      probe.term = async () => ends[answer]!
      const batch = await runProbeBatch({
        ids: [id],
        subject: iterm,
        appDeclarations: appSemanticDeclarations(iterm),
        ownedTerminal: geometryOwner(measured(30, 100)),
      })
      const row = batch.results.find((result) => result.featureId === id)
      expect(row).toMatchObject(status === "untestable" ? { status, reason: sentence } : { status })
    } finally {
      Object.assign(probe, original)
    }
  })
})

// @failure Warp v0.2026.12.09.08.19.stable_01 still declares OSC 176/3008/666 untestable instead of measuring them
//   through WARP_DEBUG_LOG_PROBES, or drops its reviewed notification/prompt-mark declarations (#34529 Piece 128 B2).
// @consumer appSemanticDeclarations -> runProbeBatch canonical recorder.
describe("Warp v0.2026.12.09.08.19.stable_01 on macOS measures OSC 176, 3008 and 666 via debug log (Piece 128 B2)", () => {
  const warp = {
    kind: "term" as const,
    id: "warp",
    version: "v0.2026.12.09.08.19.stable_01",
    os: "macos" as const,
  }
  const ids = ["extensions.osc176-app-id", "extensions.osc3008-context", "extensions.osc666-termprop"] as const

  it("selects only the two reviewed notification rows and three prompt-mark rows for this Warp build, leaving OSC 176/3008/666 open for debug-log measurement", () => {
    const selected = appSemanticDeclarations(warp)
    expect(Object.keys(selected).sort()).toEqual(
      [
        "extensions.notifications",
        "extensions.osc777-notify",
        "extensions.osc133-a",
        "extensions.osc133-b",
        "extensions.osc133-p",
      ].sort(),
    )
    for (const id of ids) expect(selected[id]).toBeUndefined()
    expect(selected["extensions.osc440-audio"]).toBeUndefined()
    expect(appSemanticDeclarations({ ...warp, version: "v0.2026.11.18.08.17.stable_05" })).toEqual({})
    expect(appSemanticDeclarations({ ...warp, os: "linux" })).toEqual({})
  })

  it.each(ids)("leaves %s open through runProbeBatch when no Warp debug-log reading is supplied", async (id) => {
    verifiedBatchFixture()
    const origWrite = process.stdout.write
    process.stdout.write = ((chunk: string | Uint8Array) => {
      answerPosition(chunk)
      return true
    }) as typeof process.stdout.write
    try {
      const batch = await runProbeBatch({
        ids: [id],
        subject: warp,
        appDeclarations: appSemanticDeclarations(warp),
        ownedTerminal: geometryOwner(measured(30, 100)),
      })
      expect(batch.results.find((result) => result.featureId === id)?.status).toBe("probe-todo")
    } finally {
      process.stdout.write = origWrite
    }
  })
})

// @failure Terminal.app 2.15 reviewed declarations stay open, still include osc133-p, omit either build or open caveat, or leak to other versions.
// @consumer appSemanticDeclarations -> runProbeBatch canonical recorder.
describe("Terminal.app 2.15 on macOS reviewed no-way declarations (Piece 45 point 1)", () => {
  const terminalApp = {
    kind: "term" as const,
    id: "terminal-app",
    version: "2.15",
    os: "macos" as const,
  }
  const reviewedIds = [
    "extensions.osc133-b",
    "extensions.osc133-c",
    "extensions.osc633-b",
    "extensions.osc633-c",
    "extensions.osc633-e",
    "extensions.osc176-app-id",
    "extensions.osc3008-context",
    "extensions.osc666-termprop",
  ] as const

  it("selects the eight reviewed no-way rows plus the two reviewed notification rows (excluding osc133-p and osc440-audio)", () => {
    const selected = appSemanticDeclarations(terminalApp)
    expect(Object.keys(selected).sort()).toEqual(
      [...reviewedIds, "extensions.notifications", "extensions.osc777-notify"].sort(),
    )
    expect(selected["extensions.osc133-p"]).toBeUndefined()
    expect(selected["extensions.osc440-audio"]).toBeUndefined()
    for (const id of reviewedIds) {
      expect(selected[id]).toContain("25G83")
      expect(selected[id]).toContain("25G342")
      expect(selected[id]).toContain("accessibility tree was walked only on 25G83")
      expect(selected[id]).not.toContain("still has to select")
    }
    expect(appSemanticDeclarations({ ...terminalApp, version: "2.16" })).toEqual({})
    expect(appSemanticDeclarations({ ...terminalApp, os: "linux" })).toEqual({})
  })

  it.each(reviewedIds)("records %s as untestable through runProbeBatch and leaves osc133-p open", async (id) => {
    verifiedBatchFixture()
    const origWrite = process.stdout.write
    process.stdout.write = ((chunk: string | Uint8Array) => {
      answerPosition(chunk)
      return true
    }) as typeof process.stdout.write
    try {
      const batch = await runProbeBatch({
        ids: [id, "extensions.osc133-p"],
        subject: terminalApp,
        appDeclarations: appSemanticDeclarations(terminalApp),
        ownedTerminal: geometryOwner(measured(30, 100)),
      })
      expect(batch.results.find((result) => result.featureId === id)).toMatchObject({
        status: "untestable",
        reason: appSemanticDeclarations(terminalApp)[id],
      })
      expect(batch.results.find((result) => result.featureId === "extensions.osc133-p")?.status).toBe("probe-todo")
    } finally {
      process.stdout.write = origWrite
    }
  })
})

// @failure cmux 0.65.2 OSC 176/440/666/633-e/3008 reviewed declarations stay open, close another row, or leak to other versions.
// @consumer appSemanticDeclarations -> runProbeBatch canonical recorder.
describe("cmux 0.65.2 on macOS drops OSC 176, 666, 633 E and 3008 silently (Piece 45 point 4, Piece 66 point 1)", () => {
  const cmux = {
    kind: "term" as const,
    id: "cmux",
    version: "0.65.2",
    os: "macos" as const,
  }
  const reviewedIds = [
    "extensions.osc176-app-id",
    "extensions.osc666-termprop",
    "extensions.osc633-e",
    "extensions.osc3008-context",
    "extensions.osc440-audio",
  ] as const

  it("selects only 176, 440, 666, 633-e and 3008 for cmux 0.65.2 on macOS and leaves the progress row live-tested", () => {
    const selected = appSemanticDeclarations(cmux)
    expect(Object.keys(selected).sort()).toEqual([...reviewedIds].sort())
    expect(selected["extensions.osc9-progress"]).toBeUndefined()
    for (const id of reviewedIds) {
      expect(selected[id]).toContain("cmux 0.65.2")
      if (id === "extensions.osc440-audio") {
        expect(selected[id]).toContain("src/terminal/osc.zig:320-365")
      } else if (id === "extensions.osc3008-context") {
        expect(selected[id]).toContain("src/terminal/stream.zig:2408-2410")
        expect(selected[id]).toContain("src/main_c.zig:32")
        expect(selected[id]).toContain("src/main_ghostty.zig:179-182")
      } else {
        expect(selected[id]).toContain("Unlike OSC 3008")
      }
    }
    expect(appSemanticDeclarations({ ...cmux, version: "0.66.0" })).toEqual({})
    expect(appSemanticDeclarations({ ...cmux, os: "linux" })).toEqual({})
  })

  it.each(reviewedIds)("records %s as untestable through runProbeBatch and leaves the progress row open without driver", async (id) => {
    verifiedBatchFixture()
    const origWrite = process.stdout.write
    process.stdout.write = ((chunk: string | Uint8Array) => {
      answerPosition(chunk)
      return true
    }) as typeof process.stdout.write
    try {
      const batch = await runProbeBatch({
        ids: [id, "extensions.osc9-progress"],
        subject: cmux,
        appDeclarations: appSemanticDeclarations(cmux),
        ownedTerminal: geometryOwner(measured(30, 100)),
      })
      expect(batch.results.find((result) => result.featureId === id)).toMatchObject({
        status: "untestable",
        reason: appSemanticDeclarations(cmux)[id],
      })
      expect(batch.results.find((result) => result.featureId === "extensions.osc9-progress")?.status).toBe("probe-todo")
    } finally {
      process.stdout.write = origWrite
    }
  })
})

// @failure Reviewed macOS notification-permission declarations miss approved wording, cover iTerm2 OSC 777, omit iTerm2's default-off profile notifications, or touch VS Code/Cursor OSC 9.
// @consumer appSemanticDeclarations (Piece 45 point 9b, Piece 128 B13).
describe("Reviewed macOS Notifications-permission declarations cover the exact five rows (Piece 45 point 9b, Piece 128 B13)", () => {
  const approvedWording =
    "Untestable (no setup): macOS asks the person before an app may show notifications. Our test never presses Allow, so it can't see whether this command would show one."
  const itermWording =
    "Untestable (no setup): iTerm2 ships with profile notifications turned off by default, and macOS also asks the person before an app may show notifications. Our test uses default settings and never presses Allow."

  it("activates exactly the five reviewed rows and leaves iTerm2 OSC 777, VS Code OSC 9, and Cursor OSC 9 open", () => {
    const iterm = appSemanticDeclarations({ kind: "term", id: "iterm2", version: "3.7.10", os: "macos" })
    expect(iterm["extensions.notifications"]).toBe(itermWording)
    expect(iterm["extensions.osc777-notify"]).toBeUndefined()

    for (const subject of [
      { kind: "term" as const, id: "terminal-app", version: "2.15", os: "macos" as const },
      { kind: "term" as const, id: "warp", version: "v0.2026.12.09.08.19.stable_01", os: "macos" as const },
    ]) {
      const selected = appSemanticDeclarations(subject)
      expect(selected["extensions.notifications"]).toBe(approvedWording)
      expect(selected["extensions.osc777-notify"]).toBe(approvedWording)
    }

    expect(
      appSemanticDeclarations({ kind: "term", id: "com.microsoft.VSCode", version: "1.151.0", os: "macos" })[
        "extensions.notifications"
      ],
    ).toBeUndefined()
    expect(
      appSemanticDeclarations({ kind: "term", id: "cursor", version: "3.35.4", os: "macos" })[
        "extensions.notifications"
      ],
    ).toBeUndefined()
  })
})

// @failure An owned pointer route missing from this run reads as a decided App property.
it.each([
  ["wezterm", "20240203-110809-5046fc22"],
  ["terminal-app", "2.15"],
  ["iterm2", "3.6.11"],
])("keeps a missing Mac pointer route open for %s", async (app, reviewedVersion) => {
  const id = "input.kitty-click-events"
  const definition = ALL_PROBES.find((probe) => probe.id === id)!
  const original = { term: definition.term, termWrites: definition.termWrites }
  try {
    definition.termWrites = "query"
    definition.term = async () => notTestedResult("No owned pointer delivery", { input: false })
    const declarations = appSemanticDeclarations(
      { kind: "term", id: app, version: reviewedVersion, os: "macos" },
      undefined,
      reviewedEntries,
    )
    const batch = await runProbeBatch({ ids: [id], appDeclarations: declarations })
    expect(batch.results.find((result) => result.featureId === id)).toMatchObject({
      status: "probe-todo",
      reason: "No owned pointer delivery",
    })
  } finally {
    definition.term = original.term
    definition.termWrites = original.termWrites
  }
})

// #44175 row 7 (@cpo/term round2): the OSC 8 no-way sentence names the version the page measures, and no other.
it("declares the OSC 8 no-way sentence for the measured VS Code and Warp versions", () => {
  const select = (subject: Parameters<typeof appSemanticDeclarations>[0]) =>
    appSemanticDeclarations(subject, undefined, reviewedEntries)
  const vscode = select({ kind: "term", id: "com.microsoft.VSCode", version: "1.151.0", os: "macos" })
  expect(vscode["extensions.osc8"]).toMatch(/VS Code 1\.151\.0 on macOS offers no read of a cell's link/)
  expect(vscode["extensions.osc8"]).toContain("--remote-debugging-port")
  // #44175 7 correction (@dev/25): the file DOES declare a link surface, so the sentence names it and says why it
  // carries no program-set URL — the old "no member names a hyperlink" was contradicted by the file it cited.
  expect(vscode["extensions.osc8"]).toContain("TerminalLinkProvider")
  expect(vscode["extensions.osc8"]).not.toContain("no member of the file's terminal surface names a hyperlink")
  const warp = select({ kind: "term", id: "warp", version: "v0.2026.12.09.08.19.stable_01", os: "macos" })
  expect(warp["extensions.osc8"]).toMatch(/Warp v0\.2026\.12\.09\.08\.19\.stable_01 on macOS has no read of a cell or its link/)
  expect(warp["extensions.osc8"]).toContain("warpctrl")
  // #44175 7 correction (@dev/25): Warp's client repo is open (AGPL), so "closed source, internals unprobed" was
  // false; the row now says what was read and what was not, and cites the spec's default-disabled flag.
  expect(warp["extensions.osc8"]).not.toContain("closed source")
  expect(warp["extensions.osc8"]).toContain("disabled by default on the Stable, Preview, OSS and Integration channels")
  const newerCode = select({ kind: "term", id: "com.microsoft.VSCode", version: "1.152.0", os: "macos" })
  expect(newerCode).not.toHaveProperty(["extensions.osc8"])
  const newerWarp = select({ kind: "term", id: "warp", version: "v0.2026.12.10.08.19.stable_01", os: "macos" })
  expect(newerWarp).not.toHaveProperty(["extensions.osc8"])
})

// Requirement (34753 condition 3, 34941): the run's signal reaches a callback that is already ACTIVE, so
// a disconnect stops it at the edge instead of letting it run to its own timeout and paint afterwards.
it("34941 stops an active callback at the disconnect edge and writes nothing after it", async () => {
  const id = "input.kitty-click-events"
  const definition = ALL_PROBES.find((probe) => probe.id === id)!
  const original = { term: definition.term, termWrites: definition.termWrites }
  const writes: string[] = []
  const stdoutWrite = process.stdout.write
  const controller = new AbortController()
  let entered: (() => void) | undefined
  const started = new Promise<void>((resolve) => (entered = resolve))
  try {
    process.stdout.write = ((chunk: unknown) => {
      writes.push(String(chunk))
      return true
    }) as typeof process.stdout.write
    definition.termWrites = "query"
    definition.term = async () => {
      entered?.()
      await withTTYOperation(async () => {
        // A setup wait with no deadline of its own: only the run's signal can end it early.
        await new Promise((resolve) => setTimeout(resolve, 200))
        writeTTY("\x1b[2J late-write")
      })
      return notTestedResult("never reached", { input: false })
    }

    const run = runProbeBatch({ ids: [id], signal: controller.signal })
    await started
    const writesAtEdge = writes.length
    controller.abort()

    await expect(run).rejects.toMatchObject({ name: "AbortError" })
    expect(writes.slice(writesAtEdge).filter((write) => write.includes("late-write"))).toEqual([])
  } finally {
    process.stdout.write = stdoutWrite
    definition.term = original.term
    definition.termWrites = original.termWrites
  }
})

// @failure A short SendInput on hosted Windows is graded as the terminal's answer instead of harness evidence
// (#30723 correction 4, @dev/6 slice-1 note): the row must carry no grade and name the insert as a collector-error.
it("records a Windows short insert as an ungraded collector-error, never a grade", async () => {
  const id = "input.kitty-click-events"
  const definition = ALL_PROBES.find((probe) => probe.id === id)!
  const original = { term: definition.term, termWrites: definition.termWrites }
  try {
    definition.termWrites = "query"
    definition.term = async () => {
      throw new WindowsInputNotInserted("SendInput inserted 0 of 2 events for a primary click (GetLastError 5)")
    }
    const batch = await runProbeBatch({ ids: [id] })
    const result = batch.results.find((entry) => entry.featureId === id)
    expect(result?.status).not.toBe("supported")
    expect(result?.status).not.toBe("unsupported")
    expect(batch.assertions.filter((entry) => entry.featureId === id)).toEqual([])
    expect(batch.ungradedDiagnostics[id]).toMatchObject({
      kind: "collector-error",
      name: "WindowsInputNotInserted",
      message: expect.stringContaining("SendInput inserted 0 of 2 events"),
    })
  } finally {
    definition.term = original.term
    definition.termWrites = original.termWrites
  }
})

// @failure The missing-route fallback hides a real macOS pointer measurement.
it("keeps measured macOS pointer support after retiring the missing-route declaration", async () => {
  const id = "input.kitty-click-events"
  const definition = ALL_PROBES.find((probe) => probe.id === id)!
  const original = { term: definition.term, termWrites: definition.termWrites }
  try {
    definition.termWrites = "query"
    definition.term = async () => ({
      pass: true,
      observation: { outcome: "supported", assertionType: "input_bytes" },
      tests: [{ id: "criterion", status: "supported", reason: "controlled actual input" }],
    })
    const declarations = appSemanticDeclarations(
      { kind: "term", id: "wezterm", version: "20240203-110809-5046fc22", os: "macos" },
      undefined,
      reviewedEntries,
    )
    const batch = await runProbeBatch({ ids: [id], appDeclarations: declarations })
    expect(batch.observations).toContainEqual(
      expect.objectContaining({ featureId: id, outcome: "supported", assertionType: "input_bytes" }),
    )
    expect(batch.results.find((result) => result.featureId === id)?.status).toBe("supported")
    expect(batch.ungradedDiagnostics[id]).toBeUndefined()
  } finally {
    definition.term = original.term
    definition.termWrites = original.termWrites
  }
})

// @failure A current route declaration erases the old iTerm2 mode-query measurement (CTOfd05a5f1).
// Use the real stored row and its assertions; this preserves the old claim, not a new encoding result.
it("retains the stored iTerm2 1005 measurement and names its declaration collision", async () => {
  const id = "modes.utf8-mouse-1005"
  const url = new URL(
    "../../../../content/probes-apps/iterm2-3.6.11-macos-baafb08bace3486d4f97bacbae912412.json",
    import.meta.url,
  )
  const suiteUrl = new URL("../../../../content/suites/8533e1c9630b.json", import.meta.url)
  const suite = parseSuiteManifest(suiteUrl.pathname, readFileSync(suiteUrl, "utf8"))
  const bytes = readStored(url.pathname)!.toString("utf8")
  const stored = parseRun(url.pathname, bytes, suite.catalogIds ?? [], new Map([[suite.probeHash, suite]]))
  const row = stored.results!.find((entry) => entry.featureId === id)!
  expect(row).toMatchObject({
    status: "supported",
    assertionType: "query_reply",
    reason: "DECRPM mode 1005: reset (Ps 2)",
  })
  const definition = ALL_PROBES.find((probe) => probe.id === id)!
  const original = {
    term: definition.term,
    termWrites: definition.termWrites,
    termNeedsDisposable: definition.termNeedsDisposable,
  }
  try {
    definition.termWrites = "query"
    // Replay the retained query evidence only; the stub performs no live terminal mutation.
    definition.termNeedsDisposable = undefined
    definition.term = async () => ({
      pass: true,
      observation: { outcome: "supported", assertionType: "query_reply", note: row.reason },
      tests: row.tests.map(({ id, status, reason }) => ({ id, status, reason })),
      assertions: stored.assertions
        .filter((entry) => entry.featureId === id)
        .map(({ featureId: _featureId, assertionType, ...assertion }) => {
          if (assertionType !== "query_reply") throw new Error("Stored iTerm2 1005 fixture lost its query assertion")
          return { ...assertion, assertionType }
        }),
    })
    // The real list no longer declares this cell (@cto b0de55c0, app-semantic-state.test.ts); the collision path
    // keeps this measured row as its only real-data witness by declaring the cell here.
    expect(appSemanticDeclarations(stored.subject)).not.toHaveProperty(id)
    const batch = await runProbeBatch({
      ids: [id],
      appDeclarations: {
        ...appSemanticDeclarations(stored.subject),
        [id]: "no permitted pointer route: owned-host rule and hosted no-input rule",
      },
    })
    expect(batch.results.find((entry) => entry.featureId === id)).toMatchObject({
      status: "supported",
      assertionType: "query_reply",
      reason: row.reason,
    })
    expect(batch.assertions.filter((entry) => entry.featureId === id)).toEqual(
      stored.assertions.filter((entry) => entry.featureId === id),
    )
    expect(batch.ungradedDiagnostics[id]).toMatchObject({
      name: "DeclaredUntestableCollision",
      message: expect.stringMatching(/declared.untestable.*collision/i),
    })
    // The finished collector uses these same raw replies; its reader must expose the warning
    // without turning the retained historical measurement into a collector failure.
    const captured = asRun(batch)
    // Replay the real trace with the real query assertions; the callback stub sends no live query.
    const trace = stored.rawReplies[id]
    if (trace === undefined) throw new Error("Stored iTerm2 1005 fixture lost its query trace")
    captured.rawReplies = { ...captured.rawReplies, [id]: trace }
    const parsed = parseRun(
      "pointer-collision-roundtrip.json",
      JSON.stringify(captured),
      [id],
      new Map([[manifest.probeHash, manifest]]),
    )
    expect(parsed.rawReplies[`${id}.declarationCollision`]).toContain("DeclaredUntestableCollision")
    expect(parsed.rawReplies[`${id}.declarationCollision`]).toContain(id)
    expect(parsed.results?.find((entry) => entry.featureId === id)).toMatchObject({
      status: "supported",
      assertionType: "query_reply",
      reason: row.reason,
    })
    expect(readStored(url.pathname)!.toString("utf8")).toBe(bytes)
  } finally {
    definition.term = original.term
    definition.termWrites = original.termWrites
    definition.termNeedsDisposable = original.termNeedsDisposable
  }
})

// @failure An approved exact-version declaration is dropped by either unresolved callback path.
// Existing native recording cases have no declaration map; both paths are used by prompt callbacks.
// @level l1
// @consumer runProbeBatch -> recordExecutedProbe -> canonical result reader.
it.each(["coverage", "explicit todo"] as const)(
  "records an approved App declaration after unresolved %s",
  async (path) => {
    const id = "extensions.osc133-a"
    const definition = ALL_PROBES.find((probe) => probe.id === id)!
    const original = { term: definition.term, termWrites: definition.termWrites }
    const reason = "Untestable (no way): this exact App version has no prompt-state reader."
    try {
      // The in-memory callback performs no terminal operation; retain the real batch/recorder.
      definition.termWrites = "query"
      definition.term = async () =>
        path === "coverage"
          ? notTestedResult("No prompt-state reading", { source: "fixture" })
          : { pass: false, tests: [{ id: "criterion", status: "probe-todo", reason: "No prompt-state reading" }] }
      const options = { ids: [id], appDeclarations: { [id]: reason } }
      const batch = await runProbeBatch(options)
      expect(batch.results.find((result) => result.featureId === id)).toMatchObject({
        status: "untestable",
        reason,
        tests: [{ id: "declared-untestable", status: "untestable", reason }],
      })
      expect(batch.assertions).toEqual([])
      expect(batch.ungradedDiagnostics).toEqual({})
    } finally {
      definition.term = original.term
      definition.termWrites = original.termWrites
    }
  },
)

// @failure A real App callback that reports coverage without a notTested block drops the audited
// declaration; the stubbed two-path case above cannot see it because both stub shapes carry one.
// @level l1
// @consumer current-child App declarations -> runProbeBatch canonical recorder -> OSC 710 callback.
it("applies the audited xterm declaration to the real OSC 710 coverage result", async () => {
  const id = "extensions.osc710-font-normal"
  const subject = { kind: "term" as const, id: "xterm", version: "412", os: "linux" as const }
  const declarations = appSemanticDeclarations(
    subject,
    {
      observedAt: new Date().toISOString(),
      address: "absent" as const,
      socket: { path: "/fixture/bus", outcome: "absent" as const, code: "ENOENT" },
    },
    reviewedEntries,
  )
  expect(declarations[id]).toContain("Untestable (no way)")
  verifiedBatchFixture()
  process.stdout.write = (() => true) as typeof process.stdout.write
  const declared = await runProbeBatch({
    ids: [id],
    subject,
    appDeclarations: declarations,
    ownedTerminal: geometryOwner(measured(30, 100)),
  })
  expect(declared.results.find((result) => result.featureId === id)).toMatchObject({
    status: "untestable",
    reason: declarations[id],
  })
  const undeclared = await runProbeBatch({
    ids: [id],
    subject,
    appDeclarations: {},
    ownedTerminal: geometryOwner(measured(30, 100)),
  })
  expect(undeclared.results.find((result) => result.featureId === id)).toMatchObject({ status: "probe-todo" })
})

// @failure Notification cells select no-setup without this run's missing bus, or remain TODO after observed absence.
// Existing Ghostty cases cover prompt rows, not the fourteen notification positions.
// @level l1
// @consumer current-child App declarations -> runProbeBatch canonical recorder.
it.each([
  { kind: "term", id: "kitty", version: "0.49.2" },
  { kind: "term", id: "ghostty", version: "1.4.0" },
  { kind: "term", id: "wezterm", version: "0-unstable-2026-11-08" },
  { kind: "term", id: "wezterm", version: "0-unstable-2026-11-20" },
  { kind: "term", id: "wezterm", version: "0-unstable-2026-12-10" },
  { kind: "term", id: "alacritty", version: "0.17.0" },
  { kind: "term", id: "xterm", version: "412" },
  { kind: "term", id: "xterm", version: "414" },
  { kind: "mux", id: "screen", version: "5.0.2" },
  { kind: "mux", id: "tmux", version: "3.8" },
  { kind: "mux", id: "tmux", version: "3.8a" },
] as const)("uses current-run bus absence for both $id notification cells", async (subject) => {
  const ids = ["extensions.notifications", "extensions.osc777-notify"]
  const probes = ids.map((id) => ALL_PROBES.find((probe) => probe.id === id)!)
  const originals = probes.map((probe) => ({ term: probe.term, termWrites: probe.termWrites }))
  try {
    for (const [index, probe] of probes.entries()) {
      probe.termWrites = "query"
      // Keep the actual callback/result producer; model only its TTY operations.
      probe.term = async (ctx) =>
        originals[index]!.term!(
          new Proxy(ctx, {
            get(target, key) {
              if (key === "write") return () => {}
              if (key === "queryCursorPosition") return async () => ({ row: 1, col: 1 })
              return Reflect.get(target, key)
            },
          }),
        )
    }
    const base = {
      observedAt: new Date().toISOString(),
      address: "absent" as const,
      socket: { path: "/fixture/bus", outcome: "absent" as const, code: "ENOENT" },
    }
    for (const bus of [
      undefined,
      { ...base, address: "present" as const },
      { ...base, socket: { ...base.socket, outcome: "present" as const } },
      { ...base, socket: { ...base.socket, outcome: "error" as const, code: "EACCES" } },
      base,
      { ...base, socket: { ...base.socket, code: "ENOTDIR" } },
    ]) {
      const absent = bus?.address === "absent" && bus.socket.outcome === "absent"
      const declarations = appSemanticDeclarations({ ...subject, os: "linux" }, bus, reviewedEntries)
      const batch = await runProbeBatch({ ids, subject: { ...subject, os: "linux" }, appDeclarations: declarations })
      for (const id of ids) {
        const result = batch.results.find((row) => row.featureId === id)!
        expect(result.status, JSON.stringify({ result, diagnostics: batch.ungradedDiagnostics })).toBe(
          absent ? "untestable" : "probe-todo",
        )
        if (absent) expect(result.reason).toContain("Untestable (no setup)")
        else expect(declarations[id]).toBeUndefined()
      }
    }
  } finally {
    probes.forEach((probe, index) => Object.assign(probe, originals[index]))
  }
})

// Exact-version routing is not covered by the generic map-consumption cases above.
// @failure New versions inherit an audit, or an audited subject loses its declaration.
it.each([
  { kind: "term", id: "xterm", version: "412", count: 23, feature: "extensions.osc7-cwd" },
  { kind: "mux", id: "screen", version: "5.0.2", count: 26, feature: "extensions.osc7-cwd" },
  { kind: "mux", id: "screen", version: "5.0.2", count: 26, feature: "modes.decsclm" },
  { kind: "term", id: "xterm", version: "412", count: 23, feature: "extensions.osc633-e" },
  { kind: "mux", id: "screen", version: "5.0.2", count: 26, feature: "extensions.osc133-a" },
  // #32955: kitty's prompt state is read through owned remote control (eae044269), so its declarations
  // keep OSC 133 A and the prompt cycle on the reader and leave OSC 8 open pending its own measurement.
  { kind: "term", id: "kitty", version: "0.49.2", count: 5, feature: "extensions.osc133-b" },
  { kind: "term", id: "kitty", version: "0.49.2", count: 5, feature: "extensions.osc133-p" },
  { kind: "term", id: "kitty", version: "0.49.2", count: 5, feature: "extensions.osc3008-context" },
  { kind: "term", id: "wezterm", version: "0-unstable-2026-11-08", count: 8, feature: "extensions.osc133-d" },
  { kind: "term", id: "wezterm", version: "0-unstable-2026-11-08", count: 8, feature: "extensions.osc133-a" },
  { kind: "term", id: "wezterm", version: "0-unstable-2026-11-08", count: 8, feature: "extensions.osc133-p" },
  { kind: "term", id: "wezterm", version: "0-unstable-2026-11-20", count: 8, feature: "extensions.osc133-d" },
  { kind: "term", id: "wezterm", version: "0-unstable-2026-11-20", count: 8, feature: "extensions.osc133-a" },
  { kind: "term", id: "wezterm", version: "0-unstable-2026-11-20", count: 8, feature: "extensions.osc133-p" },
  { kind: "mux", id: "screen", version: "5.0.2", count: 26, feature: "extensions.osc666-termprop" },
  { kind: "term", id: "xterm", version: "412", count: 23, feature: "extensions.osc666-termprop" },
  // #34529 Piece 55 step 2: Ghostty 1.4.0 Linux measures its 12 unimplemented OSC rows via its own parser;
  // only osc3008-context, osc8, and the 2 missing-bus notification declarations stay.
  { kind: "term", id: "ghostty", version: "1.4.0", count: 4, feature: "extensions.osc3008-context" },
  { kind: "mux", id: "screen", version: "5.0.2", count: 26, feature: "extensions.osc176-app-id" },
  { kind: "mux", id: "screen", version: "5.0.2", count: 26, feature: "extensions.osc440-audio" },
  { kind: "mux", id: "screen", version: "5.0.2", count: 26, feature: "extensions.osc3008-context" },
  { kind: "term", id: "xterm", version: "412", count: 23, feature: "extensions.osc176-app-id" },
  { kind: "term", id: "xterm", version: "412", count: 23, feature: "extensions.osc440-audio" },
  { kind: "term", id: "xterm", version: "412", count: 23, feature: "extensions.osc3008-context" },
  { kind: "term", id: "xterm", version: "412", count: 23, feature: "extensions.osc555-flash" },
  { kind: "term", id: "xterm", version: "412", count: 23, feature: "extensions.osc710-font-normal" },
  // #32889: tmux 3.8 drops OSC 176/3008/440/666/710 in its unknown-OSC parser path.
  { kind: "mux", id: "tmux", version: "3.8", count: 8, feature: "extensions.osc176-app-id" },
  { kind: "mux", id: "tmux", version: "3.8", count: 8, feature: "extensions.osc3008-context" },
  { kind: "mux", id: "tmux", version: "3.8", count: 8, feature: "extensions.osc440-audio" },
  { kind: "mux", id: "tmux", version: "3.8", count: 8, feature: "extensions.osc666-termprop" },
  { kind: "mux", id: "tmux", version: "3.8", count: 8, feature: "extensions.osc710-font-normal" },
  { kind: "mux", id: "tmux", version: "3.8", count: 8, feature: "extensions.osc633-e" },
  // #32948: Linux App and mux OSC 8 hyperlink declarations. WezTerm's is no longer one: c0651cbe8 (33001)
  // reads its owned OSC 8 link spans, so its declarations drop to 8 and omit extensions.osc8 (33455).
  { kind: "mux", id: "screen", version: "5.0.2", count: 26, feature: "extensions.osc8" },
  { kind: "term", id: "xterm", version: "412", count: 23, feature: "extensions.osc8" },
  // #34529: Alacritty's own log answers what it doesn't know; OSC 8 and the two notification rows stay prepared.
  { kind: "term", id: "alacritty", version: "0.17.0", count: 3, feature: "extensions.osc8" },
  { kind: "term", id: "ghostty", version: "1.4.0", count: 4, feature: "extensions.osc8" },
  // #44173 + #34529 Piece 54 & Piece 56A: WezTerm 2026-12-10 reads OSC 133 via pane zones and xterm 414 via trace control; only the 2 missing-bus notification declarations stay.
  { kind: "term", id: "wezterm", version: "0-unstable-2026-12-10", count: 2, feature: "extensions.notifications" },
  { kind: "term", id: "xterm", version: "414", count: 2, feature: "extensions.notifications" },
  { kind: "mux", id: "tmux", version: "3.8a", count: 8, feature: "extensions.osc633-e" },
] as const)(
  "routes only the audited $id version through the canonical recorder",
  async ({ kind, id, version, count, feature }) => {
    const subject = { kind, id, version, os: "linux" }
    const bus = {
      observedAt: new Date().toISOString(),
      address: "absent" as const,
      socket: { path: "/fixture/bus", outcome: "absent" as const, code: "ENOENT" },
    }
    const declarations = appSemanticDeclarations(subject, bus, reviewedEntries)
    expect(declarations).toHaveProperty(feature, expect.stringContaining(version))
    expect(Object.keys(declarations)).toHaveLength(count)
    expect(appSemanticDeclarations({ ...subject, version: version + "-new" }, bus, reviewedEntries)).toEqual({})
    expect(appSemanticDeclarations({ ...subject, version: "" }, bus, reviewedEntries)).toEqual({})
    expect(appSemanticDeclarations({ ...subject, version: "unknown" }, bus, reviewedEntries)).toEqual({})
    expect(appSemanticDeclarations({ ...subject, os: "darwin" }, bus, reviewedEntries)).toEqual({})
    expect(appSemanticDeclarations({ ...subject, kind: "lib" }, bus, reviewedEntries)).toEqual({})
    const probe = ALL_PROBES.find((entry) => entry.id === feature)!
    const original = {
      term: probe.term,
      termWrites: probe.termWrites,
      termNeedsDisposable: probe.termNeedsDisposable,
      termNeedsGeometry: probe.termNeedsGeometry,
    }
    try {
      probe.termWrites = "query"
      // This recorder-only fixture replaces the mutating callback with a no-I/O coverage result.
      probe.termNeedsDisposable = undefined
      probe.termNeedsGeometry = undefined
      probe.term = async () => notTestedResult("No prompt reading", {})
      const batch = await runProbeBatch({ ids: [feature], appDeclarations: declarations })
      expect(batch.results.find((row) => row.featureId === feature)).toMatchObject({
        status: "untestable",
        reason: declarations[feature],
      })
      const parsed = parseRun(
        "declaration-roundtrip.json",
        JSON.stringify(asRun(batch)),
        [feature],
        new Map([[manifest.probeHash, manifest]]),
      )
      expect(parsed.results?.find((row) => row.featureId === feature)).toMatchObject({
        featureId: feature,
        status: "untestable",
        reason: declarations[feature],
      })
      const newer = await runProbeBatch({
        ids: [feature],
        appDeclarations: appSemanticDeclarations({ ...subject, version: version + "-new" }, bus, reviewedEntries),
      })
      expect(newer.results.find((row) => row.featureId === feature)?.status).toBe("probe-todo")
    } finally {
      Object.assign(probe, original)
    }
  },
)

it.each([
  { app: "kitty", version: "0.49.2", os: "linux", ids: ["extensions.osc8"] },
  { app: "kitty", version: "0.51.1", os: "linux", ids: ["extensions.osc8"] },
  ...["linux", "macos"].map((os) => ({
    app: "ghostty",
    version: "1.4.0",
    os,
    ids: [
      "extensions.osc133-a", "extensions.osc133-b", "extensions.osc133-c",
      "extensions.osc133-d", "extensions.osc133-p", "extensions.semantic-prompts",
    ],
  })),
])("does not declare $app $version on $os Untestable for reachable semantic effects", ({ app, version, os, ids }) => {
  const declarations = appSemanticDeclarations({ kind: "term", id: app, version, os }, undefined, reviewedEntries)
  for (const featureId of ids) expect(declarations, featureId).not.toHaveProperty([featureId])
})

// A native callback has no App identity; the collector must preserve its grade while naming the route.
it.each([
  { kind: "term", id: "alacritty", outerTerminal: null, route: "the alacritty app" },
  { kind: "mux", id: "tmux", outerTerminal: "kitty", route: "the tmux mux route with outer terminal kitty" },
  { kind: "mux", id: "screen", outerTerminal: "kitty", route: "the screen mux route with outer terminal kitty" },
] as const)("names the $id DECSACE no-setup route without assigning a stop point", async (subject) => {
  const probe = ALL_PROBES.find((entry) => entry.id === "editing.decsace")!
  const original = {
    term: probe.term,
    termWrites: probe.termWrites,
    termNeedsDisposable: probe.termNeedsDisposable,
    termNeedsGeometry: probe.termNeedsGeometry,
  }
  try {
    probe.termWrites = "query"
    probe.termNeedsDisposable = undefined
    probe.termNeedsGeometry = undefined
    probe.term = async () =>
      declaredUntestableResult("Untestable (no setup): DECCARA produces no change on this app", { controlled: true })
    const batch = await runProbeBatch({ ids: [probe.id], subject: { ...subject, os: "linux" } })
    const row = batch.results.find((entry) => entry.featureId === probe.id)!
    expect(row.status, JSON.stringify(row)).toBe("untestable")
    expect(row.reason).toContain(subject.route)
    expect(row.tests[0]?.reason).toBe(row.reason)
    if (subject.kind === "mux") expect(row.reason).toContain("either may stop DECCARA")
  } finally {
    Object.assign(probe, original)
  }
})

// @failure An unreadable socket or a present address is mistaken for a missing current-run bus.
// #33529 (@chief Option A 2026-11-11T15:18Z) took `extensions.osc133-d` and `extensions.semantic-prompts` off
// `requiresMissingSessionBus`: their no-setup sentence now comes from Ghostty's shipped default and must therefore
// appear in EVERY arm, whatever the bus records. The @failure subject is preserved on the two rows that still declare
// the requirement -- `extensions.notifications` and `extensions.osc777-notify` -- which is what this test selects on.
it.each(["address present", "socket present", "socket unreadable", "both absent", "not a directory"] as const)(
  "selects Ghostty no-setup only from current-run absence: %s",
  (state) => {
    const stat = vi.mocked(nodeFs.statSync)
    const originalStat = stat.getMockImplementation()!
    stat.mockImplementation(() => {
      if (state === "socket present" || state === "address present") return {} as ReturnType<typeof nodeFs.statSync>
      throw Object.assign(new Error("Fixture stat outcome"), {
        code: state === "socket unreadable" ? "EACCES" : state === "not a directory" ? "ENOTDIR" : "ENOENT",
      })
    })
    try {
      const record = readSessionBus({
        XDG_RUNTIME_DIR: "/fixture/runtime",
        ...(state === "address present" ? { DBUS_SESSION_BUS_ADDRESS: "secret-address-never-retained" } : {}),
      })
      expect(stat).toHaveBeenCalledWith("/fixture/runtime/bus")
      expect(record.socket).toMatchObject({
        path: "/fixture/runtime/bus",
        outcome:
          state === "socket unreadable"
            ? "error"
            : state === "both absent" || state === "not a directory"
              ? "absent"
              : "present",
      })
      expect(JSON.stringify(record)).not.toContain("secret-address-never-retained")
      const selected = appSemanticDeclarations(
        { kind: "term", id: "ghostty", version: "1.4.0", os: "linux" },
        record,
        reviewedEntries,
      )
      const absent = state === "both absent" || state === "not a directory"
      expect(Object.keys(selected)).toHaveLength(absent ? 4 : 2)
      for (const featureId of ["extensions.notifications", "extensions.osc777-notify"] as const) {
        if (absent) {
          expect(selected[featureId], state).toContain(
            "Untestable (no setup): ghostty 1.4.0 desktop notification delivery requires a session bus.",
          )
          expect(selected[featureId], state).toContain("This run has no DBUS_SESSION_BUS_ADDRESS")
        } else expect(selected[featureId], state).toBeUndefined()
      }
      expect(selected["extensions.semantic-prompts"], state).toBe(selected["extensions.osc133-d"])
      if (state === "socket unreadable") expect(record.socket.code).toBe("EACCES")
      stat.mockClear()
      readSessionBus({})
      expect(stat).toHaveBeenCalledWith(`/run/user/${process.getuid!()}/bus`)
    } finally {
      stat.mockImplementation(originalStat)
      stat.mockClear()
    }
  },
)

// @failure A declaration overwrites a decided observation or hides invalid callback evidence.
it.each(["supported", "unsupported", "probe-invalid"] as const)(
  "preserves %s ahead of an App declaration",
  async (status) => {
    const id = "extensions.osc133-a",
      probe = ALL_PROBES.find((entry) => entry.id === id)!
    const original = { term: probe.term, termWrites: probe.termWrites }
    try {
      probe.termWrites = "query"
      probe.term = async () =>
        status === "probe-invalid"
          ? { pass: false, tests: [{ id: "criterion", status, reason: "Broken fixture read" }] }
          : {
              pass: status === "supported",
              observation: { outcome: status, assertionType: "query_reply", note: "Own-command fixture reply" },
            }
      const batch = await runProbeBatch({
        ids: [id],
        appDeclarations: { [id]: "Untestable (no way): must not replace evidence" },
      })
      expect(batch.results.find((row) => row.featureId === id)?.status).toBe(status)
    } finally {
      Object.assign(probe, original)
    }
  },
)

// Real query recording supplies nondefault timeout and bytes; the fixture supplies only callback intent.
it.each([false, true])("attaches completed TTY evidence only to marked failure rows (marked: %s)", async (marked) => {
  const probe = ALL_PROBES.find((entry) => entry.id === "device.primary-da")!
  const original = probe.term
  try {
    probe.term = async (ctx) => {
      await ctx.queryOutcome("\x1b[6n", /\x1b\[(\d+);(\d+)R/, 37)
      return marked
        ? replyFailure("No probe reply")
        : { pass: false, tests: [{ id: "criterion", status: "probe-invalid", reason: "No probe reply" }] }
    }
    const batch = await runProbeBatch({
      ids: [probe.id],
      out: {
        write() {
          return true
        },
      } as unknown as NodeJS.WriteStream,
    })
    const result = batch.results.find((entry) => entry.featureId === probe.id)!
    expect(result.status).toBe("probe-invalid")
    expect(result.reason).toBe("No probe reply")
    expect(result.tests[0]?.replyFailure).toEqual(
      marked
        ? {
            producer: "TTY",
            attempts: [{ sent: "\x1b[6n", received: null, timeoutMs: 37, matchState: "timeout" }],
          }
        : undefined,
    )
    expect(JSON.parse(batch.rawReplies[probe.id + ".trace"]!)).toMatchObject({
      queries: [{ sequence: "\x1b[6n", timeoutMs: 37, reason: "timeout", raw: "" }],
    })
    expect(JSON.stringify(batch)).not.toContain("replyFailureTestIds")
  } finally {
    probe.term = original
  }
})

const darwinGeometrySource = "stty size on a /dev/fd reopen of the verified output device" as const
const noGeometry = {
  status: "unavailable" as const,
  at: "2026-09-28T00:00:00.000Z",
  source: linuxGeometrySource,
  diagnostic: "No owned size read in fixture",
  stdout: "",
  stderr: "",
}

const probeHash = "f".repeat(12)
/** New canonical recorder artifacts coexist with byte-identical legacy reply values. */
function legacyReplies(replies: Record<string, string>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(replies).filter(([key, bytes]) => {
      if (!key.endsWith(".callLog")) return true
      expect(JSON.stringify(readCallLog(JSON.parse(bytes)))).toBe(bytes)
      return false
    }),
  )
}
// #34276: the actual collector wrapper and persisted call log must preserve owner restoration
// bytes. Recipe state tests cannot detect a dropped field or non-serializable transport.
it("retains owner restoration through capture and strict call-log replay", async () => {
  verifiedBatchFixture()
  const probe = ALL_PROBES.find((entry) => entry.id === "sgr.reset")
  if (!probe) throw new Error("Missing SGR transport fixture")
  const original = probe.term
  const restoreAfterPaint = "\x1b8\x1b[1;3;7m\x1b[4;1H"
  const callback = async (ctx: TermProbeSource): Promise<ProbeCallbackResult> => {
    if (!ctx.capture) throw new Error("Missing collector capture wrapper")
    await ctx.capture({ role: "control", label: "owner transport", restoreAfterPaint })
    return {
      pass: false as const,
      tests: [{ id: "criterion", status: "probe-todo" as const, reason: "transport fixture" }],
    }
  }
  let observed: string | undefined
  try {
    probe.term = callback
    const batch = await runProbeBatch({
      ids: [probe.id],
      ownedTerminal: geometryOwner(measured(24, 80)),
      capture: async (checkpoint) => {
        observed = checkpoint.restoreAfterPaint
        return {
          frame: {
            role: checkpoint.role,
            label: checkpoint.label,
            ref: `sha256:${"a".repeat(64)}`,
            capturedAt: Date.now(),
          },
          trace: {},
        }
      },
    })
    expect(observed).toBe(restoreAfterPaint)
    const stored = batch.rawReplies[`${probe.id}.callLog`]
    if (stored === undefined) throw new Error("Missing retained owner call log")
    const log = readCallLog(JSON.parse(stored))
    const replay = withCallLog<TermProbeSource>(null, { mode: "replay", log })
    await callback(replay.context)
    replay.finish()
    expect(observed).toBe(restoreAfterPaint)
  } finally {
    probe.term = original
  }
})

// A callback that never returns must still have an actual attempt in the retained checkpoint.
it("checkpoints the native attempt before invoking its callback", async () => {
  const probe = ALL_PROBES.find((entry) => entry.id === "device.decrpm")!
  const original = probe.term
  let active: unknown
  let seen: unknown
  try {
    probe.term = async () => {
      seen = active
      return {
        pass: false,
        tests: [{ id: "criterion", status: "probe-todo", reason: "Fixture callback completed" }],
      }
    }
    await runProbeBatch({
      ids: [probe.id],
      onCheckpoint: (batch) => {
        active = structuredClone(batch.results.find((result) => result.featureId === probe.id))
      },
    })
  } finally {
    probe.term = original
  }
  expect(seen).toMatchObject({
    featureId: probe.id,
    status: "probe-todo",
    attempt: { scope: "probe", startedAt: expect.any(String) },
  })
})
const sourceRevision = "e".repeat(40)
const manifest: ProbeSuiteManifest & { schemaVersion: 4 } = {
  catalogIds: ALL_PROBES.map((probe) => probe.id),
  schemaVersion: 4 as const,
  probeHash,
  sourceRevision,
  generatedAt: "2026-09-28T00:00:00.000Z",
  adapterVersion: "test",
  probes: { term: ALL_PROBES.filter((probe) => probe.term).map((probe) => probe.id), lib: [], mux: [] },
}
// Transport fixtures retain the current collector's actual result and evidence records.
function asRun(batch: Awaited<ReturnType<typeof runProbeBatch>>, ownManifest = manifest) {
  const draft = initializeRunDraft({
    runId: "a".repeat(32),
    sourceRevision,
    manifest: ownManifest,
    source: { kind: "live" },
    intendedSubject: { kind: "term", id: "kitty" },
  })
  draft.subject = {
    kind: "term",
    id: "kitty",
    version: "0.49.1",
    os: "linux",
    osVersion: null,
    outerTerminal: null,
    mux: null,
    config: null,
    permissions: null,
  }
  draft.identity = "unverified"
  draft.measuredAt = "2026-09-28T00:00:00.000Z"
  draft.origin = { kind: "collector" }
  draft.rawReplies = batch.rawReplies
  draft.assertions = batch.assertions
  draft.screenshotRefs = batch.screenshotRefs
  draft.textSnapshotRefs = batch.textSnapshotRefs
  draft.results = draft.results.map(
    (result) => batch.results.find((entry) => entry.featureId === result.featureId) ?? result,
  )
  return draft
}

// @failure Write-only owned App state produces a real assertion with no rawReplyRef and the daemon reader rejects the run.
// Grader unit cases and query-backed native cases never cross this write-only recorder/parser boundary.
// @level l1
// @consumer Registered App semantic callback -> native recorder -> strict daemon capture reader.
it.each([
  { id: "extensions.osc133-a", positive: true, report: false },
  { id: "extensions.osc8", positive: true, report: false },
  { id: "extensions.osc-633-vscode", positive: false, report: false },
  { id: "extensions.osc633-a", positive: false, report: true },
])("binds write-only App state assertions through the strict reader: $id", async ({ id, positive, report }) => {
  verifiedBatchFixture()
  const writes: string[] = []
  process.stdout.write = ((text: string) => {
    writes.push(text)
    return true
  }) as typeof process.stdout.write
  const cycle = id === "extensions.osc-633-vscode"
  const osc8 = id === "extensions.osc8"
  const empty = cycle ? JSON.stringify(["NONE", "NONE", "NONE"]) : osc8 ? "linked after " : "NONE"
  const handled = cycle
    ? JSON.stringify(["START_PROMPT@0", "START_OUTPUT@0", "END_OUTPUT@0:0;status=0"])
    : osc8
      ? "\x1b]8;;https://control.invalid/osc8\x1b\\linked\x1b]8;;\x1b\\ after "
      : "START_OUTPUT@0"
  const expected = cycle
    ? JSON.stringify(["START_PROMPT@0", "START_OUTPUT@0", "END_OUTPUT@0:17;status=17"])
    : osc8
      ? "\x1b]8;id=ex-link-1;https://terminfo.dev/osc8\x1b\\linked\x1b]8;;\x1b\\ after "
      : "START_PROMPT@0"
  const reading: AppSemanticReading = report
    ? {
        status: "measured",
        reader: "report",
        runId: "a".repeat(32),
        unknown: { code: "7654", reports: ["7654"] },
        handled: { applied: true, reports: [] },
        target: { code: "633", reports: ["633"] },
        detail: {},
      }
    : {
        status: "measured",
        reader: "state",
        runId: "a".repeat(32),
        unknown: { before: empty, after: empty },
        handled: { before: empty, after: handled, expected: handled },
        target: { before: empty, after: positive ? expected : empty, expected },
        detail: {},
      }
  const read = vi.fn(async (featureId: string, write: (text: string) => void) => {
    expect(featureId).toBe(id)
    if (report) {
      write("\x1b]7654;fixture\x07")
      write("\x1b]2;fixture\x07")
      write("\x1b]633;A\x07")
    } else if (osc8) {
      write("\x1b]888;id=ex-link-1;https://terminfo.dev/osc8\x07linked\x1b]888;;\x07 after ")
      write("\x1b]8;;https://control.invalid/osc8\x07linked\x1b]8;;\x07 after ")
      write("\x1b]8;id=ex-link-1;https://terminfo.dev/osc8\x07linked\x1b]8;;\x07 after ")
    } else {
      write("\x1b]133;Z\x07")
      write(cycle ? "\x1b]133;A\x07\x1b]133;C\x07\x1b]133;D;0\x07" : "\x1b]133;C\x07")
      write(cycle ? "\x1b]633;A\x07\x1b]633;C\x07\x1b]633;D;17\x07" : "\x1b]133;A\x07")
    }
    return reading
  })
  const batch = await runProbeBatch({
    ids: [id],
    ownedTerminal: { ...geometryOwner(osc8 ? measured(24, 80) : noGeometry), readAppSemanticState: read },
  })
  expect(read).toHaveBeenCalledOnce()
  expect(writes).toHaveLength(3)
  const raw = batch.rawReplies[id]
  if (raw === undefined) throw new Error(`Missing recorded trace for ${id}`)
  expect(JSON.parse(raw)).toHaveProperty("queries", [])
  const expectedStatus = positive ? "supported" : "unsupported"
  expect(batch.results.find((row) => row.featureId === id)?.status).toBe(expectedStatus)
  const decoded = decodeCollectorDraft(
    "owned-app-state.json",
    JSON.stringify(asRun(batch)),
    manifest,
    sourceRevision,
  ).run
  expect(decoded.results.find((row) => row.featureId === id)?.status).toBe(expectedStatus)
  expect(decoded.assertions).toContainEqual(
    expect.objectContaining({ featureId: id, kind: positive ? "positive" : "negative", rawReplyRef: id }),
  )
})

// cmux 0.65.2 opened both addresses in a pane beside the terminal; the row was then thrown out for its new size
// (run 52933218059). Only a click aimed at a pictured word may keep its result.
it.each([
  ["with the word pictured under the pointer", { hoverRef: "sha256:1" }, "supported"],
  ["without pictures", {}, "probe-invalid"],
])("judges a link whose address opened beside a narrower terminal, %s", async (_name, step, status) => {
  verifiedBatchFixture()
  const id = "extensions.osc8"
  const url = (name: string) => `http://127.0.0.1:4000/${name}`
  let cols = 94
  const read = vi.fn(async (): Promise<AppSemanticReading> => {
    cols = 47
    return {
      ...{ status: "measured", reader: "link-click", runId: "a".repeat(32), bare: "", unknown: "", beside: "" },
      target: { opened: url("target"), expected: url("target") },
      visible: { opened: url("visible"), expected: url("visible") },
      detail: { steps: [step] },
    } as AppSemanticReading
  })
  const batch = await runProbeBatch({
    ids: [id],
    ownedTerminal: { ...geometryOwner(measured(36, 94), async () => measured(36, cols)), readAppSemanticState: read },
  })
  expect(read).toHaveBeenCalledOnce()
  expect(batch.results.find((row) => row.featureId === id)?.status).toBe(status)
  const { checks } = JSON.parse(batch.rawReplies["collector.geometry"]!) as {
    checks: Array<{ featureId: string; widthChange?: object }>
  }
  expect(checks.find((check) => check.featureId === id)?.widthChange).toEqual(
    status === "supported"
      ? {
          atStart: { rows: 36, cols: 94 },
          beforeRow: { rows: 36, cols: 94 },
          afterRow: { rows: 36, cols: 47 },
          decidedByAnswersOnly: false,
          decidedByOpenedAddresses: true,
        }
      : undefined,
  )
  const { run } = decodeCollectorDraft("cmux-links.json", JSON.stringify(asRun(batch)), manifest, sourceRevision)
  expect(run.results.find((row) => row.featureId === id)?.status).toBe(status)
})

// @failure An owned App reader that writes only through its private writer (WezTerm OSC 7 uses the owned
//   terminal's own output, never the publishable writer) yields an assertion with no rawReplyRef, so the daemon
//   reader refuses the whole run: "extensions.osc7-cwd lacks bound positive assertion" (run 44133870892).
// The case above always writes through the publishable writer, so it never reaches this branch.
// @level l1
// @consumer Registered App semantic callback -> native recorder -> strict daemon capture reader.
it("binds an App state assertion whose reader never wrote through the publishable writer", async () => {
  verifiedBatchFixture()
  const writes: string[] = []
  process.stdout.write = ((text: string) => {
    writes.push(text)
    return true
  }) as typeof process.stdout.write
  const id = "extensions.osc7-cwd"
  const reading: AppSemanticReading = {
    status: "measured",
    reader: "state",
    runId: "a".repeat(32),
    unknown: { before: "control", after: "control" },
    handled: { before: "control", after: "handled", expected: "handled" },
    target: { before: "control", after: "target", expected: "target" },
    detail: {},
  }
  const read = vi.fn(async () => reading)
  const batch = await runProbeBatch({
    ids: [id],
    ownedTerminal: { ...geometryOwner(noGeometry), readAppSemanticState: read },
  })
  expect(read).toHaveBeenCalledOnce()
  expect(writes).toEqual([])
  expect(batch.results.find((row) => row.featureId === id)?.status).toBe("supported")
  const decoded = decodeCollectorDraft(
    "owned-app-state.json",
    JSON.stringify(asRun(batch)),
    manifest,
    sourceRevision,
  ).run
  expect(decoded.results.find((row) => row.featureId === id)?.status).toBe("supported")
  expect(decoded.results.find((row) => row.featureId === id)?.rawReplyRef).toBe(`${id}.callbackResponse`)
  expect(JSON.parse(decoded.rawReplies[`${id}.callbackResponse`] ?? "{}")).toMatchObject({
    status: "measured",
    reader: "state",
    handled: { after: "handled", expected: "handled" },
    target: { after: "target", expected: "target" },
  })
  expect(decoded.assertions).toContainEqual(
    expect.objectContaining({ featureId: id, kind: "positive", rawReplyRef: `${id}.callbackResponse` }),
  )
})

// @failure A native editor reader keeps a window capture in its reading's detail and callback response, but the
//   frame never enters screenshotRefs, so placement copies no file for it and the published run cites a PNG that
//   content/artifacts lacks (35004: 18 such refs across five macOS editor runs; 35009).
// Placement's own missing-file refusal only sees listed refs, so its existing cases cannot catch a producer that
// never lists the frame. This drives the reader's recorder through the real batch and the strict run decoder.
// @level l1
// @consumer Owned editor reader -> batch capture recorder -> run screenshotRefs -> placeCheckedRun.
it.each(["measured", "invalid", "untyped"] as const)(
  "lists an owned editor reader's window captures in the run's screenshotRefs: %s",
  async (shape) => {
    verifiedBatchFixture()
    process.stdout.write = (() => true) as typeof process.stdout.write
    const id = "extensions.osc633-p"
    const ref = (byte: number) =>
      `sha256:${createHash("sha256")
        .update(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, byte]))
        .digest("hex")}`
    // A decoded-pixel comparison value names no file and must stay out of the typed lists.
    const pixelsDigest = `sha256:${"c".repeat(64)}`
    const frame = (phase: string, byte: number) => ({
      frame: {
        kind: "pixels",
        role: phase === "target" ? "target" : "control",
        label: `Native App ${phase}`,
        ref: ref(byte),
        pixelsDigest,
      },
    })
    const batch = await runProbeBatch({
      ids: [id],
      ownedTerminal: {
        ...geometryOwner(noGeometry),
        async readAppSemanticState(featureId, _write, recordCapture) {
          expect(featureId).toBe(id)
          if (shape === "untyped") {
            recordCapture({ retained: true })
            throw new Error("unreachable: an untyped capture is refused as it is recorded")
          }
          const target = frame("target", 1)
          recordCapture(target)
          if (shape === "measured") {
            return {
              status: "measured",
              reader: "state",
              runId: "a".repeat(32),
              unknown: { before: "control", after: "control" },
              handled: { before: "control", after: "handled", expected: "handled" },
              target: { before: "control", after: "target", expected: "target" },
              detail: { captures: [{ phase: "target", observation: target }] },
            }
          }
          // A failed read keeps its window too; that frame lives only in the invalid reading's detail.
          const failed = frame("failed-read", 2)
          recordCapture(failed)
          return {
            status: "invalid",
            reason: "Native editor fixture",
            detail: {
              captures: [
                { phase: "target", observation: target },
                { phase: "failed-read", observation: failed },
              ],
            },
          }
        },
      },
    })
    if (shape === "untyped") {
      expect(batch.screenshotRefs).toEqual([])
      expect(JSON.stringify(batch)).toContain(`App reader capture for ${id} returned no typed frame with a sha256 ref`)
      return
    }
    const expected = shape === "measured" ? [ref(1)] : [ref(1), ref(2)]
    expect(batch.screenshotRefs).toEqual(expected)
    expect(batch.textSnapshotRefs).not.toContain(pixelsDigest)
    const decoded = decodeCollectorDraft(
      "owned-editor.json",
      JSON.stringify(asRun(batch)),
      manifest,
      sourceRevision,
    ).run
    expect(decoded.screenshotRefs).toEqual(expected)
    expect(decoded.screenshotRefs).not.toContain(pixelsDigest)
  },
)

// Callback-returned responses survive current transport without becoming measured evidence.
it.each([
  { label: "sentinel", response: "nonsecret-callback-response" },
  { label: "empty", response: "" },
  { label: "absent", response: undefined },
])(
  "retains the $label explicit callback response and refuses an untyped legacy-shaped result",
  async ({ response }) => {
    const id = "device.decrpm"
    const definition = ALL_PROBES.find((probe) => probe.id === id)!
    expect(definition.termWrites).toBe("query")
    expect(definition.termNeedsGeometry).toBeUndefined()
    const original = definition.term
    const responseFields = response === undefined ? {} : { response }
    const note = "Deterministic callback response retention fixture"
    const trace = JSON.stringify({ writes: [], queries: [], events: [] })
    const sharedOwnership = { "collector.disposableOwnership": JSON.stringify({ kind: "shared" }) }
    try {
      definition.term = async () => ({
        pass: false,
        ...responseFields,
        tests: [{ id: "criterion", status: "probe-todo", reason: note }],
      })
      const explicit = await runProbeBatch({ ids: [id] })
      definition.term = (async () => ({ pass: false, ...responseFields, note })) as unknown as typeof definition.term
      const legacy = await runProbeBatch({ ids: [id] })
      const decodedExplicit = decodeCollectorDraft(
        "explicit-callback-response.json",
        JSON.stringify(asRun(explicit)),
        manifest,
        sourceRevision,
      ).run
      const decodedLegacy = decodeCollectorDraft(
        "legacy-callback-response.json",
        JSON.stringify(asRun(legacy)),
        manifest,
        sourceRevision,
      ).run
      expect(explicit.observations).toEqual([])
      expect(decodedExplicit.results).toEqual(explicit.results)
      expect(explicit.ungradedDiagnostics).toEqual({})
      expect(decodedExplicit.results.find((result) => result.featureId === id)?.status).toBe("probe-todo")
      expect(explicit.assertions).toEqual([])
      expect(decodedExplicit.assertions).toEqual([])
      expect(explicit.screenshotRefs).toEqual([])
      expect(decodedExplicit.screenshotRefs).toEqual([])
      expect(explicit.suiteComplete).toBe(false)
      expect(decodedExplicit.identity).toBe("unverified")

      // The one-path refactor deleted the legacy-callback record. A result that is neither a
      // measurement nor a coverage record is refused loudly instead of silently ungraded.
      const refusal = {
        kind: "collector-error",
        name: "Error",
        message: `Callback for ${id} returned neither an observation nor a not-tested coverage record; its conclusion cannot be graded`,
      }
      expect(legacy.observations).toEqual([])
      expect(decodedLegacy.results).toEqual(legacy.results)
      expect(legacy.ungradedDiagnostics).toEqual({ [id]: refusal })
      expect(decodedLegacy.results.find((result) => result.featureId === id)).toMatchObject({
        status: "probe-invalid",
        reason: refusal.message,
      })
      expect(legacyReplies(legacy.rawReplies)).toEqual({ [id]: trace, ...sharedOwnership })
      expect(legacyReplies(decodedLegacy.rawReplies)).toEqual({ [id]: trace, ...sharedOwnership })
      expect(legacy.assertions).toEqual([])
      expect(decodedLegacy.assertions).toEqual([])
      expect(legacy.screenshotRefs).toEqual([])
      expect(decodedLegacy.screenshotRefs).toEqual([])
      expect(legacy.suiteComplete).toBe(false)
      expect(decodedLegacy.identity).toBe("unverified")

      const expectedReplies = {
        [id]: trace,
        ...sharedOwnership,
        ...(response === undefined ? {} : { [`${id}.callbackResponse`]: response }),
      }
      expect(legacyReplies(explicit.rawReplies)).toEqual(expectedReplies)
      expect(legacyReplies(decodedExplicit.rawReplies)).toEqual(expectedReplies)
    } finally {
      definition.term = original
    }
  },
)

// A result-level note beside an explicit observation must reach the run document, and an
// observation's own note is never replaced by it; the legacy control keeps the result note.
it.each([
  {
    label: "result-note-beside-observation",
    resultNote: "Deterministic result-level note retention fixture",
    observationNote: undefined,
  },
  {
    label: "observation-own-note",
    resultNote: undefined,
    observationNote: "Deterministic observation-level note fixture",
  },
  {
    label: "both-notes",
    resultNote: "Deterministic legacy label",
    observationNote: "Deterministic observation-level note fixture",
  },
])(
  "retains the ProbeCallbackResult note for the $label case and refuses an untyped legacy-shaped result",
  async ({ resultNote, observationNote }) => {
    const id = "device.decrpm"
    const definition = ALL_PROBES.find((probe) => probe.id === id)!
    expect(definition.termWrites).toBe("query")
    expect(definition.termNeedsGeometry).toBeUndefined()
    const original = definition.term
    const resultNoteFields = resultNote === undefined ? {} : { note: resultNote }
    const expectedNote = observationNote ?? resultNote
    const trace = JSON.stringify({ writes: [], queries: [], events: [] })
    const sharedOwnership = { "collector.disposableOwnership": JSON.stringify({ kind: "shared" }) }
    try {
      definition.term = async () => ({
        pass: false,
        ...resultNoteFields,
        tests: [{ id: "criterion", status: "probe-todo", reason: expectedNote! }],
      })
      const explicit = await runProbeBatch({ ids: [id] })
      definition.term = (async () => ({ pass: false, ...resultNoteFields })) as unknown as typeof definition.term
      const legacy = await runProbeBatch({ ids: [id] })
      const decodedExplicit = decodeCollectorDraft(
        "explicit-callback-note.json",
        JSON.stringify(asRun(explicit)),
        manifest,
        sourceRevision,
      ).run
      expect(decodedExplicit.results).toEqual(explicit.results)
      expect(decodedExplicit.results.find((result) => result.featureId === id)?.status).toBe("probe-todo")
      expect(legacyReplies(explicit.rawReplies)).toEqual({ [id]: trace, ...sharedOwnership })
      expect(legacyReplies(decodedExplicit.rawReplies)).toEqual({ [id]: trace, ...sharedOwnership })

      const refusal = {
        kind: "collector-error",
        name: "Error",
        message: `Callback for ${id} returned neither an observation nor a not-tested coverage record; its conclusion cannot be graded`,
      }
      expect(legacy.ungradedDiagnostics).toEqual({ [id]: refusal })
      expect(legacyReplies(legacy.rawReplies)).toEqual({ [id]: trace, ...sharedOwnership })
    } finally {
      definition.term = original
    }
  },
)

// An unowned inline batch must refuse before a callback can send RIS or paint the user's TTY.
it("refuses an unowned mutating callback without sending terminal bytes", async () => {
  const writes: string[] = []
  process.stdout.write = ((text: string) => {
    writes.push(text)
    return true
  }) as typeof process.stdout.write
  const batch = await runProbeBatch({ ids: ["reset.ris"], captureRunId: "a".repeat(32) })
  expect(writes).toEqual([])
  expect(batch.observations).toEqual([])
  expect(batch.results.find((result) => result.featureId === "reset.ris")).toMatchObject({
    status: "probe-todo",
    attempt: { scope: "none" },
  })
  expect(JSON.parse(batch.rawReplies["reset.ris"]!)).toEqual({ writes: [], queries: [], events: [] })
})

it("records an owned default-profile OSC 52 refusal as unmeasured with an empty bound trace", async () => {
  verifiedBatchFixture()
  const writes: string[] = []
  process.stdout.write = ((text: string) => {
    writes.push(text)
    return true
  }) as typeof process.stdout.write
  const batch = await runProbeBatch({ ids: ["extensions.osc52-write"], captureRunId: "a".repeat(32) })
  expect(writes).toEqual([])
  expect(batch.results.filter((result) => ["extensions.osc52-write"].includes(result.featureId))).toMatchObject([
    { status: "probe-todo", featureId: "extensions.osc52-write", rawReplyRef: "extensions.osc52-write" },
  ])
  expect(batch.assertions).toEqual([])
  expect(JSON.parse(batch.rawReplies["extensions.osc52-write"]!)).toEqual({ writes: [], queries: [], events: [] })
})

// A caller cannot manufacture ownership by satisfying the owner's public TypeScript shape.
it("refuses a structural terminal owner even with the same claimed capture ID", async () => {
  const writes: string[] = []
  process.stdout.write = ((text: string) => {
    writes.push(text)
    return true
  }) as typeof process.stdout.write
  const batch = await runProbeBatch({
    ids: ["reset.ris"],
    captureRunId: "a".repeat(32),
    ownedTerminal: geometryOwner(noGeometry),
  })
  expect(writes).toEqual([])
  expect(batch.results.filter((result) => ["reset.ris"].includes(result.featureId))).toMatchObject([
    { status: "probe-todo", featureId: "reset.ris" },
  ])
})

it("allows query-only DECRPM and refuses callbacks requiring disposable ownership", async () => {
  const writes: string[] = []
  const ownedRows = ["modes.color-scheme-reporting", "cursor.move.absolute", "device.xtwinops-20", "extensions.osc99-kitty-notify"]
  process.stdout.write = ((text: string) => {
    writes.push(text)
    if (text === "\x1b[?7$p\x1b[c") process.stdin.emit("data", Buffer.from("\x1b[?7;2$y"))
    return true
  }) as typeof process.stdout.write
  const batch = await runProbeBatch({
    ids: ["device.decrpm", ...ownedRows],
  })
  expect(writes).toEqual(["\x1b[?7$p\x1b[c"])
  const retained = batch.rawReplies["device.decrpm.callLog"]
  expect(JSON.stringify(readCallLog(JSON.parse(retained!)))).toBe(retained)
  expect(batch.observations.find((item) => item.featureId === "device.decrpm")).toMatchObject({
    outcome: "supported",
    assertionType: "query_reply",
  })
  for (const id of ownedRows) {
    expect(batch.results.find((item) => item.featureId === id)).toMatchObject({ status: "probe-todo" })
    expect(JSON.parse(batch.rawReplies[id]!)).toMatchObject({ writes: [], queries: [], events: [] })
  }
})

// #44175 row 5: the size-in-characters reply is compared with a size the terminal did not write itself. The row
// stays ask-only: the question is the only thing written, on an owned terminal and on a reader's own.
const sizeReplier = (writes: string[], reply: string) => (text: string) => {
  writes.push(text)
  if (text === "\x1b[18t\x1b[c") process.stdin.emit("data", Buffer.from(`${reply}\x1b[?62;22c`))
  return true
}

it.each([
  ["equal to", "\x1b[8;30;120t", "supported"],
  ["different from", "\x1b[8;30;118t", "unsupported"],
] as const)("grades a size reply %s the owned terminal's stty size", async (_name, reply, outcome) => {
  verifiedBatchFixture()
  const writes: string[] = []
  process.stdout.write = sizeReplier(writes, reply) as typeof process.stdout.write
  const batch = await runProbeBatch({ ids: ["device.xtwinops-18"], ownedTerminal: geometryOwner(measured(30, 120)) })
  expect(writes).toEqual(["\x1b[18t\x1b[c"])
  expect(batch.observations.find((item) => item.featureId === "device.xtwinops-18")).toMatchObject({ outcome })
})

it.each([
  ["a terminal stream of the same size", { isTTY: true, rows: 20, columns: 61 }, "supported"],
  ["a terminal stream of another size", { isTTY: true, rows: 20, columns: 63 }, "unsupported"],
  ["no terminal stream", {}, undefined],
] as const)("on a terminal we do not own, a size reply meets %s", async (_name, stream, outcome) => {
  const writes: string[] = []
  const batch = await runProbeBatch({
    ids: ["device.xtwinops-18"],
    out: { ...stream, write: sizeReplier(writes, "\x1b[8;20;61t") } as unknown as NodeJS.WriteStream,
  })
  expect(writes).toEqual(["\x1b[18t\x1b[c"])
  const observation = batch.observations.find((item) => item.featureId === "device.xtwinops-18")
  if (outcome) return expect(observation).toMatchObject({ outcome })
  expect(observation).toBeUndefined()
  expect(batch.results.find((item) => item.featureId === "device.xtwinops-18")).toMatchObject({
    status: "probe-todo",
    reason: "The size the system gives this terminal was not read, so the numbers in the reply were not checked",
  })
})

// The column test's cleanup can leave a screen at 80 columns whatever its window is, without the system's size
// changing (herdr 0.9.5, run 37c955b3), so every test that reads the width has to run before it.
it("runs the column test after everything but the two consent tests", () => {
  const order = selectAppProbes().selected.map((probe) => probe.id)
  expect(order.slice(order.indexOf("modes.deccolm"))).toEqual([
    "modes.deccolm",
    "editing.decrqcra",
    "extensions.iterm2-images",
  ])
})

// #44175 row 3: every multiplexer run tells its tests that it is one, Zellij and herdr included. A reply that comes
// back after the multiplexer's own answer to the end marker is then the outer terminal's and decides nothing.
it.each([
  ["Zellij", "after", { kind: "mux", id: "zellij", os: "linux" }, "probe-todo"],
  ["Zellij", "before", { kind: "mux", id: "zellij", os: "linux" }, "supported"],
  ["Kitty", "after", { kind: "term", id: "kitty", os: "linux" }, "supported"],
] as const)("in %s, grades a colour reply %s the end marker's answer", async (_name, place, subject, status) => {
  const reply = "\x1b]11;rgb:0000/0000/0000\x1b\\"
  process.stdout.write = ((text: string) => {
    const answer = place === "after" ? `\x1b[?62;52c${reply}` : `${reply}\x1b[?62;52c`
    if (text === "\x1b]11;?\x07\x1b[c") process.stdin.emit("data", Buffer.from(answer))
    return true
  }) as typeof process.stdout.write
  const batch = await runProbeBatch({ ids: ["extensions.osc11-bg-color"], subject })
  expect(batch.results.find((item) => item.featureId === "extensions.osc11-bg-color")).toMatchObject({
    status,
    ...(status === "probe-todo" && {
      reason:
        "The answer came after the multiplexer's own answer to the end marker, so it came from the terminal around it",
    }),
  })
})

// A real Terminal.app run returned DA1 as the XTVERSION query's sentinel; it was not an XTVERSION reply.
// F1 (27832): that sentinel answered alone through the grace window is now a measured negative, not an
// unknown — the terminal was alive and did not answer the query.
it("projects Terminal.app identity replies without mistaking the DA1 sentinel for XTVERSION", async () => {
  const da1 = "\x1b[?1;2c"
  const da2 = "\x1b[>1;95;0c"
  const sent: string[] = []
  process.stdout.write = ((sequence: string) => {
    sent.push(sequence)
    if (sequence === "\x1b[c") process.stdin.emit("data", Buffer.from(da1))
    if (sequence === "\x1b[>c\x1b[c") process.stdin.emit("data", Buffer.from(da2 + da1))
    if (sequence === "\x1b[>0q\x1b[c") process.stdin.emit("data", Buffer.from(da1))
    return true
  }) as typeof process.stdout.write

  const batch = await runProbeBatch({ ids: ["device.primary-da", "device.secondary-da", "device.xtversion"] })
  expect(sent).toEqual(["\x1b[c", "\x1b[>c\x1b[c", "\x1b[>0q\x1b[c"])
  expect(batch.observations).toMatchObject([
    { featureId: "device.primary-da", outcome: "supported" },
    { featureId: "device.secondary-da", outcome: "supported" },
    // #33165: the sentinel helper marks a fenced silence inconclusive and decides nothing; the recorder grades it
    // once from the row's silence rule, and the default rule is Unsupported (asserted on the result row below).
    {
      featureId: "device.xtversion",
      outcome: "inconclusive",
      assertionType: "query_reply",
      note: expect.stringMatching(/^DA1 answered at \+\d+ms; no reply through the \d+ ms window$/),
    },
  ])
  expect(batch.results.find((result) => result.featureId === "device.xtversion")?.status).toBe("unsupported")
  expect(batch.assertions).toContainEqual({
    featureId: "device.xtversion",
    kind: "negative",
    assertionType: "query_reply",
    expected: "complete XTVERSION DCS >| printable name/version ST",
    observed: expect.stringMatching(/DA1 answered at \+\d+ms; no reply through the \d+ ms window/),
    rawReplyRef: "device.xtversion",
    // The query that got no answer is one call: it sent the question and read the silence.
    decidingCalls: { sent: 0, read: 0 },
  })
  expect(JSON.parse(batch.rawReplies["device.xtversion.callLog"]!).calls[0].args[0]).toBe("\x1b[>0q")
  // Only the live collection names them: the same log, replayed offline as a stored run, gives the check without.
  const stored = { source: { kind: "live" }, rawReplies: batch.rawReplies } as unknown as Parameters<typeof replayRow>[0]
  const { assertions } = (await replayRow(stored, "device.xtversion")).result
  expect(assertions).toMatchObject([{ kind: "negative", assertionType: "query_reply" }])
  expect(assertions![0]).not.toHaveProperty("decidingCalls")
  expect(verifyTerminalIdentity("terminal-app", batch.rawReplies)).toMatchObject({ ok: true, checked: true })
  expect(batch.rawReplies["device.secondary-da"]).toBe(da2 + da1)
  expect(JSON.parse(batch.rawReplies["device.secondary-da.trace"]!)).toMatchObject({
    queries: [{ reason: "reply", raw: da2 + da1 }],
  })
  expect(batch.rawReplies["device.xtversion"]).toBe(da1)
  expect(JSON.parse(batch.rawReplies["device.xtversion.trace"]!)).toMatchObject({
    queries: [{ reason: "sentinel", match: null, raw: da1 }],
  })
})

const originalWrite = process.stdout.write

// The shared registry now resolves IDs; native diagnostics remain the existing CLI contract.
it.each([
  { ids: ["not-a-probe"], message: "Unknown or inapplicable app probe not-a-probe" },
  { ids: ["sgr.bold", "sgr.bold"], message: "Duplicate probe ID in app batch" },
])("keeps native selection diagnostic bytes: $message", async ({ ids, message }) => {
  await expect(runProbeBatch({ ids })).rejects.toThrow(new Error(message))
})

afterEach(() => {
  vi.restoreAllMocks()
  process.stdout.write = originalWrite
  process.stdin.removeAllListeners("data")
  for (const path of receiptDirectories.splice(0)) rmSync(path, { recursive: true, force: true })
  if (originalDisposableReceipt === undefined) delete process.env.TERMINFO_DISPOSABLE_RECEIPT
  else process.env.TERMINFO_DISPOSABLE_RECEIPT = originalDisposableReceipt
})

// These callback/capture contract tests exercise the post-authorization batch path;
// unmocked tests above independently prove a forged adapter cannot authorize it.
function verifiedBatchFixture() {
  vi.spyOn(terminalOwnership, "ownedTerminalVerifiedFor").mockReturnValue(true)
}

/** Every real terminal answers the position question the collector asks before it presses a key or clicks. */
function answerPosition(sequence: string | Uint8Array) {
  if (Buffer.from(sequence).toString("utf8") === "\x1b[6n") process.stdin.emit("data", Buffer.from("\x1b[1;1R"))
}

/** The status question the reader sends behind an unanswered one (#34529). Every measured app answers it. */
function answerStatus(sequence: string | Uint8Array) {
  if (Buffer.from(sequence).toString("utf8") === "\x1b[5n") process.stdin.emit("data", Buffer.from("\x1b[0n"))
}

// @failure Alacritty's four history rows read Untestable from a fixed sentence that nobody had reviewed (#34529).
it.each([
  ["linux", () => terminalOwnership.linuxScrollbackArm({}, undefined, "alacritty")],
  ["macos", () => terminalOwnership.hostedDarwinAppFromExecutablePath("/fixture/Alacritty")],
] as const)("leaves the history rows open for an app without a pane read on %s", async (os, arm) => {
  verifiedBatchFixture()
  const ids = [
    "extensions.osc720-scroll-up",
    "scrollback.accumulate",
    "scrollback.total-lines",
    "erase.screen.scrollback",
  ]
  const batch = await runProbeBatch({
    ids,
    subject: { kind: "term", id: "alacritty", os, version: "0.17.0" },
    ownedTerminal: { ...geometryOwner(measured(24, 80)), ...arm() },
  })
  for (const id of ids) {
    const row = batch.results.find(({ featureId }) => featureId === id)
    expect(row, id).toMatchObject({ status: "probe-todo", reason: "no pane read on this app" })
  }
  expect(batch.observations).toEqual([])
})

it.each(["Cursor", "Code"])("leaves hosted macOS editor scrollback To do without a viewport reader for %s", async (executable) => {
  verifiedBatchFixture()
  const hosted = terminalOwnership.hostedDarwinAppFromExecutablePath(`/fixture/${executable}`)
  const ids = ["scrollback.accumulate", "scrollback.total-lines", "erase.screen.scrollback"]
  const batch = await runProbeBatch({
    ids,
    subject: { kind: "term", id: hosted.id, os: "macos" },
    ownedTerminal: { ...geometryOwner(measured(24, 80)), ...hosted },
  })
  const rows = batch.results.filter(({ featureId }) => ids.includes(featureId))
  expect(rows).toHaveLength(ids.length)
  for (const row of rows) {
    expect(row, row.featureId).toMatchObject({ status: "probe-todo", reason: expect.stringContaining("Page Up or wheel") })
  }
})

// @failure serve.ts builds hosted alacritty's viewport route, but the batch handoff drops it, so the four history
//   rows report the app's "no pane read" declaration instead of our missing held-frame reader (34313).
// @level l1
// @consumer App batch -> probe source handoff -> history rows on hosted alacritty 0.17.0.
it("carries the owner's viewport route into every history row ahead of the declaration, pressing nothing", async () => {
  verifiedBatchFixture()
  const ids = [
    "scrollback.accumulate",
    "scrollback.total-lines",
    "erase.screen.scrollback",
    "extensions.osc720-scroll-up",
  ]
  const pressed: string[] = []
  const batch = await runProbeBatch({
    ids,
    subject: { kind: "term", id: "alacritty", os: "darwin" },
    ownedTerminal: { ...geometryOwner(measured(24, 80)), scrollbackProbeTodo: "no pane read on this app" },
    viewportScroll: { route: "hosted alacritty 0.17.0 fixture route", press: async (step) => void pressed.push(step) },
  })
  const rows = batch.results.filter((result) => ids.includes(result.featureId))
  expect(rows).toHaveLength(4)
  for (const row of rows) {
    expect(row.status, row.featureId).toBe("probe-todo")
    expect(row.reason, row.featureId).toContain("held-viewport read not available")
    expect(row.reason, row.featureId).toContain("hosted alacritty 0.17.0 fixture route")
    expect(row.tests?.some((item) => item.id === "declared-untestable") ?? false, row.featureId).toBe(false)
  }
  expect(pressed).toEqual([])
})

// @failure serve installs the held-viewport reader on the preparation's own source, which the row never sees:
//   the reader is never called, and a reader closed over that source reads no viewport route and records into
//   the calibration. adoptHold is dropped by the row's route wrapper too (@cto 3dd05e18, 34693).
// @level l1
// @consumer App batch preparation -> per-row held-viewport reader -> history row callback.
it("leaves Cursor's other viewport checks open when its Page Up control could not run", async () => {
  verifiedBatchFixture()
  const ids = ["scrollback.accumulate", "scrollback.total-lines", "erase.screen.scrollback", "scrollback.alt-screen",
    "scrollback.viewport-hold-output", "extensions.osc720-scroll-up"]
  const pressed: string[] = []
  const batch = await runProbeBatch({
    ids,
    subject: { kind: "term", id: "cursor", os: "macos", version: "3.35.4" },
    ownedTerminal: geometryOwner(measured(24, 80)),
    viewportScroll: { route: HOSTED_PAGE_ROUTES.cursor, press: async (key) => { pressed.push(key) } },
  })
  for (const id of ids.slice(1)) {
    const row = batch.results.find((result) => result.featureId === id)
    expect(row?.status).toBe("probe-todo")
    expect(row?.attempt?.scope).toBe("none")
    expect(row?.reason).toContain("Cursor Page Up")
  }
  expect(pressed).toEqual([])
})

it("hands a history row the program's own command that empties the history", async () => {
  verifiedBatchFixture()
  const first = ALL_PROBES.find((probe) => probe.id === "scrollback.accumulate")!
  const original = { term: first.term, termNeedsGeometry: first.termNeedsGeometry }
  const posted: string[] = []
  delete first.termNeedsGeometry
  first.term = async (ctx) => {
    await ctx.viewportScroll!.clearHistory!()
    return { pass: false, tests: [{ id: "criterion", status: "probe-todo", reason: "fixture" }] }
  }
  try {
    await runProbeBatch({
      ids: ["scrollback.accumulate"],
      subject: { kind: "term", id: "iterm2", os: "macos", version: "3.7.10" },
      ownedTerminal: geometryOwner(measured(24, 80)),
      viewportScroll: {
        route: HOSTED_PAGE_ROUTES.iterm2,
        press: async () => {},
        clearHistory: async () => void posted.push("cleared"),
      },
    })
    expect(posted).toEqual(["cleared"])
  } finally {
    Object.assign(first, original)
  }
})

it("needs a picture of Cursor's own Page Up, not only a Supported, before its other viewport checks", async () => {
  verifiedBatchFixture()
  const first = ALL_PROBES.find((probe) => probe.id === "scrollback.accumulate")!
  const original = { term: first.term, termWrites: first.termWrites, termNeedsGeometry: first.termNeedsGeometry }
  const secondReason = async (observed: string) => {
    first.termWrites = "query"
    delete first.termNeedsGeometry
    first.term = async () => ({
      pass: true,
      tests: [{ id: "criterion", status: "supported", reason: "fixture" }],
      observation: { outcome: "supported", assertionType: "query_reply" },
      assertions: [{ assertionType: "query_reply", kind: "positive", expected: "a scroll and return", observed }],
    })
    const batch = await runProbeBatch({
      ids: ["scrollback.accumulate", "scrollback.total-lines"],
      subject: { kind: "term", id: "cursor", os: "macos", version: "3.35.4" },
      ownedTerminal: geometryOwner(measured(24, 80)),
      viewportScroll: { route: HOSTED_PAGE_ROUTES.cursor, press: async () => {} },
    })
    expect(batch.results.find((row) => row.featureId === "scrollback.accumulate")?.status).toBe("supported")
    return batch.results.find((row) => row.featureId === "scrollback.total-lines")?.reason
  }
  try {
    expect(await secondReason(JSON.stringify(HOSTED_PAGE_ROUTES.cursor))).toContain("Cursor Page Up did not prove")
  } finally {
    Object.assign(first, original)
  }
})

describe("held-viewport reader handoff (34693)", () => {
  const id = "scrollback.accumulate"
  const definition = ALL_PROBES.find((probe) => probe.id === id)!
  const original = {
    term: definition.term,
    termWrites: definition.termWrites,
    termNeedsGeometry: definition.termNeedsGeometry,
  }
  afterEach(() => Object.assign(definition, original))
  const frameRef = `sha256:${"ab".repeat(32)}`

  async function run(refuse: boolean) {
    verifiedBatchFixture()
    const built: Array<{ featureId: string; source: TermProbeSource }> = []
    const seen: { source?: TermProbeSource; routeAtRead?: string; reads: number; adopted: number } = {
      reads: 0,
      adopted: 0,
    }
    definition.termWrites = "query"
    delete definition.termNeedsGeometry
    definition.term = async (source) => {
      seen.source = source
      source.viewportScroll?.adoptHold?.()
      await source.readViewportReference?.("before the trigger")
      return { pass: false, tests: [{ id: "handoff", status: "probe-todo", reason: "fixture reads the handoff only" }] }
    }
    const heldViewportReaderFor: HeldViewportReaderFor = (row) => {
      built.push({ featureId: row.featureId, source: row.source })
      return {
        read: () => Promise.reject(new Error("fixture holds nothing")),
        reference: () => {
          seen.reads++
          seen.routeAtRead = row.source.viewportScroll?.route
          row.record({ frame: { role: "control", ref: frameRef, capturedAt: 1, label: "held reference" }, trace: {} })
          return Promise.resolve({ status: "unavailable", reason: "capture-failed", detail: "fixture" } as const)
        },
      }
    }
    const batch = await runProbeBatch({
      ids: [id],
      subject: { kind: "term", id: "alacritty", os: "darwin", version: "0.17.0" },
      ownedTerminal: geometryOwner(measured(24, 80)),
      viewportScroll: {
        route: "hosted alacritty 0.17.0 fixture route",
        press: async () => {},
        adoptHold: () => void seen.adopted++,
      },
      prepareCapture: ({ source }) => {
        if (refuse) source.captureGeometryRefusal = "fixture refused the grid"
        return Promise.resolve({ heldViewportReaderFor })
      },
    })
    return { batch, built, seen }
  }

  it("builds the reader for the row's own source, route and captures", async () => {
    const { batch, built, seen } = await run(false)
    expect(built.map((row) => row.featureId)).toEqual([id])
    // #30932 AC1: the callback receives the withCallLog proxy over the row's own probeSource, so the reader
    // built from `built[0].source` is wired onto `seen.source` and logged into `<id>.callLog`.
    expect(seen.source?.viewportScroll?.route).toBe(built[0]?.source.viewportScroll?.route)
    expect(seen.source?.readViewportReference).toBeTypeOf("function")
    expect(seen.source?.readHeldViewport).toBeTypeOf("function")
    expect(typeof batch.rawReplies[id + ".callLog"]).toBe("string")
    expect([seen.reads, seen.adopted]).toEqual([1, 1])
    expect(seen.routeAtRead).toBe("hosted alacritty 0.17.0 fixture route")
    expect(batch.screenshotRefs).toContain(frameRef)
    expect(
      (JSON.parse(batch.rawReplies[id] ?? "{}") as { captures?: Array<{ frame: ObservationFrame }> }).captures?.map(
        (capture) => capture.frame.ref,
      ),
    ).toEqual([frameRef])
  })

  it("installs no reader when the preparation refused the grid", async () => {
    const { built, seen } = await run(true)
    expect(built).toEqual([])
    expect(seen.source?.readViewportReference).toBeUndefined()
    expect(seen.source?.readHeldViewport).toBeUndefined()
    expect(seen.reads).toBe(0)
  })
})

// @failure A run whose geometry is unavailable reports the declaration instead of the geometry refusal, hiding
//   that this run could not establish the grid its row needs (@cto 34005 ruling: the refusal wins).
// @level l1
// @consumer App batch geometry check -> declared-untestable row precedence.
it("lets the geometry refusal win over the no-pane-read declaration when geometry is unavailable", async () => {
  verifiedBatchFixture()
  const batch = await runProbeBatch({
    ids: ["extensions.osc720-scroll-up"],
    subject: { kind: "term", id: "cursor", os: "darwin" },
    ownedTerminal: { ...geometryOwner(noGeometry), scrollbackProbeTodo: "no pane read on this app" },
  })
  const row = batch.results.find((result) => result.featureId === "extensions.osc720-scroll-up")
  expect(row?.status).toBe("probe-todo")
  expect(row?.reason).toMatch(/^Grant geometry unavailable: /u)
  expect(row?.tests?.map((item) => item.id)).toEqual(["geometry"])
})

// @failure The native focus recorder loses an enable-time report before it attaches stdin.
// The mode-only fixtures emit during focusRoundTrip, after the listener is already attached.
// @level l1
// @consumer App native batch -> focus tracking callback -> retained TTY query bytes.
it("retains the focus report emitted while enabling 1004", async () => {
  verifiedBatchFixture()
  const directory = mkdtempSync(join(tmpdir(), "terminfo-disposable-receipts-"))
  receiptDirectories.push(directory)
  const receiptPath = join(directory, "host-measured.json")
  writeFileSync(receiptPath, JSON.stringify(validContainerReceipt()))
  process.env.TERMINFO_DISPOSABLE_RECEIPT = receiptPath
  let enabled = false
  process.stdout.write = ((chunk: string | Uint8Array) => {
    const text = typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8")
    answerPosition(text)
    if (text === "\x1b[?1004$p\x1b[c") process.stdin.emit("data", Buffer.from("\x1b[?1004;2$y"))
    if (text === "\x1b[?1004h") {
      enabled = true
      process.stdin.emit("data", Buffer.from("\x1b[I"))
    }
    if (text === "\x1b[?1004l") enabled = false
    return true
  }) as typeof process.stdout.write
  const batch = await runProbeBatch({
    ids: ["modes.focus-tracking"],
    subject: { kind: "term", id: "kitty", os: "linux" },
    ownedTerminal: geometryOwner(noGeometry),
    input: {
      injectClick: async () => {},
      injectKey: async () => {
        process.stdin.emit("data", Buffer.from("a"))
      },
      focusRoundTrip: async () => {
        if (enabled) process.stdin.emit("data", Buffer.from("\x1b[O\x1b[I"))
        return {
          ownedWindowId: "42",
          helperWindowId: "543",
          focusedWindowIds: ["42", "543", "42"] as [string, string, string],
        }
      },
    },
  })
  expect(batch.ungradedDiagnostics).toEqual({})
  const trace = JSON.parse(batch.rawReplies["modes.focus-tracking"]!) as {
    queries: Array<{ sequence: string; raw: string }>
  }
  // The collector's position questions are answered outside the reads the test made.
  const reads = trace.queries.slice(1).filter((query) => query.sequence !== "\x1b[6n")
  expect(reads.map((query) => query.raw)).toEqual(["\x1b[Ia", "\x1b[O\x1b[I", "a", "a"])
  expect(trace.queries.filter((query) => query.sequence === "\x1b[6n").map((query) => query.raw)).toEqual(
    Array.from({ length: 4 }, () => "\x1b[1;1R"),
  )
  expect(batch.results.find((row) => row.featureId === "modes.focus-tracking")?.status).toBe("supported")
  expect(JSON.parse(batch.assertions[0]!.observed)).toMatchObject({
    enableTimeReport: "\x1b[I",
    roundTrip: "\x1b[O\x1b[I",
    focus: {
      enabled: { ownedWindowId: "42", helperWindowId: "543", focusedWindowIds: ["42", "543", "42"] },
      reset: { ownedWindowId: "42", helperWindowId: "543", focusedWindowIds: ["42", "543", "42"] },
    },
  })
})

// @failure A key or click overtakes the mode switch written just before it, so a working terminal's readings come
//   out one step late (Windows Terminal 1.21, 2026-11-29), or a press goes out to a terminal that answers nothing.
// @level l1
// @consumer App native batch -> owned input device -> every callback that presses a key or clicks (#44175 A).
describe("the position question before a press", () => {
  /** Reads what was written only when a question follows it, or once it has handled the next key. */
  function slowTerminal(kind: { mute?: true }) {
    let [unread, applicationCursor] = ["", false]
    const pressed: string[] = []
    const read = () => {
      for (const [, on] of unread.matchAll(/\x1b\[\?1([hl])/g)) applicationCursor = on === "h"
      unread = ""
    }
    const sends = (bytes: string) => process.stdin.emit("data", Buffer.from(bytes))
    process.stdout.write = ((chunk: string | Uint8Array) => {
      const text = Buffer.from(chunk).toString("utf8")
      if (text === "\x1b[?1$p\x1b[c") sends("\x1b[?1;2$y")
      else if (text !== "\x1b[6n") unread += text
      else if (!kind.mute) {
        read()
        sends("\x1b[1;1R")
      }
      return true
    }) as typeof process.stdout.write
    const input = {
      injectClick: async () => {},
      injectKey: async (key: string) => {
        pressed.push(key)
        sends(key === "Up" ? (applicationCursor ? "\x1bOA" : "\x1b[A") : key)
        read()
      },
    }
    return { input, pressed }
  }

  const applicationCursor = async (kind: { mute?: true }) => {
    verifiedBatchFixture()
    const directory = mkdtempSync(join(tmpdir(), "terminfo-disposable-receipts-"))
    receiptDirectories.push(directory)
    const receiptPath = join(directory, "host-measured.json")
    writeFileSync(receiptPath, JSON.stringify(validContainerReceipt()))
    process.env.TERMINFO_DISPOSABLE_RECEIPT = receiptPath
    const terminal = slowTerminal(kind)
    const batch = await runProbeBatch({
      ids: ["modes.application-cursor"],
      subject: { kind: "term", id: "kitty", os: "linux" },
      ownedTerminal: geometryOwner(noGeometry),
      input: terminal.input,
    })
    return { row: batch.results.find((result) => result.featureId === "modes.application-cursor"), ...terminal }
  }

  it("presses only once the terminal has read the switch", async () => {
    const { row, pressed } = await applicationCursor({})
    expect(row).toMatchObject({ status: "supported" })
    expect(pressed).toEqual(["a", "Up", "a", "Up", "a", "Up", "a"])
  })

  // #34529, run 52871415766: a second tab had opened, and ten plain a's went into its shell.
  it.each(["windows", "linux", "macos"] as const)("on %s, a plain a that never comes back ends the run after one press", async (os) => {
    verifiedBatchFixture()
    const { input } = slowTerminal({})
    const pressed: string[] = []
    const ran: string[] = []
    const probes = ["device.primary-da", "device.secondary-da"].map((id) => ALL_PROBES.find((probe) => probe.id === id)!)
    const originals = probes.map((probe) => probe.term)
    try {
      for (const probe of probes) {
        probe.term = async (ctx) => {
          ran.push(probe.id)
          if (probe !== probes[0]) return notTestedResult("Later row", {})
          for (let attempt = 0; attempt < 2; attempt += 1) await ctx.readInput!(/^a$/, 50, () => ctx.input!.injectKey("a"))
          return notTestedResult("No key came back", {})
        }
      }
      const run = runProbeBatch({
        ids: probes.map((probe) => probe.id),
        subject: { kind: "term", id: "windows-terminal", os },
        ownedTerminal: geometryOwner(noGeometry),
        input: { ...input, injectKey: async (key: string) => void pressed.push(key) },
      })
      await expect(run).rejects.toThrow('a plain "a" pressed in device.primary-da never came back')
      expect(pressed).toEqual(["a"])
      expect(ran).toEqual(["device.primary-da"])
    } finally {
      probes.forEach((probe, index) => (probe.term = originals[index]!))
    }
  })

  it.each([
    ["after a focus report", "\x1b[Ia"],
    ["as a Kitty key", "\x1b[97u"],
    ["as a capital", "A"],
  ])("a plain a that arrives %s doesn't end the run", async (_name, arrives) => {
    verifiedBatchFixture()
    const { input } = slowTerminal({})
    const probe = ALL_PROBES.find((entry) => entry.id === "device.primary-da")!
    const original = probe.term
    try {
      probe.term = async (ctx) => {
        await ctx.readInput!(/^a$/, 50, () => ctx.input!.injectKey("a"))
        return notTestedResult("Something else came", {})
      }
      const batch = await runProbeBatch({
        ids: [probe.id],
        subject: { kind: "term", id: "windows-terminal", os: "windows" },
        ownedTerminal: geometryOwner(noGeometry),
        input: { ...input, injectKey: async () => void process.stdin.emit("data", Buffer.from(arrives)) },
      })
      expect(batch.results.find((row) => row.featureId === probe.id)?.status).toBe("probe-todo")
    } finally {
      probe.term = original
    }
  })

  it("a missing a after a click or another key doesn't end the run", async () => {
    verifiedBatchFixture()
    const { input } = slowTerminal({})
    const probe = ALL_PROBES.find((entry) => entry.id === "device.primary-da")!
    const original = probe.term
    try {
      probe.term = async (ctx) => {
        await ctx.readInput!(/^a$/, 50, async () => {
          await ctx.input!.injectClick(1)
          await ctx.input!.injectKey("a")
        })
        await ctx.readInput!(/^a$/, 50, () => ctx.input!.injectKey("ctrl+i"))
        return notTestedResult("Both reads stayed empty", {})
      }
      const batch = await runProbeBatch({
        ids: [probe.id],
        subject: { kind: "term", id: "windows-terminal", os: "windows" },
        ownedTerminal: geometryOwner(noGeometry),
        input: { ...input, injectKey: async () => {} },
      })
      expect(batch.results.find((row) => row.featureId === probe.id)?.status).toBe("probe-todo")
    } finally {
      probe.term = original
    }
  })

  it("presses nothing and gives no result when the question stays unanswered", async () => {
    const { row, pressed } = await applicationCursor({ mute: true })
    expect(row).toMatchObject({ status: "probe-todo", reason: POSITION_UNANSWERED })
    expect(row?.tests).toMatchObject([{ id: "criterion", status: "probe-todo", reason: POSITION_UNANSWERED }])
    expect(pressed).toEqual([])
  })

  // #44175 12 (@cpo/term, @cto 1c73b610): Zellij 0.46.1 holds a pane's output while the view is scrolled back, so
  // the wheel-down that brings the view back is the one press that must go out unanswered — otherwise the pane stays
  // stuck and every row after it is lost. The question still goes out first, and the unanswered press is named.
  it("presses the wheel-down that brings a scrolled-back view back, and the page answers again after it", async () => {
    verifiedBatchFixture()
    let mute = false
    const presses: string[] = []
    process.stdout.write = ((chunk: string | Uint8Array) => {
      const text = Buffer.from(chunk).toString("utf8")
      if (!mute && text === "\x1b[6n") process.stdin.emit("data", Buffer.from("\x1b[1;1R"))
      if (!mute && text === "\x1b[5n") process.stdin.emit("data", Buffer.from("\x1b[0n"))
      return true
    }) as typeof process.stdout.write
    const input = {
      injectClick: async (button: number) => {
        presses.push(`click ${button}`)
      },
      injectKey: async (key: string) => {
        presses.push(`key ${key}`)
      },
    }
    const first = ALL_PROBES.find((probe) => probe.id === "device.primary-da")!
    const second = ALL_PROBES.find((probe) => probe.id === "device.secondary-da")!
    const originals = [first.term, second.term]
    try {
      first.term = async (ctx) => {
        await ctx.input!.injectClick(4)
        mute = true
        await ctx.input!.injectClick(5)
        mute = false
        await ctx.input!.injectKey("a")
        return notTestedResult("The scrolled-back view came back", {})
      }
      second.term = async (ctx) => {
        await ctx.input!.injectKey("b")
        return notTestedResult("The next row's press reached the page", {})
      }
      const batch = await runProbeBatch({
        ids: [first.id, second.id],
        ownedTerminal: geometryOwner(noGeometry),
        input,
      })
      expect(presses).toEqual(["click 4", "click 5", "key a", "key b"])
      expect(batch.results.find((row) => row.featureId === first.id)).toMatchObject({ status: "probe-todo" })
      expect(batch.results.find((row) => row.featureId === second.id)).toMatchObject({ status: "probe-todo" })
    } finally {
      first.term = originals[0]
      second.term = originals[1]
    }
  })

  it("presses no click when the question stays unanswered", async () => {
    verifiedBatchFixture()
    const presses: number[] = []
    process.stdout.write = (() => true) as typeof process.stdout.write
    const definition = ALL_PROBES.find((probe) => probe.id === "device.primary-da")!
    const original = definition.term
    try {
      definition.term = async (ctx) => {
        await ctx.input!.injectClick(1)
        return notTestedResult("A click that never reached the terminal", {})
      }
      const batch = await runProbeBatch({
        ids: [definition.id],
        ownedTerminal: geometryOwner(noGeometry),
        input: {
          injectClick: async (button: number) => {
            presses.push(button)
          },
          injectKey: async () => {},
        },
      })
      expect(presses).toEqual([])
      expect(batch.results.find((result) => result.featureId === definition.id)).toMatchObject({
        status: "probe-todo",
        reason: POSITION_UNANSWERED,
      })
    } finally {
      definition.term = original
    }
  })

  it("stops the run when five wheel-downs bring no answer back, and no later row gets a result", async () => {
    verifiedBatchFixture()
    const presses: number[] = []
    const ran: string[] = []
    process.stdout.write = (() => true) as typeof process.stdout.write
    const first = ALL_PROBES.find((probe) => probe.id === "device.primary-da")!
    const second = ALL_PROBES.find((probe) => probe.id === "device.secondary-da")!
    const originals = [first.term, second.term]
    try {
      first.term = async (ctx) => {
        ran.push(first.id)
        for (let press = 0; press < 5; press += 1) await ctx.input!.injectClick(5)
        await ctx.input!.injectKey("a")
        return notTestedResult("The page never came back", {})
      }
      second.term = async () => {
        ran.push(second.id)
        return notTestedResult("A later row must not run", {})
      }
      const batch = await runProbeBatch({
        ids: [first.id, second.id],
        ownedTerminal: geometryOwner(noGeometry),
        input: {
          injectClick: async (button: number) => {
            presses.push(button)
          },
          injectKey: async () => {},
        },
      })
      expect(presses).toEqual([5, 5, 5, 5, 5])
      expect(ran).toEqual([first.id])
      expect(batch.results.find((row) => row.featureId === first.id)).toMatchObject({
        status: "probe-todo",
        reason: POSITION_UNANSWERED,
      })
      expect(batch.results.find((row) => row.featureId === second.id)).toMatchObject({
        status: "probe-todo",
        attempt: { scope: "none" },
        reason: expect.stringContaining("five wheel-down presses"),
      })
    } finally {
      first.term = originals[0]
      second.term = originals[1]
    }
  }, 20000)

  // #44175 12, cto's condition 2 (@cto 1c73b610, review @dev/25): a row that pressed the wheel-down with no answer to
  // the position question keeps no Yes and no No. The press goes to the log this run keeps, never onto the page.
  it.each([
    ["supported", true],
    ["unsupported", false],
  ] as const)("a row that pressed an unanswered wheel-down ends No result yet, not the %s its own test gives", async (outcome, pass) => {
    verifiedBatchFixture()
    const presses: number[] = []
    const terminalBytes: string[] = []
    const runLog: string[] = []
    const stderrBytes: string[] = []
    const definition = ALL_PROBES.find((probe) => probe.id === "device.primary-da")!
    const original = definition.term
    const stderrWrite = process.stderr.write
    process.stdout.write = ((chunk: string | Uint8Array) => {
      terminalBytes.push(Buffer.from(chunk).toString("utf8"))
      return true
    }) as typeof process.stdout.write
    process.stderr.write = ((chunk: string | Uint8Array) => {
      stderrBytes.push(Buffer.from(chunk).toString("utf8"))
      return true
    }) as typeof process.stderr.write
    try {
      definition.term = async (ctx) => {
        await ctx.input!.injectClick(5)
        return {
          pass,
          response: '{"measured":"' + outcome + '"}',
          note: "the pictures say it",
          observation: { outcome, assertionType: "query_reply" as const, note: "the pictures say it" },
          assertions: [
            {
              assertionType: "query_reply" as const,
              kind: pass ? ("positive" as const) : ("negative" as const),
              expected: "the picture after the press",
              observed: "the picture after the press",
            },
          ],
        }
      }
      const batch = await runProbeBatch({
        ids: [definition.id],
        // #44175 12: the message goes where this run keeps it, and the pane never sees it (@cpo/term, Zellij).
        runMessage: (line) => {
          runLog.push(line)
        },
        ownedTerminal: geometryOwner(noGeometry),
        input: {
          injectClick: async (button: number) => {
            presses.push(button)
          },
          injectKey: async () => {},
        },
      })
      const row = batch.results.find((result) => result.featureId === definition.id)
      expect(presses, "the press went out, because it is the only way back from a held view").toEqual([5])
      expect(row).toMatchObject({
        status: "probe-todo",
        reason: expect.stringContaining("with no answer to the position question, so this row has no result yet"),
      })
      expect(runLog.join(""), "the run log names the press and its count").toContain(
        "#44175 12: " + definition.id + " presses wheel-down without an answer to the position question",
      )
      expect(terminalBytes.join(""), "not one byte of that line lands on the page we measure").not.toContain("#44175 12")
      expect(stderrBytes.join(""), "and not on stderr, which a multiplexer shows in that same pane").toBe("")
    } finally {
      definition.term = original
      process.stderr.write = stderrWrite
    }
  })

  it.each([
    ["supported", true],
    ["unsupported", false],
  ] as const)("the same %s row keeps its grade when its own press was answered", async (outcome, pass) => {
    verifiedBatchFixture()
    const definition = ALL_PROBES.find((probe) => probe.id === "device.primary-da")!
    const original = definition.term
    process.stdout.write = ((chunk: string | Uint8Array) => {
      if (Buffer.from(chunk).toString("utf8") === "\x1b[6n") process.stdin.emit("data", Buffer.from("\x1b[1;1R"))
      return true
    }) as typeof process.stdout.write
    try {
      definition.term = async (ctx) => {
        await ctx.input!.injectClick(5)
        return {
          pass,
          response: '{"measured":"' + outcome + '"}',
          note: "the pictures say it",
          observation: { outcome, assertionType: "query_reply" as const, note: "the pictures say it" },
          assertions: [
            {
              assertionType: "query_reply" as const,
              kind: pass ? ("positive" as const) : ("negative" as const),
              expected: "the picture after the press",
              observed: "the picture after the press",
            },
          ],
        }
      }
      const batch = await runProbeBatch({
        ids: [definition.id],
        ownedTerminal: geometryOwner(noGeometry),
        input: { injectClick: async () => {}, injectKey: async () => {} },
      })
      expect(batch.results.find((result) => result.featureId === definition.id)).toMatchObject({ status: outcome })
    } finally {
      definition.term = original
    }
  })

  it("asks before a press, and never between a press and the end of its read", async () => {
    verifiedBatchFixture()
    const seen: string[] = []
    process.stdout.write = ((chunk: string | Uint8Array) => {
      if (Buffer.from(chunk).toString("utf8") === "\x1b[6n") seen.push("question")
      answerPosition(chunk)
      return true
    }) as typeof process.stdout.write
    const definition = ALL_PROBES.find((probe) => probe.id === "device.primary-da")!
    const original = definition.term
    try {
      definition.term = async (ctx) => {
        await ctx.input!.injectKey("Prior")
        await ctx.readInput!(/a$/, 1000, async () => {
          await ctx.input!.injectClick(1)
          await ctx.input!.injectKey("a")
        })
        await ctx.input!.injectMove!(32, 48)
        await ctx.input!.injectDrag!(1)
        return notTestedResult("Input order exercised", {})
      }
      await runProbeBatch({
        ids: [definition.id],
        ownedTerminal: geometryOwner(noGeometry),
        input: {
          injectKey: async (key) => {
            seen.push(key)
            if (key === "a") process.stdin.emit("data", Buffer.from("a"))
          },
          injectClick: async () => {
            seen.push("click")
          },
          injectMove: async () => {
            seen.push("move")
          },
          injectDrag: async () => {
            seen.push("drag")
          },
        },
      })
      const acts = ["Prior", "click", "a", "move", "drag"]
      expect(seen).toEqual(acts.flatMap((act) => (act === "a" ? [act] : ["question", act])))
    } finally {
      definition.term = original
    }
  })
})

// @failure #44175 A: a press the collector refused is no reading, so it must not be graded as a
// terminal failure — with a picture taken before it or with none at all. Removing the refusal
// phrase from the collector's own error path reddens the picture case only: with no picture the
// press is refused either way, so that case holds. An error that is not a refused press, after a
// picture, must stay the terminal's failure.
// @level l1
// @consumer App native batch -> owned input device -> a press that refuses after a capture.
describe("a press the collector refused claims no pixels and fails no terminal", () => {
  it.each([
    ["with a picture taken before it", true, false],
    ["with no picture at all", false, false],
    ["after a picture, when the failure is not a refused press", true, true],
  ] as const)("grades a press that refuses %s", async (_label, picture, otherError) => {
    verifiedBatchFixture()
    process.stdout.write = ((sequence: string | Uint8Array) => {
      answerPosition(sequence)
      return true
    }) as typeof process.stdout.write
    const definition = ALL_PROBES.find((probe) => probe.id === "device.primary-da")!
    const original = definition.term
    try {
      definition.term = async (ctx) => {
        if (picture) await ctx.capture!({ role: "target", label: "Frame taken before the press" })
        await ctx.input!.injectClick(1)
        return notTestedResult("A press that never reached the terminal", {})
      }
      const batch = await runProbeBatch({
        ids: ["device.primary-da"],
        ownedTerminal: geometryOwner(measured(24, 80)),
        capture: async ({ role, label }) => ({
          frame: { role, label, capturedAt: 1, ref: `sha256:${"a".repeat(64)}`, pixelsDigest: "unchanged-surface" },
          trace: {},
        }),
        input: {
          injectKey: async () => {},
          injectClick: async () => {
            throw new Error(
              otherError
                ? "the grid changed under the press"
                : `macOS left refused: ${POINTER_NOT_QUALIFIED}; this hosted install posts keys only (34313)`,
            )
          },
        },
      })
      const row = batch.results.find((result) => result.featureId === "device.primary-da")
      if (otherError) {
        expect(batch.ungradedDiagnostics["device.primary-da"]).toBeUndefined()
        expect(batch.observations).toMatchObject([
          { featureId: "device.primary-da", outcome: "error", reason: "collector-error", assertionType: "screenshot" },
        ])
        expect(row?.status).toBe("probe-invalid")
      } else {
        expect(batch.ungradedDiagnostics["device.primary-da"]).toMatchObject({
          kind: "collector-error",
          message: expect.stringContaining(POINTER_NOT_QUALIFIED),
        })
        expect(batch.observations).toEqual([])
        expect(row).toMatchObject({ status: "probe-todo", hostGap: "pointer-not-qualified" })
        expect(row?.reason).toContain("pointer route not yet qualified")
      }
    } finally {
      definition.term = original
    }
  })
})

// @failure A Linux-owned motion fixture is dropped before the OSC22 callback can place its pointer.
// The focus case exercises another optional method, so it cannot detect missing motion forwarding.
// @level l1
// @consumer App native batch -> OSC22 pointer-image callback -> owned XTEST input.
it("forwards owned buttonless motion with its fixture binding", async () => {
  verifiedBatchFixture()
  process.stdout.write = ((sequence: string | Uint8Array) => {
    answerPosition(sequence)
    return true
  }) as typeof process.stdout.write
  const definition = ALL_PROBES.find((probe) => probe.id === "device.primary-da")!
  const original = definition.term
  const moves: number[][] = []
  const input = {
    injectClick: async () => {},
    injectKey: async () => {},
    async injectMove(x: number, y: number) {
      expect(this).toBe(input)
      moves.push([x, y])
    },
  }
  try {
    definition.term = async (ctx) => {
      if (!ctx.input?.injectMove) throw new Error("Missing owned motion fixture")
      await ctx.input.injectMove(32, 48)
      return notTestedResult("Motion forwarding exercised", {})
    }
    await runProbeBatch({
      ids: [definition.id],
      ownedTerminal: geometryOwner(noGeometry),
      input,
    })
    expect(moves).toEqual([[32, 48]])
  } finally {
    definition.term = original
  }
})

// @failure A probe-scoped window resize loses its declaring featureId or receiver binding when wrapped per probe.
// @level l1
// @consumer App native batch -> resizeWindow probe callback -> Linux collector declared-resize guard (#32791).
it("forwards owned resizeWindow with the declaring probe id and fixture binding", async () => {
  verifiedBatchFixture()
  process.stdout.write = (() => true) as typeof process.stdout.write
  const definition = ALL_PROBES.find((probe) => probe.id === "device.primary-da")!
  const original = definition.term
  const resizes: Array<[number, number, string | undefined]> = []
  const input = {
    injectClick: async () => {},
    injectKey: async () => {},
    async resizeWindow(width: number, height: number, featureId?: string) {
      expect(this).toBe(input)
      resizes.push([width, height, featureId])
      return { width: 800, height: 600 }
    },
  }
  try {
    definition.term = async (ctx) => {
      if (!ctx.input?.resizeWindow) throw new Error("Missing owned resize fixture")
      expect(await ctx.input.resizeWindow(520, 600)).toEqual({ width: 800, height: 600 })
      return notTestedResult("Resize forwarding exercised", {})
    }
    await runProbeBatch({
      ids: [definition.id],
      ownedTerminal: geometryOwner(noGeometry),
      input,
    })
    expect(resizes).toEqual([[520, 600, definition.id]])
  } finally {
    definition.term = original
  }
})

it.each(
  ["extensions.osc2-title", "device.xtwinops-22", "device.xtwinops-23"].flatMap((id) =>
    ["controls", "query"].map((failure) => ({ id, failure })),
  ),
)(
  "names Screen's missing own-title reader after $failure fails: $id",
  async ({ id, failure }) => {
    verifiedBatchFixture()
    process.stdout.write = (() => true) as typeof process.stdout.write
    const batch = await runProbeBatch({
      ids: [id],
      subject: { kind: "mux", id: "screen", os: "linux" },
      ownedTerminal: {
        ...geometryOwner(noGeometry),
        readTitle: async () => {
          if (failure === "query") throw new Error("screen -Q title is unavailable")
          return "unchanged Screen title"
        },
      },
    })
    const row = batch.results.find((result) => result.featureId === id)!
    expect(row.status).toBe("probe-todo")
    expect(row.reason).toMatch(/Screen.*screen -Q title/)
    expect(batch.assertions).toEqual([])
    const reads = (JSON.parse(batch.rawReplies[id]!) as { titleReads: unknown[] }).titleReads
    if (failure === "query") expect(reads).toEqual([{ error: "screen -Q title is unavailable" }])
    else expect(reads.length).toBeGreaterThan(1)
    // #34932 red (@dev/fixer f4aa844d): a reader that never shows a set spends one settle budget, not one per set. The
    // old code took 8.2 s here and passed only under a project timeout above vitest's 5 s default, so the bound is pinned.
  },
  5_000,
)

// #33375: the OSC 7 title reader installs from the owned run, never from a subject name. The first assertion
// is the installation itself: an App that used to fall through now reads its own title. Only Ghostty, whose
// deciding negative is established, reads Unsupported when the title carries no path.
it.each([
  { subject: { kind: "term", id: "alacritty", os: "linux" }, expected: "probe-todo" },
  { subject: { kind: "term", id: "kitty", os: "linux" }, expected: "probe-todo" },
  { subject: { kind: "term", id: "wezterm", os: "linux" }, expected: "probe-todo" },
  { subject: { kind: "term", id: "ghostty", os: "linux" }, expected: "unsupported" },
] as const)("installs the OSC 7 title reader on $subject.id without a name gate", async ({ subject, expected }) => {
  verifiedBatchFixture()
  let title = "incoming App title"
  process.stdout.write = ((bytes: string) => {
    const match = /^\x1b\]2;([^\x07]*)\x07$/.exec(bytes)
    if (match) title = match[1]!
    return true
  }) as typeof process.stdout.write
  const id = "extensions.osc7-cwd"
  const batch = await runProbeBatch({
    ids: [id],
    subject,
    ownedTerminal: { ...geometryOwner(noGeometry), readTitle: async () => title, titleRereads: 2 },
  })
  const row = batch.results.find((result) => result.featureId === id)!
  const trace = JSON.parse(batch.rawReplies[id]!) as { titleReads: unknown[] }
  expect(trace.titleReads.length).toBeGreaterThan(1)
  expect({ status: row.status, reason: row.reason }).toMatchObject(
    expected === "probe-todo"
      ? { status: "probe-todo", reason: expect.stringMatching(/carried neither OSC 7 path/) }
      : { status: "unsupported" },
  )
})

// #34529: a Windows window has one title and no icon name, and only an owned run is graded from the console's trace.
it.each([
  { os: "windows", owned: true, icon: "unsupported", mark: "unsupported" },
  { os: "linux", owned: true, icon: "probe-todo", mark: "unsupported" },
  { os: "windows", owned: false, icon: "probe-todo", mark: "probe-todo" },
] as const)("grades OSC 1 and OSC 3008 from what a $os run owns: $owned", async ({ os, owned, icon, mark }) => {
  verifiedBatchFixture()
  vi.spyOn(terminalOwnership, "ownedTerminalVerifiedFor").mockReturnValue(owned)
  let title = "incoming App title"
  process.stdout.write = ((bytes: string) => {
    const match = /^\x1b\][12];([^\x07]*)\x07$/.exec(bytes)
    if (match) title = match[1]!
    return true
  }) as typeof process.stdout.write
  const both = (body: string, verdict: "OK" | "FAIL") => ({ body, bel: verdict, st: verdict })
  const ids = ["extensions.osc1-icon", "extensions.osc3008-context"]
  const batch = await runProbeBatch({
    ids,
    subject: { kind: "term", id: "conhost", os },
    ownedTerminal: { ...geometryOwner(noGeometry), readTitle: async () => title, titleRereads: 2 },
    readParserTrace: async (commands) => ({
      known: { ...both("2;t", "OK"), effect: true },
      unknown: both("7779;n", "FAIL"),
      commands: commands.map((body) => both(body, body.startsWith("3008") ? "FAIL" : "OK")),
    }),
  })
  expect(ids.map((id) => batch.results.find((row) => row.featureId === id)?.status)).toEqual([icon, mark])
  expect(title).toBe("incoming App title")
})

// @failure Run 52861588702: a row that writes nothing itself was graded from the console's trace without naming its
//   reply, so the reader of finished runs refused the whole run ("extensions.notifications lacks bound negative
//   assertion").
// @level l1
// @consumer the console's trace -> native recorder -> strict daemon capture reader.
it("keeps every row the console's trace decides readable in the finished run", { timeout: 60_000 }, async () => {
  verifiedBatchFixture()
  const directory = mkdtempSync(join(tmpdir(), "terminfo-disposable-receipts-"))
  receiptDirectories.push(directory)
  const receipt = join(directory, "host-measured.json")
  writeFileSync(receipt, JSON.stringify({ ...hostedLaunchReceipt(), appLaunch: undefined }))
  process.env.TERMINFO_DISPOSABLE_RECEIPT = receipt
  let title = "incoming App title"
  process.stdout.write = ((bytes: string) => {
    const match = /^\x1b\][012];([^\x07]*)\x07$/.exec(bytes)
    if (match) title = match[1]!
    answerPosition(bytes)
    answerStatus(bytes)
    if (Buffer.from(bytes).toString("utf8").includes("\x1b[c"))
      queueMicrotask(() => process.stdin.emit("data", Buffer.from("\x1b[?62c")))
    return true
  }) as typeof process.stdout.write
  const both = (body: string, verdict: "OK" | "FAIL") => ({ body, bel: verdict, st: verdict })
  const oscTracedIds = Object.entries(TRACED_COMMANDS)
    .filter(([, cmds]) => cmds.every((cmd) => !cmd.startsWith("CSI ")))
    .map(([id]) => id)
  const ids = ["extensions.osc0-icon-title", ...oscTracedIds]
  const batch = await runProbeBatch({
    ids,
    subject: { kind: "term", id: "conhost", os: "windows" },
    ownedTerminal: { ...geometryOwner(measured(24, 80)), readTitle: async () => title, titleRereads: 2 },
    // OSC 11 has colored the whole console, so no picture after it has the calibrated background.
    capture: async () => {
      throw new Error(`projected frame modal background (18,52,86) ${BACKGROUND_NOT_CALIBRATED} (12,12,12)`)
    },
    readParserTrace: async (commands) => ({
      known: { ...both("2;t", "OK"), effect: true },
      unknown: both("7779;n", "FAIL"),
      commands: commands.map((body) => both(body, "FAIL")),
    }),
  })
  const { results } = decodeCollectorDraft("traced.json", JSON.stringify(asRun(batch)), manifest, sourceRevision).run
  const statuses = ids.map((id) => [id, results.find((row) => row.featureId === id)?.status])
  expect(statuses).toEqual(ids.map((id) => [id, id === ids[0] ? "supported" : "unsupported"]))
})

it("Piece 71: osc8 and osc52-read stay open when console trace reports OK; east-asian-ambiguous reads Windows OS locale (tag + 65001) without setting one", async () => {
  verifiedBatchFixture()
  const directory = mkdtempSync(join(tmpdir(), "terminfo-piece71-"))
  receiptDirectories.push(directory)
  const receipt = join(directory, "host-measured.json")
  writeFileSync(receipt, JSON.stringify({ ...hostedLaunchReceipt(), appLaunch: undefined }))
  process.env.TERMINFO_DISPOSABLE_RECEIPT = receipt
  vi.stubEnv("LC_ALL", "")
  vi.stubEnv("LC_CTYPE", "")
  vi.stubEnv("LANG", "")

  // 1. Trace OK on osc8 and osc52-read MUST stay open (never Yes).
  const both = (body: string, verdict: "OK" | "FAIL") => ({ body, bel: verdict, st: verdict })
  process.stdout.write = ((bytes: string) => {
    answerPosition(bytes)
    answerStatus(bytes)
    return true
  }) as typeof process.stdout.write
  const traceOkBatch = await runProbeBatch({
    ids: ["extensions.osc8", "extensions.osc52-read"],
    subject: { kind: "term", id: "conhost", os: "windows" },
    ownedTerminal: geometryOwner(measured(24, 80)),
    readParserTrace: async (commands) => ({
      known: { ...both("2;t", "OK"), effect: true },
      unknown: both("7779;n", "FAIL"),
      commands: commands.map((body) => both(body, "OK")),
    }),
  })
  const traceOkRun = decodeCollectorDraft("piece71-ok.json", JSON.stringify(asRun(traceOkBatch)), manifest, sourceRevision).run
  for (const id of ["extensions.osc8", "extensions.osc52-read"]) {
    expect(traceOkRun.results.find((row) => row.featureId === id)?.status).toBe("probe-todo")
  }

  // 2. east-asian-ambiguous Yes (width=1) and No (width=2) with read-only Windows OS locale (en-US + 65001),
  //    plus Open when code page != 65001 or locale is unreadable.
  const runAmbiguous = async (
    sampleWidth: number,
    readWindowsLocale: () => {
      readonly locale: string | null
      readonly languageTag: string | null
      readonly outputCodePage: number | null
      readonly reason?: string
    },
  ) => {
    let row = 1
    let col = 1
    process.stdout.write = ((bytes: string) => {
      if (bytes === "\x1b[2;1H") {
        row = 2
        col = 1
      } else if (bytes.startsWith("\x1b[1;1H")) {
        row = 1
        const after = bytes.slice("\x1b[1;1H".length)
        if (after === "A" || after === "\u00eb") col = 2
        else if (after === "●") col = 1 + sampleWidth
        else col = 1
      } else if (bytes === "A") {
        col += 1
      } else if (bytes === "\x1b[6n") {
        const reply = `\x1b[${row};${col}R`
        queueMicrotask(() => process.stdin.emit("data", Buffer.from(reply)))
      }
      answerStatus(bytes)
      return true
    }) as typeof process.stdout.write
    const batch = await runProbeBatch({
      ids: ["unicode.east-asian-ambiguous"],
      subject: { kind: "term", id: "conhost", os: "windows" },
      ownedTerminal: geometryOwner(measured(24, 80)),
      readWindowsLocale,
    })
    const decoded = decodeCollectorDraft(
      "piece71-ea.json",
      JSON.stringify(asRun(batch)),
      manifest,
      sourceRevision,
    ).run
    return {
      batch,
      row: decoded.results.find((r) => r.featureId === "unicode.east-asian-ambiguous"),
      obs: batch.observations.find((o) => o.featureId === "unicode.east-asian-ambiguous"),
    }
  }

  const yes = await runAmbiguous(1, () => ({ locale: "en-US.UTF-8", languageTag: "en-US", outputCodePage: 65001 }))
  expect(yes.row?.status).toBe("supported")
  expect(yes.obs?.note).toContain("languageTag=en-US")
  expect(yes.obs?.note).toContain("outputCodePage=65001")
  expect(yes.batch.assertions.find((a) => a.featureId === "unicode.east-asian-ambiguous")?.observed).toContain(
    '"outputCodePage":65001',
  )

  const no = await runAmbiguous(2, () => ({ locale: "en-US.UTF-8", languageTag: "en-US", outputCodePage: 65001 }))
  expect(no.row?.status).toBe("unsupported")
  expect(no.obs?.note).toContain("languageTag=en-US")
  expect(no.obs?.note).toContain("outputCodePage=65001")

  const cjk = await runAmbiguous(2, () => ({ locale: "ja-JP.UTF-8", languageTag: "ja-JP", outputCodePage: 65001 }))
  expect(cjk.row?.status).toBe("untestable")
  expect(cjk.row?.reason).toContain("CJK")

  const nonUtf8Cp = await runAmbiguous(1, () => ({
    locale: null,
    languageTag: "en-US",
    outputCodePage: 437,
    reason: "Windows console output code page is 437, not 65001 (UTF-8), for languageTag=en-US",
  }))
  expect(nonUtf8Cp.row?.status).toBe("probe-todo")
  expect(nonUtf8Cp.row?.reason).toContain("437")

  const unreadable = await runAmbiguous(1, () => ({
    locale: null,
    languageTag: null,
    outputCodePage: null,
    reason: "GetUserDefaultLocaleName failed with error 87",
  }))
  expect(unreadable.row?.status).toBe("probe-todo")
  expect(unreadable.row?.reason).toContain("GetUserDefaultLocaleName")
})

// #32573: direct callback cases cannot detect a collector that drops or exposes a foreign title reader.
it.each([false, true])("binds the title reader and its raw readings only to the owned run: %s", async (owned) => {
  vi.spyOn(terminalOwnership, "ownedTerminalVerifiedFor").mockReturnValue(owned)
  let title = "incoming App title"
  const readTitle = vi.fn(async () => title)
  process.stdout.write = ((bytes: string) => {
    const match = /^\x1b\]2;([^\x07]*)\x07$/.exec(bytes)
    if (match) title = match[1]!
    return true
  }) as typeof process.stdout.write
  const id = "extensions.osc2-title"
  const batch = await runProbeBatch({
    ids: [id],
    ownedTerminal: { ...geometryOwner(noGeometry), readTitle },
  })
  expect(batch.results.find((row) => row.featureId === id)?.status).toBe(owned ? "supported" : "probe-todo")
  expect(title).toBe("incoming App title")
  const trace = JSON.parse(batch.rawReplies[id]!) as { titleReads: unknown[] }
  if (owned) {
    expect(readTitle).toHaveBeenCalledTimes(7)
    expect(trace.titleReads).toHaveLength(7)
    expect(trace.titleReads[0]).toEqual({ title: "incoming App title" })
    expect(trace.titleReads.at(-1)).toEqual({ title: "incoming App title" })
  } else {
    expect(readTitle).not.toHaveBeenCalled()
    expect(trace.titleReads).toBeUndefined()
  }
})

// @failure A pixel run whose capture calibration was refused records a row that lost its own pixel reading as an
//   ordinary open result, which reopens an older decided cell; or the finalizer's diagnostic escapes its finally and
//   aborts the run; or a text-cells run, a run with no refusal, or a row decided another way is relabelled (34675).
// @level l1
// @consumer runProbeBatch -> buildProbeResult -> selected-results keep (selected-results.ts keptDecidedCell).
it.each([
  { runKind: "pixels", refusal: "calibration refused for the fixture", tagged: true },
  { runKind: "text-cells", refusal: "calibration refused for the fixture", tagged: false },
  { runKind: "pixels", refusal: undefined, tagged: false },
] as const)(
  "attributes a refused capture only where the row's own pixel reading was lost ($runKind, refusal $refusal)",
  async ({ runKind, refusal, tagged }) => {
    verifiedBatchFixture()
    vi.spyOn(process.stdout, "write").mockReturnValue(true)
    const ids = ["sgr.bold", "sgr.italic", "device.primary-da"]
    const definitions = ids.map((featureId) => ALL_PROBES.find((probe) => probe.id === featureId)!)
    const originals = definitions.map(({ term, termWrites, termNeedsGeometry }) => ({
      term,
      termWrites,
      termNeedsGeometry,
    }))
    try {
      for (const definition of definitions) {
        definition.termWrites = "query"
        delete definition.termNeedsGeometry
      }
      // A paint row decided by a status reply alone: the finalizer, after the callback catch, is where it is open.
      definitions[0]!.term = async () => ({
        pass: true,
        response: "status reply 1m",
        observation: { outcome: "supported", assertionType: "query_reply" },
        assertions: [{ assertionType: "query_reply", kind: "positive", expected: "SGR 1", observed: "1m" }],
      })
      // A callback arm whose own pixel reading is the missing one raises inside the callback.
      definitions[1]!.term = async (ctx) => {
        raiseRefusedCapture(ctx, "Italic needs rendered pixels")
        return {
          pass: false,
          response: "cursor 1;2",
          tests: [{ id: "criterion", status: "probe-todo", reason: "Italic pixels were not read" }],
        }
      }
      definitions[2]!.term = async () => ({
        pass: true,
        response: "1;2c",
        observation: { outcome: "supported", assertionType: "query_reply" },
        assertions: [{ assertionType: "query_reply", kind: "positive", expected: "DA1", observed: "1;2c" }],
      })
      const batch = await runProbeBatch({
        ids,
        subject: { kind: "term", id: "refused-capture-fixture", os: "linux" },
        ownedTerminal: geometryOwner(measured(24, 80)),
        captureKind: runKind,
        prepareCapture: async ({ source }) => {
          source.captureGeometryRefusal = refusal
        },
      })
      const row = (id: string) => batch.results.find((result) => result.featureId === id)!
      // The run went on: the row after both refused rows still ran and decided.
      expect(row("device.primary-da").status).toBe("supported")
      // The row's retained trace and its reference survive whatever the grade.
      for (const id of ["sgr.bold", "sgr.italic"]) {
        expect(JSON.parse(batch.rawReplies[id]!), id).toMatchObject({ writes: [], queries: [], events: [] })
        expect(row(id).rawReplyRef, id).toBe(id)
      }
      for (const id of ["sgr.bold", "sgr.italic"]) {
        expect(row(id).status, id).toBe("probe-todo")
        if (tagged) {
          expect(row(id).harnessOutcome, id).toBe("capture-refused")
          expect(batch.ungradedDiagnostics[id], id).toMatchObject({
            kind: "collector-error",
            name: "FrameUnavailable",
            message: expect.stringContaining(`this run refused capture geometry: ${refusal}`),
          })
        } else {
          expect(row(id).harnessOutcome, id).toBeUndefined()
          expect(batch.ungradedDiagnostics[id], id).toBeUndefined()
        }
      }
      if (!tagged) expect(row("sgr.italic").reason).toBe("Italic pixels were not read")
    } finally {
      definitions.forEach((definition, index) => Object.assign(definition, originals[index]))
    }
  },
)

// A DECRQSS style result is not a visual observation (#30590). The unrelated screenshot
// assertion exercises the same-run feature binding, not just global screenshot presence.
it.each([
  { id: "sgr.bold", outcome: "supported", evidence: "captured", kind: "term", expected: "supported" },
  { id: "sgr.bold", outcome: "unsupported", evidence: "captured", kind: "mux", expected: "unsupported" },
  { id: "sgr.bold", outcome: "supported", evidence: "assertion", kind: "term", expected: "probe-todo" },
  { id: "sgr.bold", outcome: "supported", evidence: "foreign-captured", kind: "term", expected: "probe-todo" },
  { id: "sgr.fg.truecolor", outcome: "unsupported", evidence: "none", kind: "mux", expected: "probe-todo" },
  { id: "sgr.bold", outcome: "supported", evidence: "none", kind: "lib", expected: "supported" },
] as const)("records $id/$outcome with $evidence visual evidence as $expected", async (testCase) => {
  const { id, outcome, evidence, expected, kind } = testCase
  verifiedBatchFixture()
  const definitions = ["device.primary-da", id].map((featureId) => ALL_PROBES.find((probe) => probe.id === featureId)!)
  const originals = definitions.map(({ term, termWrites, termNeedsGeometry }) => ({
    term,
    termWrites,
    termNeedsGeometry,
  }))
  const foreignRef = `sha256:${"b".repeat(64)}`
  try {
    for (const definition of definitions) {
      definition.termWrites = "query"
      delete definition.termNeedsGeometry
      definition.term = async (ctx) => {
        const measured = outcome === "unsupported" && definition.id === id ? "unsupported" : "supported"
        const captured =
          (definition.id === id && evidence === "captured") || (definition.id !== id && evidence === "foreign-captured")
            ? await ctx.capture!({ role: "target", label: "Measured fixture frame" })
            : undefined
        const assertionType =
          definition.id !== id || evidence === "assertion" || evidence === "captured" ? "screenshot" : "query_reply"
        return {
          pass: measured === "supported",
          response: "0;1",
          observation: {
            outcome: measured,
            assertionType,
            ...(captured ? { screenshotRef: captured.ref } : {}),
            ...(definition.id === id && evidence === "foreign-captured" ? { screenshotRef: foreignRef } : {}),
          },
          assertions: [
            {
              assertionType,
              kind: measured === "supported" ? "positive" : "negative",
              expected: "Measured callback criterion",
              observed: "0;1",
            },
          ],
        }
      }
    }
    const batch = await runProbeBatch({
      ids: definitions.map((probe) => probe.id),
      subject: {
        kind,
        id: "visual-style-fixture",
        os: "linux",
      },
      capture: async ({ role, label }) => ({
        frame: { role, label, capturedAt: Date.now(), ref: foreignRef },
        trace: {},
      }),
    })
    const row = batch.results.find((result) => result.featureId === id)!
    expect(row.status).toBe(expected)
    if (expected === "probe-todo") {
      // #33165 (@cto f2adcbf3): a status reply alone never decides a paint row and says so; a screenshot
      // assertion without this feature's own frame keeps the visual-not-observed reason.
      const statusReplyOnly = evidence === "foreign-captured" || evidence === "none"
      // 6253e6d36: the finalizer keeps the declared fixture context as a prefix; the grade reason ends the text.
      const gradeReason = statusReplyOnly
        ? "graded from a status reply only; this row is decided by what is painted"
        : "visual effect not observed in this run"
      expect(row.reason === gradeReason || row.reason?.endsWith(`; ${gradeReason}`), row.reason).toBe(true)
      expect(row.tests).toContainEqual(expect.objectContaining({ status: "probe-todo", reason: row.reason }))
      expect(batch.observations.find((observation) => observation.featureId === id)?.outcome).toBe(outcome)
    }
    expect(batch.results.find((result) => result.featureId === "device.primary-da")?.status).toBe("supported")
  } finally {
    definitions.forEach((definition, index) => Object.assign(definition, originals[index]))
  }
})

// @failure A completed outer-command read is dropped, the full draft subject is lost,
// or command evidence bypasses the existing same-probe screenshot requirement.
// Pixel control decisions belong to sgr-readback.test.ts; this exercises their collector handoff.
it.each([
  { forwarded: true, ownFrame: true, expected: "untestable" },
  { forwarded: false, ownFrame: true, expected: "unsupported" },
  { forwarded: true, ownFrame: false, expected: "probe-todo" },
  { forwarded: false, ownFrame: true, colour: "38:2:221:221:221", expected: "unsupported" },
  { forwarded: true, ownFrame: true, colour: "38:2:7:8:53", expected: "untestable" },
  { forwarded: false, ownFrame: true, colour: "38:2:7:8:53", omitHandled: true, expected: "probe-todo" },
  { forwarded: false, ownFrame: true, colour: "38;2;7;8;53", expected: "probe-todo" },
  { forwarded: false, ownFrame: true, colour: "38:2:7:8", expected: "probe-todo" },
  { forwarded: false, ownFrame: true, colour: "38:2:7:8:53;7", expected: "probe-todo" },
  { forwarded: false, ownFrame: true, colour: "38:2:7:8:256", expected: "probe-todo" },
  { forwarded: false, ownFrame: true, code: "8", colour: "38:2:221:221:221", expected: "probe-todo" },
  { forwarded: false, ownFrame: true, code: "53", colour: "38:2:7:8:53", expected: "probe-todo" },
  { forwarded: true, ownFrame: true, code: "53", colour: "38:2:7:8:53", expected: "untestable" },
  // #34529 Piece 131 (c): Herdr 0.9.5 repaints chrome with standalone colon-form extended colours (`48:5:5`,
  // `48:2:24:24:37`, `38:5:42`) and forwards SGR 4 (`handled: "4"`) rather than SGR 7. Standalone colon-form fg/bg
  // colours are skipped while semicolon/malformed/compound/58 extended-colour lines remain refused.
  { mux: "herdr", forwarded: false, ownFrame: true, code: "53", handled: "4", colour: "48:5:5", expected: "unsupported" },
  { mux: "herdr", forwarded: false, ownFrame: true, code: "53", handled: "4", colour: "48:2:24:24:37", expected: "unsupported" },
  { mux: "herdr", forwarded: false, ownFrame: true, code: "53", handled: "4", colour: "38:5:42", expected: "unsupported" },
  { mux: "herdr", forwarded: true, ownFrame: true, code: "53", handled: "4", colour: "48:5:5", expected: "untestable" },
  { mux: "herdr", forwarded: false, ownFrame: true, code: "53", handled: "4", colour: "48:5:256", expected: "probe-todo" },
  { mux: "herdr", forwarded: false, ownFrame: true, code: "53", handled: "4", colour: "48;5;5", expected: "probe-todo" },
  { mux: "herdr", forwarded: false, ownFrame: true, code: "53", handled: "4", colour: "48:5:5;53", expected: "probe-todo" },
  { mux: "herdr", forwarded: false, ownFrame: true, code: "53", handled: "4", colour: "58:5:5", expected: "probe-todo" },
] as const)("attributes mux pixel negatives at the existing finalise site (case %#)", async (scenario) => {
  verifiedBatchFixture()
  vi.spyOn(process.stdout, "write").mockReturnValue(true)
  const muxId = "mux" in scenario ? scenario.mux : "tmux"
  const muxVersion = muxId === "herdr" ? "0.9.5" : "3.8"
  const handledCode = "handled" in scenario ? scenario.handled : "7"
  const code = "code" in scenario ? scenario.code : "4:3"
  const id = code === "8" ? "sgr.hidden" : code === "53" ? "sgr.overline" : "sgr.underline.curly"
  const definition = ALL_PROBES.find((probe) => probe.id === id)!
  const original = {
    term: definition.term,
    termWrites: definition.termWrites,
    termNeedsGeometry: definition.termNeedsGeometry,
  }
  const directory = mkdtempSync(join(tmpdir(), "terminfo-disposable-receipts-"))
  receiptDirectories.push(directory)
  const capture = join(directory, "artifacts")
  mkdirSync(capture)
  const logPath = join(directory, "daemon.log")
  writeFileSync(logPath, "")
  const runId = "a".repeat(32)
  const target = "select_graphic_rendition 4:3\n"
  const handled = "select_graphic_rendition 7\n"
  const colour = "colour" in scenario ? `select_graphic_rendition ${scenario.colour}\n` : ""
  const native = readFileSync(new URL("../fixtures/kitty-mux-sgr.txt", import.meta.url), "utf8")
    .replace(target, colour + (scenario.forwarded ? target.replace("4:3", code) : ""))
    .replace(handled, "omitHandled" in scenario ? "" : `select_graphic_rendition ${handledCode}\n`)
  const writes = JSON.parse(readFileSync(new URL("../fixtures/kitty-mux-sgr.trace.json", import.meta.url), "utf8")) as {
    calls: Array<{ args: [string] }>
  }
  const processIdentity = { pid: process.pid, startTicks: "1", ttyRdev: 1 }
  const subject = {
    kind: "mux" as const,
    id: muxId,
    version: muxVersion,
    os: "linux",
    osVersion: null,
    outerTerminal: "kitty",
    mux: muxId,
    config: null,
    permissions: null,
  }
  const draft = initializeRunDraft({
    runId,
    sourceRevision,
    manifest,
    source: { kind: "live" },
    intendedSubject: { kind: "mux", id: muxId },
  })
  draft.subject = subject
  const frameRef = `sha256:${"a".repeat(64)}`
  try {
    vi.stubEnv("TERMINFO_RUN_ID", runId)
    vi.stubEnv("TERMINFO_MUX_KIND", muxId)
    vi.stubEnv("TERMINFO_TARGET_ID", "kitty")
    vi.stubEnv("TERMINFO_TARGET_VERSION", muxId === "herdr" ? "0.51.1" : "0.49.2")
    vi.stubEnv("TERMINFO_CAPTURE_DIRECTORY", capture)
    definition.termWrites = "query"
    delete definition.termNeedsGeometry
    definition.term = async (ctx) => {
      for (const call of writes.calls) {
        ctx.write(call.args[0].replace("[4:3m", "[" + code + "m").replace("[7m", "[" + handledCode + "m"))
      }
      appendFileSync(logPath, native)
      const frames = [
        await ctx.capture!({ role: "control", label: "Prequalified plain sample" }),
        await ctx.capture!({ role: "target", label: "Prequalified pixel negative" }),
      ]
      return {
        pass: false,
        criterionBranch: "sgr-attribute-same-run",
        tests: [{ id: "attribute", status: "unsupported", assertionRefs: [0] }],
        observation: {
          outcome: "unsupported",
          assertionType: "screenshot",
          frames,
          screenshotRef: scenario.ownFrame ? frameRef : `sha256:${"b".repeat(64)}`,
        },
        assertions: [
          {
            assertionType: "screenshot",
            kind: "negative",
            expected: "Same-run SGR pixel controls",
            observed: `Controlled plain and target samples: ${frameRef}`,
          },
        ],
      }
    }
    const batch = await runProbeBatch({
      ids: [id],
      draft,
      subject: { kind: "mux", id: muxId, os: "linux" },
      ownedTerminal: {
        ...geometryOwner(measured(24, 80)),
        muxAttachmentProof: {
          platform: "linux",
          mux: muxId,
          launchRunId: runId,
          captureRunId: runId,
          bootId: "fixture",
          receiptSha256: "a".repeat(64),
          preflightCollector: processIdentity,
          outerShell: processIdentity,
          outerTerminal: processIdentity,
          collector: processIdentity,
          attachedClient: processIdentity,
          chain: [],
          executable: { path: `/fixture/${muxId}`, sha256: "a".repeat(64), version: muxVersion },
          config: { path: "/fixture/mux-empty.conf", sha256: "a".repeat(64) },
          socketPath: `/fixture/${muxId}.sock`,
          session: "fixture",
        },
      },
      capture: async ({ role, label }) => ({ frame: { ref: frameRef, role, label, capturedAt: 1 }, trace: {} }),
    })
    const result = batch.results.find((row) => row.featureId === id)!
    expect(result.status).toBe(scenario.expected)
    if (scenario.expected === "untestable") {
      expect(result.reason).toMatch(/passed.*outer terminal kitty/i)
      expect(batch.notTested.find((item) => item.featureId === id)).toMatchObject({
        reason: "no-semantic-observable",
        noObservable: expect.stringMatching(/passed.*outer terminal kitty/i),
        rawReplyRef: `${id}.outerCommands`,
      })
    } else {
      expect(batch.notTested.find((item) => item.featureId === id)).toBeUndefined()
    }
    if (scenario.expected === "unsupported") expect(result.reason).toMatch(new RegExp(`${muxId}.*did not forward`, "i"))
    if ("code" in scenario && !scenario.forwarded && muxId === "tmux") {
      expect(result.reason).toContain("Kitty's terminal entry")
      expect(result.tests.find((test) => test.id === "attribute")?.reason).toBe(result.reason)
    } else if (scenario.expected === "probe-todo" && scenario.ownFrame) {
      expect(result.reason).toContain(
        "omitHandled" in scenario ? "handled control was not forwarded" : "Extended-colour",
      )
    }
    if (scenario.expected !== "probe-todo" || ("code" in scenario && muxId === "tmux")) {
      expect(JSON.parse(batch.rawReplies[`${id}.outerCommands`]!)).toMatchObject({
        status: "measured",
        targetSent: scenario.forwarded,
        detail: { appended: native },
      })
      const retained = { ...asRun(batch), subject, intendedSubject: { kind: "mux", id: muxId } }
      const decoded = decodeCollectorDraft(
        "mux-sgr-command.json",
        JSON.stringify(retained),
        manifest,
        sourceRevision,
      ).run
      expect(decoded.results.find((row) => row.featureId === id)?.status).toBe(scenario.expected)
      if (scenario.expected === "untestable") {
        expect(decoded.results.find((row) => row.featureId === id)).toMatchObject({
          status: "untestable",
          reason: expect.stringMatching(/passed.*outer terminal kitty/i),
          rawReplyRef: `${id}.outerCommands`,
          tests: [
            expect.objectContaining({
              id: "declared-untestable",
              status: "untestable",
              rawReplyRef: `${id}.outerCommands`,
            }),
          ],
        })
      }
    }
  } finally {
    Object.assign(definition, original)
    vi.unstubAllEnvs()
  }
})

const receiptDirectories: string[] = []
const originalDisposableReceipt = process.env.TERMINFO_DISPOSABLE_RECEIPT

/** The host-authored half the collector can read: /out/host-measured.json plus the envelope. */
function hostedLaunchReceipt() {
  const sample = (seed: string) => ({
    machineIdSha256: createHash("sha256").update(`${seed}-machine`).digest("hex"),
    productUuidSha256: createHash("sha256").update(`${seed}-uuid`).digest("hex"),
    bootIdSha256: createHash("sha256").update(`${seed}-boot`).digest("hex"),
  })
  return {
    schemaVersion: 1,
    kind: "github-hosted-runner",
    runId: "c".repeat(32),
    collectedAt: "2026-10-08T22:00:00Z",
    job: {
      repository: "beorn/terminfo.dev",
      workflow: "macos-measurement.yml",
      workflowRef: "beorn/terminfo.dev/.github/workflows/macos-measurement.yml@refs/heads/main",
      githubRunId: "1",
      githubRunAttempt: "1",
      job: "measure",
      jobId: "2",
    },
    runner: {
      environment: "github-hosted",
      name: "GitHub Actions 1",
      os: "macOS",
      arch: "ARM64",
      imageOS: "macos26",
      imageVersion: "20261001.1",
      trackingId: "a".repeat(32),
    },
    vm: { identityAtJobStart: sample("job"), identityAtCollection: sample("job") },
    appLaunch: {
      bundlePath: "/Applications/iTerm.app",
      cfBundleShortVersionString: "3.6.11",
      cfBundleVersion: "3.6.11",
      executablePath: "/Applications/iTerm.app/Contents/MacOS/iTerm2",
      executableSha256: createHash("sha256").update("fixture-iterm2-executable").digest("hex"),
      sourceArtifact: {
        path: "/Library/Caches/Homebrew/downloads/iterm2--3.6.11.zip",
        sha256: createHash("sha256").update("fixture-iterm2-installer").digest("hex"),
      },
    },
  }
}

function validContainerReceipt() {
  return {
    schemaVersion: 1,
    kind: "linux-xvfb-container",
    runId: "b".repeat(32),
    collectedAt: "2026-10-06T22:00:00Z",
    runtime: {
      imageId: "sha256:3f263739c9bebf6e015166eb0aa9c62dd37baf47384391d87875158eeae0bc8d",
      imageTarSha256: "22ab7b15460795eb0c774b68f0d8c5f853d87597bacbffdd809e0fcac9130333",
      arch: "amd64",
      nixLockRevision: "f2e16882cd75b5180bf14f77740fcb8643b35c10",
      sourceRevision: "d".repeat(40),
      sourceTreeStatus: "clean",
      rootRevision: "e".repeat(40),
      suiteHash: "f".repeat(12),
    },
    runnerArtifact: {
      frozenRunnerSha256: "d0a6b28177cce4be5dc241fe53adc636cbfba8a60e9362b38e5ccf3c5074d4c6",
      buildReceiptSha256: "63648108c641030f0d0cc0ee7ba92d27cb4627dc1da5ba953f0bd632f4de2044",
    },
    declaredTarget: { kind: "app", id: "kitty", version: "0.49.2", os: "linux" },
    preset: "current",
    clipboardProfile: "default",
  }
}

// 27832 amendment 1: a mutating probe needs a verified disposable-ownership receipt, the collector
// tests it once before the first write, and the run records the kind and the digest.
it("refuses a mutating reset probe with no disposable receipt and writes nothing", async () => {
  verifiedBatchFixture()
  const writes: string[] = []
  process.stdout.write = ((text: string) => {
    writes.push(text)
    return true
  }) as typeof process.stdout.write
  const batch = await runProbeBatch({
    ids: ["extensions.osc110-reset-fg"],
    subject: { kind: "term", id: "kitty", os: "linux" },
  })
  expect(writes).toEqual([])
  expect(JSON.parse(batch.rawReplies["collector.disposableOwnership"]!)).toEqual({ kind: "shared" })
  expect(batch.results.filter((result) => ["extensions.osc110-reset-fg"].includes(result.featureId))).toMatchObject([
    { status: "probe-todo", featureId: "extensions.osc110-reset-fg" },
  ])
  expect(batch.assertions).toEqual([])
  expect(JSON.parse(batch.rawReplies["extensions.osc110-reset-fg"]!)).toEqual({ writes: [], queries: [], events: [] })
})

it("a declared receipt that cannot be verified is loud before any byte, never a silent shared default", async () => {
  verifiedBatchFixture()
  const directory = mkdtempSync(join(tmpdir(), "terminfo-disposable-receipts-"))
  receiptDirectories.push(directory)
  const path = join(directory, "host-measured.json")
  writeFileSync(path, JSON.stringify({ ...validContainerReceipt(), kind: "a-person-s-laptop" }))
  process.env.TERMINFO_DISPOSABLE_RECEIPT = path
  const writes: string[] = []
  process.stdout.write = ((text: string) => {
    writes.push(text)
    return true
  }) as typeof process.stdout.write
  await expect(
    runProbeBatch({ ids: ["extensions.osc110-reset-fg"], subject: { kind: "term", id: "kitty", os: "linux" } }),
  ).rejects.toThrow(/unknown kind/)
  expect(writes).toEqual([])
})

it("a verified disposable receipt runs the reset exchange and records its kind and digest", async () => {
  verifiedBatchFixture()
  const directory = mkdtempSync(join(tmpdir(), "terminfo-disposable-receipts-"))
  receiptDirectories.push(directory)
  const bytes = JSON.stringify(validContainerReceipt())
  const path = join(directory, "host-measured.json")
  writeFileSync(path, bytes)
  process.env.TERMINFO_DISPOSABLE_RECEIPT = path
  // An app that answers the color questions. The measured size is for the pictures of one that doesn't.
  const replies = [
    "\x1b]11;rgb:0000/0000/0000\x07\x1b[?62;c",
    "\x1b]11;rgb:aa/bb/cc\x07\x1b[?62;c",
    "\x1b]11;rgb:0000/0000/0000\x07\x1b[?62;c",
  ]
  let read = 0
  const writes: string[] = []
  process.stdout.write = ((text: string) => {
    writes.push(text)
    if (text === "\x1b]11;?\x07\x1b[c") process.stdin.emit("data", Buffer.from(replies[read++] ?? ""))
    return true
  }) as typeof process.stdout.write
  const batch = await runProbeBatch({
    ids: ["extensions.osc111-reset-bg"],
    subject: { kind: "term", id: "kitty", os: "linux" },
    ownedTerminal: geometryOwner(measured(24, 80)),
  })
  expect(batch.observations).toMatchObject([
    { featureId: "extensions.osc111-reset-bg", outcome: "supported", assertionType: "query_reply" },
  ])
  expect(writes).toEqual([
    "\x1b]11;?\x07\x1b[c",
    "\x1b]11;rgb:aa/bb/cc\x07",
    "\x1b]11;?\x07\x1b[c",
    "\x1b]111\x07",
    "\x1b]11;?\x07\x1b[c",
  ])
  const recorded = JSON.parse(batch.rawReplies["collector.disposableOwnership"]!) as {
    kind: string
    runId: string
    receiptSha256: string
    declaredTarget: { kind: string; id: string; os: string }
    identity: Record<string, string>
  }
  expect(recorded).toMatchObject({ kind: "linux-xvfb-container", runId: "b".repeat(32) })
  expect(recorded.receiptSha256).toBe(createHash("sha256").update(bytes).digest("hex"))
  // 27874 part 3: the identity the receipt names is recorded with the run, not only a digest of
  // bytes a reader on main cannot open.
  expect(recorded.declaredTarget).toEqual({ kind: "app", id: "kitty", os: "linux" })
  expect(recorded.identity).toEqual({
    imageId: "sha256:3f263739c9bebf6e015166eb0aa9c62dd37baf47384391d87875158eeae0bc8d",
    imageTarSha256: "22ab7b15460795eb0c774b68f0d8c5f853d87597bacbffdd809e0fcac9130333",
    arch: "amd64",
    nixLockRevision: "f2e16882cd75b5180bf14f77740fcb8643b35c10",
    frozenRunnerSha256: "d0a6b28177cce4be5dc241fe53adc636cbfba8a60e9362b38e5ccf3c5074d4c6",
    buildReceiptSha256: "63648108c641030f0d0cc0ee7ba92d27cb4627dc1da5ba953f0bd632f4de2044",
  })
})

// 28216: the apparatus measures the launch receipt and the collector only CARRIES it, so the block
// reaches origin.appLaunch with nothing rebuilt, added or edited on the measured side.
it.each([false, true])(
  "copies the apparatus-measured launch block and names only absent invocation (argv=%s)",
  async (withArgv) => {
    const directory = mkdtempSync(join(tmpdir(), "terminfo-disposable-receipts-"))
    receiptDirectories.push(directory)
    const receipt = hostedLaunchReceipt()
    receipt.appLaunch = {
      ...receipt.appLaunch,
      ...(withArgv ? { argv: ["/invoked/iterm", "--token=[redacted]"] } : {}),
    }
    const path = join(directory, "host-measured.json")
    writeFileSync(path, JSON.stringify(receipt))
    process.env.TERMINFO_DISPOSABLE_RECEIPT = path
    process.stdout.write = (() => true) as typeof process.stdout.write
    const batch = await runProbeBatch({ ids: [], subject: { kind: "term", id: "iterm2", os: "macos" } })
    expect(batch.appLaunch).toEqual(receipt.appLaunch)
    if (withArgv) expect(batch.rawReplies["collector.appLaunchTrace"]).toBeUndefined()
    else {
      const trace = JSON.parse(batch.rawReplies["collector.appLaunchTrace"]!) as { argvAbsentReason: string }
      expect(trace.argvAbsentReason).toMatch(/iterm2.*wrapper/i)
    }
  },
)

it("names the absent app receipt on a hosted Linux collection", async () => {
  const directory = mkdtempSync(join(tmpdir(), "terminfo-disposable-receipts-"))
  receiptDirectories.push(directory)
  const { appLaunch: omitted, ...receipt } = hostedLaunchReceipt()
  void omitted
  receipt.runner.os = "Linux"
  const path = join(directory, "host-measured.json")
  writeFileSync(path, JSON.stringify(receipt))
  process.env.TERMINFO_DISPOSABLE_RECEIPT = path
  process.stdout.write = (() => true) as typeof process.stdout.write
  const batch = await runProbeBatch({ ids: [], subject: { kind: "term", id: "xterm", os: "linux" } })
  expect(batch.appLaunch).toBeUndefined()
  const trace = JSON.parse(batch.rawReplies["collector.appLaunchTrace"]!) as { argvAbsentReason: string }
  expect(trace.argvAbsentReason).toMatch(/no app launch receipt/)
})

it("authorizes write probes and records receipt kind and digest when disposable-only receipt is presented", async () => {
  verifiedBatchFixture()
  const directory = mkdtempSync(join(tmpdir(), "terminfo-disposable-receipts-"))
  receiptDirectories.push(directory)
  const bytes = JSON.stringify(validContainerReceipt())
  const path = join(directory, "host-measured.json")
  writeFileSync(path, bytes)
  process.env.TERMINFO_DISPOSABLE_RECEIPT = path
  // An app that answers the color questions. The measured size is for the pictures of one that doesn't.
  const replies = [
    "\x1b]11;rgb:0000/0000/0000\x07\x1b[?62;c",
    "\x1b]11;rgb:aa/bb/cc\x07\x1b[?62;c",
    "\x1b]11;rgb:0000/0000/0000\x07\x1b[?62;c",
  ]
  let read = 0
  const writes: string[] = []
  process.stdout.write = ((text: string) => {
    writes.push(text)
    if (text === "\x1b]11;?\x07\x1b[c") process.stdin.emit("data", Buffer.from(replies[read++] ?? ""))
    return true
  }) as typeof process.stdout.write
  const batch = await runProbeBatch({
    ids: ["extensions.osc111-reset-bg"],
    subject: { kind: "term", id: "kitty", os: "linux" },
    ownedTerminal: geometryOwner(measured(24, 80)),
  })
  expect(batch.observations).toMatchObject([
    { featureId: "extensions.osc111-reset-bg", outcome: "supported", assertionType: "query_reply" },
  ])
  expect(writes).toEqual([
    "\x1b]11;?\x07\x1b[c",
    "\x1b]11;rgb:aa/bb/cc\x07",
    "\x1b]11;?\x07\x1b[c",
    "\x1b]111\x07",
    "\x1b]11;?\x07\x1b[c",
  ])
  const recorded = JSON.parse(batch.rawReplies["collector.disposableOwnership"]!) as {
    kind: string
    runId: string
    receiptSha256: string
    declaredTarget: { kind: string; id: string; os: string }
    identity: Record<string, string>
  }
  expect(recorded).toMatchObject({ kind: "linux-xvfb-container", runId: "b".repeat(32) })
  expect(recorded.receiptSha256).toBe(createHash("sha256").update(bytes).digest("hex"))
  // 27874 part 3: the identity the receipt names is recorded with the run, not only a digest of
  // bytes a reader on main cannot open.
  expect(recorded.declaredTarget).toEqual({ kind: "app", id: "kitty", os: "linux" })
  expect(recorded.identity).toEqual({
    imageId: "sha256:3f263739c9bebf6e015166eb0aa9c62dd37baf47384391d87875158eeae0bc8d",
    imageTarSha256: "22ab7b15460795eb0c774b68f0d8c5f853d87597bacbffdd809e0fcac9130333",
    arch: "amd64",
    nixLockRevision: "f2e16882cd75b5180bf14f77740fcb8643b35c10",
    frozenRunnerSha256: "d0a6b28177cce4be5dc241fe53adc636cbfba8a60e9362b38e5ccf3c5074d4c6",
    buildReceiptSha256: "63648108c641030f0d0cc0ee7ba92d27cb4627dc1da5ba953f0bd632f4de2044",
  })
})

it("gives the named geometry error for a geometry probe on disposable-only terminal", async () => {
  const directory = mkdtempSync(join(tmpdir(), "terminfo-disposable-receipts-"))
  receiptDirectories.push(directory)
  const bytes = JSON.stringify(validContainerReceipt())
  const path = join(directory, "host-measured.json")
  writeFileSync(path, bytes)
  process.env.TERMINFO_DISPOSABLE_RECEIPT = path

  const writes: string[] = []
  process.stdout.write = ((text: string) => {
    writes.push(text)
    return true
  }) as typeof process.stdout.write
  const batch = await runProbeBatch({ ids: ["cursor.shape"], subject: { kind: "term", id: "kitty", os: "linux" } })
  expect(writes).toEqual([])
  expect(batch.results.filter((result) => ["cursor.shape"].includes(result.featureId))).toMatchObject([
    { status: "probe-todo", featureId: "cursor.shape", reason: "No verified owned terminal for geometry read" },
  ])
})

const measured = (
  rows: number,
  cols: number,
  source: typeof linuxGeometrySource | typeof darwinGeometrySource = linuxGeometrySource,
) => ({
  status: "measured" as const,
  at: "2026-09-28T00:00:00.000Z",
  source,
  rows,
  cols,
  stdout: `${rows} ${cols}\n`,
  stderr: "",
})

function geometryOwner(
  geometryAtGrant: typeof noGeometry | ReturnType<typeof measured>,
  readGeometry: () => Promise<typeof noGeometry | ReturnType<typeof measured>> = async () => geometryAtGrant,
) {
  return {
    geometrySource: geometryAtGrant.source,
    geometryAtGrant,
    summary: "{}",
    readGeometry,
    dispose: async () => {},
  }
}

// Linux viewport output hold reads only through a qualified held-viewport reader (4e2c57e4d replaced the in-run
// wheel displacement calibration, #37289). Kitty on Linux has none, so the probe answers todo before any input or
// capture, even with both wired.
it("leaves Linux viewport output hold todo, with no input or capture, when the App has no qualified viewport reader", async () => {
  verifiedBatchFixture()
  const directory = mkdtempSync(join(tmpdir(), "terminfo-disposable-receipts-"))
  receiptDirectories.push(directory)
  const receiptPath = join(directory, "host-measured.json")
  writeFileSync(receiptPath, JSON.stringify(validContainerReceipt()))
  process.env.TERMINFO_DISPOSABLE_RECEIPT = receiptPath
  process.stdout.write = ((text: string) => {
    if (text.includes("\x1b[6n")) queueMicrotask(() => process.stdin.emit("data", Buffer.from("\x1b[1;1R")))
    return true
  }) as typeof process.stdout.write
  const injectKey = vi.fn(async () => {})
  const injectClick = vi.fn(async () => {})
  const capture = vi.fn(async ({ role, label }: { role: "control" | "target"; label: string }) => ({
    frame: { role, label, capturedAt: 1, ref: `sha256:${"a".repeat(64)}`, pixelsDigest: "unchanged-surface" },
    trace: {},
  }))
  const id = "scrollback.viewport-hold-output"
  const batch = await runProbeBatch({
    ids: [id],
    subject: { kind: "term", id: "kitty", os: "linux" },
    ownedTerminal: geometryOwner(measured(8, 30)),
    input: { injectKey, injectClick },
    capture,
  })
  expect(batch.results.find((result) => result.featureId === id)).toMatchObject({
    status: "probe-todo",
    reason: "viewport output hold has no qualified owned viewport reader",
  })
  expect(capture).not.toHaveBeenCalled()
  expect(injectKey).not.toHaveBeenCalled()
  expect(injectClick).not.toHaveBeenCalled()
  expect(batch.observations).toEqual([])
  expect(batch.assertions).toEqual([])
})

it("declines a declared callback with missing or conflicting owned geometry before any feature bytes", async () => {
  verifiedBatchFixture()
  const definition = ALL_PROBES.find((item) => item.id === "reset.ris")!
  expect(definition.termNeedsGeometry).toBe(true)
  const writes: string[] = []
  process.stdout.write = ((text: string) => {
    writes.push(text)
    return true
  }) as typeof process.stdout.write
  const missing = await runProbeBatch({
    ids: ["reset.ris"],
    ownedTerminal: geometryOwner(noGeometry, async () => measured(24, 61)),
  })
  // 34675 (@cto go-r2-1341): the gate's refusing arm is tagged as an unfinished harness reading.
  expect(missing.results.find((result) => result.featureId === "reset.ris")).toMatchObject({
    status: "probe-todo",
    harnessOutcome: "geometry-refused",
  })
  expect(
    decodeCollectorDraft(
      "missing-geometry.json",
      JSON.stringify(asRun(missing)),
      manifest,
      sourceRevision,
    ).run.results.find((result) => result.featureId === "reset.ris"),
  ).toMatchObject({ status: "probe-todo" })
  expect(JSON.parse(missing.rawReplies["reset.ris"]!)).toEqual({ writes: [], queries: [], events: [] })
  expect(writes).toEqual([])
  const conflict = await runProbeBatch({
    ids: ["reset.ris"],
    ownedTerminal: geometryOwner(measured(24, 61, darwinGeometrySource), async () =>
      measured(24, 61, darwinGeometrySource),
    ),
    geometryCorroboration: {
      status: "conflict",
      rows: 25,
      cols: 61,
      query: {
        sequence: "\x1b[18t",
        outbound: "\x1b[18t\x1b[c",
        reason: "reply",
        raw: "\x1b[8;25;61t",
        rawBase64: Buffer.from("\x1b[8;25;61t").toString("base64"),
      },
    },
  })
  expect(conflict.results.find((result) => result.featureId === "reset.ris")).toMatchObject({
    status: "probe-invalid",
    harnessOutcome: "geometry-refused",
  })
  expect(writes).toEqual([])
  expect(JSON.parse(conflict.rawReplies["collector.geometry"]!)).toMatchObject({
    source: darwinGeometrySource,
    bindingReceiptRef: "collector.terminalOwnership",
    grant: { source: darwinGeometrySource },
    corroboration: {
      query: { sequence: "\x1b[18t", outbound: "\x1b[18t\x1b[c", reason: "reply" },
    },
    checks: [{ featureId: "reset.ris", diagnostic: expect.stringContaining("conflicts") }],
  })
})

// @failure RIS leaves the next callback using a prior origin, refusal, or overwritten calibration evidence.
// Initial/finish tests never reset between rows; use the real runner and its existing source observer.
// @level l1
// @consumer runProbeBatch -> next native callback and retained calibration traces.
it.each([
  { name: "RIS renews geometry", sequence: "\x1bc", initialRefusal: false, renewalRefusal: false },
  {
    name: "RIS renewal refuses without stale geometry",
    sequence: "\x1bc",
    initialRefusal: false,
    renewalRefusal: true,
  },
  { name: "RIS renews after an initial refusal", sequence: "\x1bc", initialRefusal: true, renewalRefusal: false },
  // #30932 S1: a renewal at equal dimensions is still a second installation, which only its id tells apart.
  {
    name: "RIS renews at equal dimensions",
    sequence: "\x1bc",
    initialRefusal: false,
    renewalRefusal: false,
    sameSize: true,
  },
  {
    name: "DECSTR preserves the existing calibration",
    sequence: "\x1b[!p",
    initialRefusal: false,
    renewalRefusal: false,
  },
])("capture lifetime: $name", async ({ sequence, initialRefusal, renewalRefusal, sameSize }) => {
  verifiedBatchFixture()
  const ids = ["reset.ris", "reset.decaln"]
  const definitions = ids.map((id) => ALL_PROBES.find((item) => item.id === id)!)
  const originals = definitions.map(({ term, termNeedsGeometry, termWrites }) => ({
    term,
    termNeedsGeometry,
    termWrites,
  }))
  const initial = {
    geometry: { cellWidth: 8, cellHeight: 16, textWidth: 640, textHeight: 384 },
    source: "measured by complete raster calibration" as const,
  }
  const renewed = sameSize
    ? { ...initial, geometry: { ...initial.geometry } }
    : { ...initial, geometry: { ...initial.geometry, cellWidth: 10, textWidth: 800 } }
  const order: string[] = []
  const observedWrites: string[] = []
  const handedSources: TermProbeSource[] = []
  const preparedRows: Array<string | undefined> = []
  const resets = sequence === "\x1bc"
  let preparations = 0
  process.stdout.write = (() => true) as typeof process.stdout.write
  try {
    for (const [index, definition] of definitions.entries()) {
      delete definition.termNeedsGeometry
      definition.termWrites = "query"
      definition.term = async (source) => {
        order.push(`callback:${index}`)
        handedSources.push(source)
        if (index === 0) source.write(sequence)
        return {
          pass: false,
          tests: [
            { id: "criterion", status: "probe-todo", reason: "Lifecycle fixture does not measure terminal support" },
          ],
        }
      }
    }
    const batch = await runProbeBatch({
      ids,
      ownedTerminal: geometryOwner(measured(24, 80)),
      onWrite: (text) => observedWrites.push(text),
      prepareCapture: async ({ source, featureId, recordCapture, row }) => {
        preparations++
        preparedRows.push(row)
        order.push(`prepare:${preparations}`)
        expect(source.captureGeometry).toBeUndefined()
        expect(source.captureGeometryRefusal).toBeUndefined()
        source.write(`calibration:${preparations}`)
        recordCapture({
          frame: {
            role: "control",
            ref: `sha256:${String(preparations).repeat(64)}`,
            capturedAt: preparations,
            label: "calibration witness",
          },
          trace: { captureCommand: "fixture-capture" },
        })
        expect(featureId).toBe(
          preparations === 1 ? "collector.captureCalibration" : "collector.captureCalibration.renewal.1",
        )
        if (preparations === 1 ? initialRefusal : renewalRefusal) {
          throw Object.assign(new Error(preparations === 1 ? "initial refused" : "renewal refused"), {
            name: "CaptureCalibrationRefused",
          })
        }
        source.captureGeometry = preparations === 1 ? initial : renewed
      },
      finishCapture: async ({ featureId, recordCapture }) => {
        order.push("finish")
        expect(featureId).toBe("collector.textQualification")
        recordCapture({
          frame: { role: "control", ref: `sha256:${"f".repeat(64)}`, capturedAt: 3, label: "finish witness" },
          trace: { captureCommand: "fixture-finish" },
        })
      },
    })
    // #30932 AC3: each probe runs once live (record) and once offline (replay), so handedSources has 2 entries per row.
    expect(handedSources[2]?.captureGeometry).toEqual(resets ? (renewalRefusal ? undefined : renewed) : initial)
    expect(handedSources[2]?.captureGeometryRefusal).toBe(resets && renewalRefusal ? "renewal refused" : undefined)
    expect(order).toEqual(
      resets
        ? ["prepare:1", "callback:0", "callback:0", "prepare:2", "callback:1", "callback:1", "finish"]
        : ["prepare:1", "callback:0", "callback:0", "callback:1", "callback:1", "finish"],
    )
    // 34306 AC1: the recursion that renews is the later ROW's read, so the preparation must name
    // that row. Without it the published fact can only name the pass number, never the row.
    expect(preparedRows).toEqual(resets ? [undefined, ids[1]] : [undefined])
    expect(observedWrites.filter((text) => text === sequence)).toEqual([sequence])
    expect(handedSources[0]?.captureGeometry).toEqual(initialRefusal ? undefined : initial)
    expect(handedSources[0]?.captureGeometryRefusal).toBe(initialRefusal ? "initial refused" : undefined)
    expect(JSON.parse(batch.rawReplies["collector.captureCalibration.trace"]!)).toMatchObject({
      writes: ["calibration:1"],
      ...(initialRefusal ? { refusal: "initial refused" } : {}),
      captures: [{ frame: { ref: `sha256:${"1".repeat(64)}` } }],
    })
    if (resets) {
      expect(JSON.parse(batch.rawReplies["collector.captureCalibration.renewal.1.trace"]!)).toMatchObject({
        writes: ["calibration:2"],
        ...(renewalRefusal ? { refusal: "renewal refused" } : {}),
        captures: [{ frame: { ref: `sha256:${"2".repeat(64)}` } }],
      })
    } else expect(batch.rawReplies["collector.captureCalibration.renewal.1.trace"]).toBeUndefined()
    // #30932 S1: each row names the installation it was handed. The earlier row keeps the first
    // one after a later renewal, and a refusal is carried as the refusal, never as stale geometry.
    const header = { format: "terminfo.capture-binding", version: 1 }
    const bindingFor = (
      calibrationId: string,
      rowIndex: number,
      refusal: string | undefined,
      geometry: typeof initial,
    ) =>
      refusal === undefined
        ? { ...header, calibrationId, rowIndex, outcome: "installed", captureGeometry: geometry }
        : { ...header, calibrationId, rowIndex, outcome: "refused", refusal }
    const initialRefused = initialRefusal ? "initial refused" : undefined
    expect(JSON.parse(batch.rawReplies[ids[0] + ".captureBinding"]!)).toEqual(
      bindingFor("collector.captureCalibration", 0, initialRefused, initial),
    )
    expect(JSON.parse(batch.rawReplies[ids[1] + ".captureBinding"]!)).toEqual(
      resets
        ? bindingFor(
            "collector.captureCalibration.renewal.1",
            1,
            renewalRefusal ? "renewal refused" : undefined,
            renewed,
          )
        : bindingFor("collector.captureCalibration", 1, initialRefused, initial),
    )
    // The reader resolves each association to the NAMED installation's own record (#30932 S1 review):
    // its preparing row, its run position and what it handed. Both rows read back as recorded.
    const rawReplies: Record<string, string> = { ...batch.rawReplies }
    for (const id of ids) {
      expect(readCaptureBinding(rawReplies, id)).toEqual(JSON.parse(rawReplies[id + ".captureBinding"]!))
    }
    if (resets) {
      // A recorded but wrong reference fails at equal dimensions too, whether only the id is wrong or
      // the rows' whole associations are swapped.
      const withBinding = (id: string, binding: Record<string, unknown>) => ({
        ...rawReplies,
        [id + ".captureBinding"]: JSON.stringify(binding),
      })
      const stored = (id: string) => JSON.parse(rawReplies[id + ".captureBinding"]!) as Record<string, unknown>
      const renewal = "collector.captureCalibration.renewal.1"
      expect(() =>
        readCaptureBinding(withBinding(ids[0]!, { ...stored(ids[0]!), calibrationId: renewal }), ids[0]!),
      ).toThrow(`replay-incomplete: capture binding names ${renewal}, installed at row ${ids[1]}, after this row ran`)
      expect(() =>
        readCaptureBinding(
          withBinding(ids[1]!, { ...stored(ids[1]!), calibrationId: "collector.captureCalibration" }),
          ids[1]!,
        ),
      ).toThrow(`but ${renewal} was installed at row ${ids[1]}, before this row ran (${ids[1]})`)
      expect(() => readCaptureBinding(withBinding(ids[0]!, stored(ids[1]!)), ids[0]!)).toThrow(
        `capture binding names ${renewal}, but this row prepared collector.captureCalibration (${ids[0]})`,
      )
      expect(() => readCaptureBinding(withBinding(ids[1]!, stored(ids[0]!)), ids[1]!)).toThrow(
        `capture binding names collector.captureCalibration, but this row prepared ${renewal} (${ids[1]})`,
      )
    }
    expect(JSON.parse(batch.rawReplies["collector.textQualification.trace"]!)).toMatchObject({
      captures: [{ frame: { ref: `sha256:${"f".repeat(64)}` } }],
    })
  } finally {
    definitions.forEach((definition, index) => Object.assign(definition, originals[index]))
  }
})

/** The calibration trace as a retention assertion reads it back; `JSON.parse` is typed `unknown` here. */
function retainedCaptureTrace(
  batch: { rawReplies: Record<string, string> },
  key: string,
): { captures: Array<{ frame: { ref: string; label: string; capturedAt: number } }> } {
  return JSON.parse(batch.rawReplies[key]!) as {
    captures: Array<{ frame: { ref: string; label: string; capturedAt: number } }>
  }
}

// @failure A capture recorded after capture preparation returns is frozen out of the published
//   calibration trace, so every pre-paint frame a sentinel read pays for leaves no observation row.
// @level l1
// @consumer runProbeBatch -> collector.captureCalibration.trace captures[] and the pre-paint reading.
it("keeps a capture recorded after preparation returns, with identical pixels kept as two rows", async () => {
  verifiedBatchFixture()
  const ids = ["reset.ris"]
  const definitions = ids.map((id) => ALL_PROBES.find((item) => item.id === id)!)
  const originals = definitions.map(({ term, termNeedsGeometry, termWrites }) => ({
    term,
    termNeedsGeometry,
    termWrites,
  }))
  const samePixels = `sha256:${"a".repeat(64)}`
  let lateRecorder: Parameters<CapturePreparation>[0]["recordCapture"] | undefined
  process.stdout.write = (() => true) as typeof process.stdout.write
  try {
    for (const definition of definitions) {
      delete definition.termNeedsGeometry
      definition.termWrites = "query"
      let emittedLate = false
      definition.term = async () => {
        // 34261 retention: the same recorder the preparation handed out, invoked after it returned (live pass only).
        // Two acquisitions of identical pixels are two observations, so both rows must survive even
        // though recordCapture deduplicates their shared content reference.
        if (!emittedLate) {
          emittedLate = true
          for (const capturedAt of [1_764_000_000_123, 1_764_000_000_456]) {
            lateRecorder?.({
              frame: { role: "control", ref: samePixels, capturedAt, label: "reset.ris: pre-paint" },
              trace: { acquisition: { label: "reset.ris: pre-paint", role: "control", totalMs: 237 } },
            })
          }
        }
        return {
          pass: false,
          tests: [
            { id: "criterion", status: "probe-todo", reason: "Late-acquisition fixture does not measure support" },
          ],
        }
      }
    }
    const batch = await runProbeBatch({
      ids,
      ownedTerminal: geometryOwner(measured(24, 80)),
      prepareCapture: async ({ source, recordCapture }) => {
        source.write("calibration:1")
        recordCapture({
          frame: {
            role: "control",
            ref: `sha256:${"1".repeat(64)}`,
            capturedAt: 1_764_000_000_000,
            label: "calibration witness",
          },
          trace: { captureCommand: "fixture-capture" },
        })
        // Handed out here, called by the callback below: the ordering the defect froze out.
        lateRecorder = recordCapture
        source.captureGeometry = {
          geometry: { cellWidth: 8, cellHeight: 16, textWidth: 640, textHeight: 384 },
          source: "measured by complete raster calibration" as const,
        }
      },
    })
    const captureTrace = retainedCaptureTrace(batch, "collector.captureCalibration.trace")
    expect(captureTrace.captures.map((capture) => capture.frame.capturedAt)).toEqual([
      1_764_000_000_000, 1_764_000_000_123, 1_764_000_000_456,
    ])
    expect(captureTrace.captures.map((capture) => capture.frame.label)).toEqual([
      "calibration witness",
      "reset.ris: pre-paint",
      "reset.ris: pre-paint",
    ])
    // Two rows, one content reference: the row count is observations, never deduplicated pixels.
    expect(new Set(captureTrace.captures.map((capture) => capture.frame.ref)).size).toBe(2)
    expect(batch.screenshotRefs.filter((ref) => ref === samePixels)).toEqual([samePixels])
  } finally {
    definitions.forEach((definition, index) => Object.assign(definition, originals[index]))
  }
})

// @failure A refused preparation loses the acquisitions it did record, so a failure cannot show what
//   was actually observed before it.
// @level l1
// @consumer runProbeBatch -> failure draft collector.captureCalibration.trace.
it("keeps the rows a refused preparation recorded before it refused", async () => {
  verifiedBatchFixture()
  const ids = ["reset.ris"]
  const definitions = ids.map((id) => ALL_PROBES.find((item) => item.id === id)!)
  const originals = definitions.map(({ term, termNeedsGeometry, termWrites }) => ({
    term,
    termNeedsGeometry,
    termWrites,
  }))
  delete definitions[0]!.termNeedsGeometry
  definitions[0]!.termWrites = "query"
  definitions[0]!.term = async () => ({
    pass: false,
    tests: [{ id: "criterion", status: "probe-todo", reason: "Refused-preparation fixture does not measure support" }],
  })
  process.stdout.write = (() => true) as typeof process.stdout.write
  try {
    const batch = await runProbeBatch({
      ids,
      ownedTerminal: geometryOwner(measured(24, 80)),
      prepareCapture: async ({ source, recordCapture }) => {
        source.write("calibration:1")
        recordCapture({
          frame: {
            role: "control",
            ref: `sha256:${"2".repeat(64)}`,
            capturedAt: 1_764_000_000_200,
            label: "before refusal",
          },
          trace: { captureCommand: "fixture-capture" },
        })
        throw Object.assign(new Error("refused after one frame"), { name: "CaptureCalibrationRefused" })
      },
    })
    const captureTrace = retainedCaptureTrace(batch, "collector.captureCalibration.trace")
    expect(captureTrace).toMatchObject({ refusal: "refused after one frame", writes: ["calibration:1"] })
    expect(captureTrace.captures).toHaveLength(1)
    expect(captureTrace.captures[0]).toMatchObject({
      frame: { label: "before refusal", capturedAt: 1_764_000_000_200 },
    })
  } finally {
    definitions.forEach((definition, index) => Object.assign(definition, originals[index]))
  }
})

// @failure Late acquisitions land in whichever preparation happens to be newest, so a renewal is
//   credited with frames taken under the preparation it replaced.
// @level l1
// @consumer runProbeBatch -> collector.captureCalibration[.renewal.N].trace capture ownership.
it("keeps each preparation's late acquisitions with the preparation that handed them out", async () => {
  verifiedBatchFixture()
  const ids = ["reset.ris", "reset.decaln"]
  const definitions = ids.map((id) => ALL_PROBES.find((item) => item.id === id)!)
  const originals = definitions.map(({ term, termNeedsGeometry, termWrites }) => ({
    term,
    termNeedsGeometry,
    termWrites,
  }))
  const recorders: Array<Parameters<CapturePreparation>[0]["recordCapture"]> = []
  const settled = {
    geometry: { cellWidth: 8, cellHeight: 16, textWidth: 640, textHeight: 384 },
    source: "measured by complete raster calibration" as const,
  }
  process.stdout.write = (() => true) as typeof process.stdout.write
  try {
    for (const [index, definition] of definitions.entries()) {
      delete definition.termNeedsGeometry
      definition.termWrites = "query"
      let emittedLate = false
      definition.term = async (source) => {
        if (index === 0) {
          // RIS expires the geometry, so the next row prepares again; the first preparation's recorder
          // is still the one that took this frame, and it must stay with that preparation (live pass only).
          source.write("\x1bc")
          if (!emittedLate) {
            emittedLate = true
            recorders[0]?.({
              frame: {
                role: "control",
                ref: `sha256:${"3".repeat(64)}`,
                capturedAt: 1_764_000_000_300,
                label: "reset.ris: pre-paint",
              },
              trace: {},
            })
          }
        }
        return {
          pass: false,
          tests: [
            { id: "criterion", status: "probe-todo", reason: "Renewal-ownership fixture does not measure support" },
          ],
        }
      }
    }
    const batch = await runProbeBatch({
      ids,
      ownedTerminal: geometryOwner(measured(24, 80)),
      prepareCapture: async ({ source, recordCapture }) => {
        const preparation = recorders.length
        recorders.push(recordCapture)
        source.write(`calibration:${preparation + 1}`)
        recordCapture({
          frame: {
            role: "control",
            ref: `sha256:${String(preparation + 4).repeat(64)}`,
            capturedAt: 1_764_000_000_400 + preparation,
            label: `preparation ${preparation}`,
          },
          trace: {},
        })
        source.captureGeometry = settled
      },
    })
    expect(recorders).toHaveLength(2)
    const initial = retainedCaptureTrace(batch, "collector.captureCalibration.trace")
    const renewal = retainedCaptureTrace(batch, "collector.captureCalibration.renewal.1.trace")
    expect(initial.captures.map((capture) => capture.frame.label)).toEqual(["preparation 0", "reset.ris: pre-paint"])
    expect(renewal.captures.map((capture) => capture.frame.label)).toEqual(["preparation 1"])
  } finally {
    definitions.forEach((definition, index) => Object.assign(definition, originals[index]))
  }
})

type CapturePreparation = NonNullable<NonNullable<Parameters<typeof runProbeBatch>[0]>["prepareCapture"]>

it.each([undefined, "after-probes"] as const)(
  "prepares capture once with the full retained trace (phase: %s)",
  async (phase) => {
    verifiedBatchFixture()
    const ids = ["reset.ris", "reset.decaln"]
    const definitions = ids.map((id) => ALL_PROBES.find((item) => item.id === id)!)
    const originals = definitions.map(({ term, termNeedsGeometry, termWrites }) => ({
      term,
      termNeedsGeometry,
      termWrites,
    }))
    const order: string[] = []
    const writes: string[] = []
    let prepared = false
    const captureRef = `sha256:${"a".repeat(64)}`
    process.stdout.write = ((text: string) => {
      writes.push(text)
      if (text === "\x1b[?25$p\x1b[c") process.stdin.emit("data", Buffer.from("\x1b[?25;1$y\x1b[?62c"))
      return true
    }) as typeof process.stdout.write
    try {
      for (const [index, definition] of definitions.entries()) {
        if (index === 0) delete definition.termNeedsGeometry
        else definition.termNeedsGeometry = true
        if (index === 0) definition.termWrites = "query"
        definition.term = async (probeSource) => {
          expect(prepared, `${ids[index]} must observe its selected preparation phase`).toBe(phase === undefined)
          if (phase === undefined) {
            expect(probeSource.captureGeometry).toEqual({
              geometry: { cellWidth: 8, cellHeight: 16, textWidth: 640, textHeight: 384 },
              source: "measured by complete raster calibration",
            })
          } else expect(probeSource.captureGeometry).toBeUndefined()
          order.push(`callback:${ids[index]}`)
          probeSource.write(`fixture:${ids[index]}`)
          return {
            pass: false,
            tests: [
              { id: "criterion", status: "probe-todo", reason: "Lifecycle fixture does not measure terminal support" },
            ],
          }
        }
      }
      const prepare: CapturePreparation = async ({ source: probeSource, featureId, recordCapture }) => {
        expect(featureId).toBe("collector.captureCalibration")
        expect(prepared).toBe(false)
        order.push("prepare")
        expect(await probeSource.queryMode(25)).toBe("set")
        probeSource.write("calibration:paint-witness")
        prepared = true
        Object.assign(probeSource, {
          captureGeometry: {
            geometry: { cellWidth: 8, cellHeight: 16, textWidth: 640, textHeight: 384 },
            source: "measured by complete raster calibration",
          },
        })
        recordCapture({
          frame: { role: "control", ref: captureRef, capturedAt: 1, label: "origin calibration" },
          trace: { captureCommand: "fixture-capture" },
        })
      }
      const batch = await runProbeBatch({
        ids,
        ownedTerminal: geometryOwner(measured(24, 80)),
        ...(phase === undefined ? { prepareCapture: prepare } : { finishCapture: prepare }),
      })
      expect(order).toEqual(
        phase === undefined
          ? ["prepare", "callback:reset.ris", "callback:reset.ris", "callback:reset.decaln", "callback:reset.decaln"]
          : ["callback:reset.ris", "callback:reset.ris", "callback:reset.decaln", "callback:reset.decaln", "prepare"],
      )
      expect(writes).toContain("calibration:paint-witness")
      if (phase === undefined) {
        expect(writes.indexOf("calibration:paint-witness")).toBeLessThan(writes.indexOf("fixture:reset.ris"))
      } else expect(writes.at(-1)).toBe("calibration:paint-witness")
      expect(writes).not.toContain("calibration:paint-witness\n")
      expect(batch.screenshotRefs).toEqual([captureRef])
      expect(JSON.parse(batch.rawReplies["reset.ris"]!)).toMatchObject({
        writes: ["fixture:reset.ris"],
      })
      expect(JSON.parse(batch.rawReplies["reset.ris"]!)).not.toHaveProperty("captures")
      expect(JSON.parse(batch.rawReplies["collector.captureCalibration.trace"]!)).toMatchObject({
        writes: ["calibration:paint-witness"],
        queries: [expect.objectContaining({ sequence: "\x1b[?25$p\x1b[c", raw: "\x1b[?25;1$y\x1b[?62c" })],
        captures: [{ frame: { ref: captureRef }, trace: { captureCommand: "fixture-capture" } }],
      })
      expect(JSON.parse(batch.rawReplies["reset.decaln"]!)).toMatchObject({
        writes: ["fixture:reset.decaln"],
      })
    } finally {
      definitions.forEach((definition, index) => Object.assign(definition, originals[index]))
    }
  },
)

describe("an after-probes finish beside a before-probes preparation (32670)", () => {
  const id = "reset.ris"
  const probeOrder: string[] = []
  let callbackSource: TermProbeSource | undefined
  let restore: () => void = () => {}
  beforeEach(() => {
    verifiedBatchFixture()
    probeOrder.length = 0
    callbackSource = undefined
    const definition = ALL_PROBES.find((item) => item.id === id)!
    const original = {
      term: definition.term,
      termNeedsGeometry: definition.termNeedsGeometry,
      termWrites: definition.termWrites,
    }
    restore = () => Object.assign(definition, original)
    delete definition.termNeedsGeometry
    definition.termWrites = "query"
    definition.term = async (probeSource) => {
      callbackSource = probeSource
      probeOrder.push("callback")
      probeSource.write("fixture:reset.ris")
      return {
        pass: false,
        tests: [
          { id: "criterion", status: "probe-todo", reason: "Lifecycle fixture does not measure terminal support" },
        ],
      }
    }
    process.stdout.write = (() => true) as typeof process.stdout.write
  })
  afterEach(() => restore())

  // CTO26812ffa: phase order alone misses a second preparation rewriting state already handed to rows.
  it.each(["geometry", "refusal", "late-refusal"] as const)(
    "preserves handed %s through the finish and retains its separate trace",
    async (state) => {
      const geometry = {
        geometry: { cellWidth: 8, cellHeight: 16, textWidth: 640, textHeight: 384 },
        source: "measured by complete raster calibration" as const,
      }
      const priorRefusal = "calibration refused before probes"
      const finalRefusal = "qualification refused after probes"
      const checkpointTraces: string[] = []
      const batch = await runProbeBatch({
        ids: [id],
        ownedTerminal: geometryOwner(measured(24, 80)),
        onCheckpoint: (checkpoint) => {
          const trace = checkpoint.rawReplies["collector.textQualification.trace"]
          if (trace) checkpointTraces.push(trace)
        },
        prepareCapture: async ({ source: probeSource, featureId }) => {
          expect(featureId).toBe("collector.captureCalibration")
          probeOrder.push("calibrate")
          probeSource.write("calibration:paint")
          if (state === "refusal") throw Object.assign(new Error(priorRefusal), { name: "CaptureCalibrationRefused" })
          probeSource.captureGeometry = geometry
        },
        finishCapture: async ({ source: probeSource, featureId }) => {
          expect(featureId).toBe("collector.textQualification")
          probeOrder.push("qualify")
          probeSource.write("qualification:paint")
          expect(callbackSource?.captureGeometry).toEqual(state !== "refusal" ? geometry : undefined)
          expect(callbackSource?.captureGeometryRefusal).toBe(state === "refusal" ? priorRefusal : undefined)
          if (state !== "geometry") throw Object.assign(new Error(finalRefusal), { name: "CaptureCalibrationRefused" })
          probeSource.captureGeometry = { ...geometry, geometry: { ...geometry.geometry, cellWidth: 16 } }
        },
      })
      expect(probeOrder).toEqual(["calibrate", "callback", "callback", "qualify"])
      expect(callbackSource?.captureGeometry).toEqual(state !== "refusal" ? geometry : undefined)
      expect(callbackSource?.captureGeometryRefusal).toBe(state === "refusal" ? priorRefusal : undefined)
      expect(JSON.parse(batch.rawReplies["collector.captureCalibration.trace"]!)).toMatchObject({
        writes: ["calibration:paint"],
        ...(state === "refusal" ? { refusal: priorRefusal } : {}),
      })
      expect(JSON.parse(batch.rawReplies["collector.textQualification.trace"]!)).toMatchObject({
        writes: ["qualification:paint"],
        ...(state !== "geometry" ? { refusal: finalRefusal } : {}),
      })
      expect(checkpointTraces).toContain(batch.rawReplies["collector.textQualification.trace"])
    },
  )

  it("fails the whole run, returning no batch, when the after-probes qualification fails", async () => {
    await expect(
      runProbeBatch({
        ids: [id],
        ownedTerminal: geometryOwner(measured(24, 80)),
        prepareCapture: async () => {
          probeOrder.push("calibrate")
        },
        finishCapture: async () => {
          throw new Error("qualification fixture failed after probes")
        },
      }),
    ).rejects.toThrow("qualification fixture failed after probes")
    expect(probeOrder).toEqual(["calibrate", "callback", "callback"])
  })
})

it("keeps query-only and nongeometry callbacks runnable when owned size is unavailable", async () => {
  verifiedBatchFixture()
  const writes: string[] = []
  process.stdout.write = ((text: string) => {
    writes.push(text)
    if (text === "\x1b[?7$p\x1b[c") process.stdin.emit("data", Buffer.from("\x1b[?7;2$y"))
    if (text === "\x1b[6n") process.stdin.emit("data", Buffer.from("\x1b[1;2R"))
    return true
  }) as typeof process.stdout.write
  const batch = await runProbeBatch({
    ids: ["device.decrpm", "reset.decaln"],
    ownedTerminal: geometryOwner(noGeometry),
  })
  expect(batch.observations.find((item) => item.featureId === "device.decrpm")).toMatchObject({
    outcome: "supported",
    assertionType: "query_reply",
  })
  expect(batch.results.find((item) => item.featureId === "reset.decaln")).toMatchObject({ status: "probe-todo" })
  expect(batch.ungradedDiagnostics["reset.decaln"]).toBeUndefined()
  expect(writes).not.toContain("\x1b#8")
  expect(writes).toContain("\x1b[?7$p\x1b[c")
})

it("leaves ambiguous width open when the App run has no recorded locale", async () => {
  verifiedBatchFixture()
  for (const name of ["LC_ALL", "LC_CTYPE", "LANG"]) vi.stubEnv(name, undefined)
  try {
    const id = "unicode.east-asian-ambiguous"
    const batch = await runProbeBatch({ ids: [id], ownedTerminal: geometryOwner(measured(24, 61)) })
    expect(batch.results.find((result) => result.featureId === id)).toMatchObject({
      status: "probe-todo",
      reason: expect.stringContaining("locale"),
    })
    expect(batch.observations).toEqual([])
    expect(JSON.parse(batch.rawReplies[id]!)).toMatchObject({ writes: [], queries: [], events: [] })
  } finally {
    vi.unstubAllEnvs()
  }
})

// The width-helper trace must describe the actual output and retain every CPR reply, rather than an invented fixture.
it("retains actual width-helper writes and all four CPR query outcomes", async () => {
  verifiedBatchFixture()
  vi.mocked(measureUtf8Decoding).mockResolvedValue("utf8")
  const replies = ["\x1b[2;1R", "\x1b[1;2R", "\x1b[1;2R", "\x1b[1;3R"]
  const pending = [...replies]
  const emitted: string[] = []
  process.stdout.write = ((sequence: string) => {
    emitted.push(sequence)
    if (sequence === "\x1b[6n") process.stdin.emit("data", Buffer.from(pending.shift()!))
    return true
  }) as typeof process.stdout.write
  try {
    const id = "unicode.east-asian-ambiguous"
    const batch = await runProbeBatch({
      ids: [id],
      ownedTerminal: geometryOwner(measured(24, 61), async () => measured(24, 61)),
    })
    const trace = JSON.parse(batch.rawReplies[id]!)
    const writes = emitted.filter((sequence) => sequence !== "\x1b[6n")
    expect(pending).toEqual([])
    expect(writes).toHaveLength(6)
    expect(trace).toMatchObject({
      writes,
      queries: replies.map((raw) => ({
        sequence: "\x1b[6n",
        match: [...raw.match(/\x1b\[(\d+);(\d+)R/)!],
        reason: "reply",
        raw,
        rawBase64: Buffer.from(raw).toString("base64"),
      })),
      events: emitted.map((sequence) => ({ sequence })),
    })
    expect(batch.observations).toMatchObject([{ featureId: id, outcome: "supported", assertionType: "query_reply" }])
  } finally {
    vi.mocked(measureUtf8Decoding).mockRestore()
  }
})

it("keeps actual query evidence but downgrades its explicit result after a measured resize", async () => {
  verifiedBatchFixture()
  const definition = ALL_PROBES.find((item) => item.id === "device.primary-da")!
  const original = definition.termNeedsGeometry
  definition.termNeedsGeometry = true
  let reads = 0
  process.stdout.write = ((text: string) => {
    if (text === "\x1b[c") process.stdin.emit("data", Buffer.from("\x1b[?62;4c"))
    return true
  }) as typeof process.stdout.write
  try {
    const batch = await runProbeBatch({
      ids: ["device.primary-da"],
      ownedTerminal: geometryOwner(measured(24, 61), async () => (++reads === 1 ? measured(24, 61) : measured(31, 73))),
    })
    expect(batch.observations).toMatchObject([
      {
        featureId: "device.primary-da",
        outcome: "inconclusive",
        reason: "insufficient-evidence",
        assertionType: "query_reply",
      },
    ])
    expect(batch.assertions).toMatchObject([
      {
        featureId: "device.primary-da",
        kind: "positive",
        observed: "\x1b[?62;4c",
        note: expect.stringContaining("resized"),
      },
    ])
    expect(JSON.parse(batch.rawReplies["device.primary-da.callbackObservation"]!)).toMatchObject({
      outcome: "supported",
      assertionType: "query_reply",
    })
    expect(batch.results.find((result) => result.featureId === "device.primary-da")).toMatchObject({
      status: "probe-invalid",
      criterionBranch: "resized-capture",
      tests: [{ id: "geometry", status: "probe-invalid", assertionRefs: [0] }],
    })
    expect(batch.rawReplies["device.primary-da"]).toBe("\x1b[?62;4c")
    expect(JSON.parse(batch.rawReplies["collector.geometry"]!)).toMatchObject({
      checks: [{ pre: { rows: 24, cols: 61 }, post: { rows: 31, cols: 73 } }],
    })
    const decoded = decodeCollectorDraft("resized.json", JSON.stringify(asRun(batch)), manifest, sourceRevision).run
    expect(decoded.assertions).toEqual(batch.assertions)
    expect(decoded.results).toEqual(batch.results)
    expect(decoded.rawReplies["device.primary-da.callbackObservation"]).toBe(
      batch.rawReplies["device.primary-da.callbackObservation"],
    )
  } finally {
    definition.termNeedsGeometry = original
  }
})

// #33054: a resize re-labels the row resized-capture, so a branch witness on its negative would disagree with the
// row's branch and the parser would refuse the whole run. The collector keeps the assertion and drops the witness.
// The calls that decided it (#48558) go with it: the check now says the capture resized, which no call shows.
it("drops a branch witness and the deciding calls from a negative whose capture resized, so the run still parses", async () => {
  verifiedBatchFixture()
  const definition = ALL_PROBES.find((item) => item.id === "device.primary-da")!
  const original = { needs: definition.termNeedsGeometry, term: definition.term }
  definition.termNeedsGeometry = true
  const digest = (text: string) => `sha256:${text.repeat(64).slice(0, 64)}`
  // The real callback runs its DA query, so the row keeps its retained raw payload; its result is replaced.
  definition.term = async (...args: Parameters<NonNullable<typeof original.term>>) => {
    await original.term!(...args)
    const read = await args[0].queryCursorPosition()
    return {
      pass: false,
      criterionBranch: "colour-no-attribute-witness",
      response: "\x1b[?62;4c",
      tests: [{ id: "criterion", status: "unsupported", assertionRefs: [0] }],
      observation: { outcome: "unsupported", assertionType: "query_reply", note: "painted nothing" },
      assertions: [
        {
          assertionType: "query_reply",
          kind: "negative",
          expected: "paints something other than plain text",
          observed: digest("b"),
          witness: {
            kind: "colour-no-attribute-witness",
            rowId: definition.id,
            encoding: "58;2;255;0;128",
            rectangle: { x: 1, y: 2, width: 3, height: 4 },
            frames: { seed: digest("a"), expected: digest("b"), noAttribute: digest("b") },
          },
          [DECIDED_ON]: { read: read! },
        },
      ],
    }
  }
  let reads = 0
  process.stdout.write = ((text: string) => {
    if (text === "\x1b[c") process.stdin.emit("data", Buffer.from("\x1b[?62;4c"))
    answerPosition(text)
    return true
  }) as typeof process.stdout.write
  try {
    const batch = await runProbeBatch({
      ids: [definition.id],
      ownedTerminal: geometryOwner(measured(24, 61), async () => (++reads === 1 ? measured(24, 61) : measured(31, 73))),
    })
    expect(batch.results.find((result) => result.featureId === definition.id)).toMatchObject({
      criterionBranch: "resized-capture",
    })
    expect(batch.assertions).toHaveLength(1)
    expect(batch.assertions[0]).toMatchObject({ kind: "negative", note: expect.stringContaining("resized") })
    expect(batch.assertions[0]).not.toHaveProperty("witness")
    expect(batch.assertions[0]).not.toHaveProperty("decidingCalls")
    const decoded = decodeCollectorDraft("resized-witness.json", JSON.stringify(asRun(batch)), manifest, sourceRevision)
    expect(decoded.run.assertions).toEqual(batch.assertions)
  } finally {
    definition.termNeedsGeometry = original.needs
    definition.term = original.term
  }
})

// A dormant boundary the audit family exposed: an app coverage claim must be bound to a NONEMPTY raw
// trace, and the shared parser must accept the record rather than reject the whole run.
it("binds an app named coverage record to its own retained raw trace", async () => {
  verifiedBatchFixture()
  const definition = ALL_PROBES.find((item) => item.id === "device.primary-da")!
  const originalTerm = definition.term
  definition.term = async () => ({
    pass: false,
    response: "\x1b[?62;4c",
    notTested: { reason: "no-semantic-observable", noObservable: "device attributes" },
  })
  try {
    const batch = await runProbeBatch({ ids: [definition.id] })
    expect(batch.notTested).toEqual([
      {
        featureId: definition.id,
        reason: "no-semantic-observable",
        noObservable: "device attributes",
        rawReplyRef: definition.id,
      },
    ])
    expect(batch.rawReplies[`${definition.id}.callbackResponse`]).toBe("\x1b[?62;4c")
    expect(JSON.parse(batch.rawReplies[definition.id]!)).toEqual({ writes: [], queries: [], events: [] })
    const decoded = decodeCollectorDraft(
      "app-named-coverage.json",
      JSON.stringify(asRun(batch)),
      manifest,
      sourceRevision,
    ).run
    expect(decoded.results.find((result) => result.featureId === definition.id)).toMatchObject({
      status: "probe-todo",
      reason: "device attributes",
      rawReplyRef: definition.id,
    })
  } finally {
    definition.term = originalTerm
  }
})

// A mixed app result - named coverage beside its own returned failure - is a loud collector error,
// never coverage, and it cannot complete the suite.
it("refuses app named coverage that arrives beside its returned error observation", async () => {
  verifiedBatchFixture()
  const definition = ALL_PROBES.find((item) => item.id === "device.primary-da")!
  const originalTerm = definition.term
  const originalAssertionType = definition.termAssertionType
  definition.termAssertionType = "query_reply"
  definition.term = (async () => ({
    pass: false,
    response: "\x1b[?62;4c",
    notTested: { reason: "no-semantic-observable", noObservable: "device attributes" },
    observation: {
      outcome: "error",
      reason: "collector-error",
      assertionType: "query_reply",
      note: "TTY write failed",
    },
  })) as unknown as typeof definition.term
  try {
    const batch = await runProbeBatch({ ids: [definition.id] })
    expect(batch.notTested).toEqual([])
    expect(batch.observations.filter((item) => item.featureId === definition.id)).toEqual([])
    expect(batch.ungradedDiagnostics[definition.id]).toMatchObject({
      kind: "collector-error",
      name: "Error",
      message: expect.stringContaining("beside observation(outcome=error, reason=collector-error"),
    })
    expect(batch.rawReplies[`${definition.id}.callbackResponse`]).toBe("\x1b[?62;4c")
    const diagnostic = JSON.stringify(batch.ungradedDiagnostics[definition.id] ?? null)
    expect(diagnostic).toContain("TTY write failed")
    const decoded = decodeCollectorDraft(
      "app-mixed-coverage.json",
      JSON.stringify(asRun(batch)),
      manifest,
      sourceRevision,
    ).run
    expect(decoded.results.find((result) => result.featureId === definition.id)).toMatchObject({
      status: "probe-invalid",
      reason: expect.stringContaining("TTY write failed"),
    })
    expect(batch.suiteComplete).toBe(false)
  } finally {
    definition.term = originalTerm
    definition.termAssertionType = originalAssertionType
  }
})

it("refuses app named coverage that arrives beside supported observation and assertions", async () => {
  verifiedBatchFixture()
  const definition = ALL_PROBES.find((item) => item.id === "device.primary-da")!
  const originalTerm = definition.term
  definition.term = (async () => ({
    pass: true,
    response: "\x1b[?62;4c",
    notTested: { reason: "no-semantic-observable", noObservable: "device attributes" },
    observation: { outcome: "supported", assertionType: "query_reply" },
    assertions: [{ kind: "positive", expected: "\x1b[?62;4c", observed: "\x1b[?62;4c" }],
  })) as unknown as typeof definition.term
  try {
    const batch = await runProbeBatch({ ids: [definition.id] })
    expect(batch.notTested).toEqual([])
    expect(batch.assertions).toEqual([])
    expect(batch.observations.filter((item) => item.featureId === definition.id)).toEqual([])
    expect(batch.ungradedDiagnostics[definition.id]).toMatchObject({
      kind: "collector-error",
      message: expect.stringContaining("assertion(kind=positive"),
    })
    expect(batch.rawReplies[`${definition.id}.callbackResponse`]).toBe("\x1b[?62;4c")
    const diagnostic = JSON.stringify(batch.ungradedDiagnostics[definition.id] ?? null)
    expect(diagnostic).toContain("expected=")
    expect(diagnostic).toContain("observed=")
    const decoded = decodeCollectorDraft(
      "app-mixed-assertions.json",
      JSON.stringify(asRun(batch)),
      manifest,
      sourceRevision,
    ).run
    expect(decoded.results.find((result) => result.featureId === definition.id)).toMatchObject({
      status: "probe-invalid",
      reason: expect.stringContaining("assertion(kind=positive"),
    })
    expect(batch.suiteComplete).toBe(false)
  } finally {
    definition.term = originalTerm
  }
})

it("reports undeclared geometry reads as collector errors without invented evidence", async () => {
  verifiedBatchFixture()
  // Reach the geometry contract after the wrap probe's disposable-process prerequisite.
  vi.spyOn(terminalOwnership, "ownedTerminalProcessBasisFor").mockReturnValue({
    basis: "owned disposable regression process",
    scope: "process",
  })
  const definition = ALL_PROBES.find((item) => item.id === "text.wrap")!
  const original = definition.termNeedsGeometry
  const originalAssertionType = definition.termAssertionType
  definition.termNeedsGeometry = undefined
  definition.termAssertionType = "query_reply"
  const writes: string[] = []
  process.stdout.write = ((text: string) => {
    writes.push(text)
    return true
  }) as typeof process.stdout.write
  try {
    const batch = await runProbeBatch({ ids: ["text.wrap"] })
    expect(batch.ungradedDiagnostics["text.wrap"]).toMatchObject({
      kind: "collector-error",
      name: "UndeclaredTerminalGeometry",
      message: expect.stringContaining("text.wrap"),
    })
    expect(batch.observations).toEqual([])
    expect(writes).toEqual([])
  } finally {
    definition.termNeedsGeometry = original
    definition.termAssertionType = originalAssertionType
  }
})

// Plain-number callback fixtures bypass the collector's guarded rows/cols getters. These native
// failures must consume measured geometry, while removing their declaration must still refuse it.
it.each([
  ["extensions.kitty-graphics.animation", "probe-todo"],
  ["extensions.kitty-graphics.unicode-placeholders", "probe-todo"],
  ["input.pixel-mouse", "probe-todo"],
  ["modes.auto-wrap", "probe-invalid"],
] as const)("delivers owned geometry to %s and preserves its declaration guard", async (id, undersizedStatus) => {
  verifiedBatchFixture()
  if (id === "modes.auto-wrap") {
    vi.spyOn(terminalOwnership, "ownedTerminalProcessBasisFor").mockReturnValue({
      basis: "owned disposable regression process",
      scope: "process",
    })
  }
  const definition = ALL_PROBES.find((item) => item.id === id)!
  const original = definition.termNeedsGeometry
  process.stdout.write = ((sequence: string) => {
    answerPosition(sequence)
    // Qualify image allocation so the Kitty rows reach the geometry contract under test.
    const imageNumber = /\x1b_Ga=t,[^;]*I=(\d+);/.exec(sequence)?.[1]
    if (imageNumber) process.stdin.emit("data", Buffer.from(`\x1b_Gi=41,I=${imageNumber};OK\x1b\\`))
    return true
  }) as typeof process.stdout.write
  const collect = async () => {
    vi.useFakeTimers()
    try {
      const [batch] = await Promise.all([
        runProbeBatch({
          ids: [id],
          ownedTerminal: geometryOwner(measured(1, 1)),
          capture: async () => {
            throw new Error("Undersized geometry must decline before capture")
          },
          input: {
            injectKey: async () => {},
            injectClick: async () => {
              // A genuine delivery-control report outside the measured 1x1 cell reaches the size read.
              process.stdin.emit("data", Buffer.from("\x1b[<0;2;2M"))
            },
          },
        }),
        vi.runAllTimersAsync(),
      ])
      return batch
    } finally {
      vi.useRealTimers()
    }
  }
  try {
    const batch = await collect()
    expect(batch.ungradedDiagnostics[id], id).toBeUndefined()
    expect(JSON.parse(batch.rawReplies["collector.geometry"]!)).toMatchObject({
      checks: [
        {
          featureId: id,
          pre: { status: "measured", rows: 1, cols: 1 },
          post: { status: "measured", rows: 1, cols: 1 },
        },
      ],
    })
    expect(batch.observations, id).toEqual([])
    expect(batch.results.find((result) => result.featureId === id)?.status, id).toBe(undersizedStatus)
    definition.termNeedsGeometry = undefined
    const undeclared = await collect()
    expect(undeclared.ungradedDiagnostics[id], id).toMatchObject({
      kind: "collector-error",
      name: "UndeclaredTerminalGeometry",
      message: expect.stringContaining(id),
    })
    expect(undeclared.observations, id).toEqual([])
  } finally {
    definition.termNeedsGeometry = original
  }
})

it.each([
  "modes.left-right-margin",
  "modes.altscreen-47",
  "modes.altscreen-1047",
  "modes.xtpushsgr",
  "modes.xtpopsgr",
  "modes.xtsave",
  "modes.xtrestore",
  "modes.xtpushcolors",
  "modes.xtpopcolors",
  "extensions.truecolor",
  "extensions.sixel",
  "extensions.iterm2-images",
])("the real collector enforces the geometry declaration for %s", async (id) => {
  verifiedBatchFixture()
  const definition = ALL_PROBES.find((item) => item.id === id)!
  expect(definition.termNeedsGeometry, id).toBe(true)
  const original = definition.termNeedsGeometry
  const originalAssertionType = definition.termAssertionType
  // Clearing the declaration must make the real collector seam refuse the callback's rows/cols read,
  // proving the declaration is load-bearing rather than only satisfied by a fake plain-number probeSource.
  definition.termNeedsGeometry = undefined
  definition.termAssertionType = "screenshot"
  const writes: string[] = []
  process.stdout.write = ((text: string) => {
    writes.push(text)
    return true
  }) as typeof process.stdout.write
  try {
    const batch = await runProbeBatch({
      ids: [id],
      ownedTerminal: geometryOwner(measured(24, 80)),
      capture: async () => {
        throw new Error("capture checkpoint must not be reached without a geometry declaration")
      },
    })
    expect(batch.ungradedDiagnostics[id], id).toMatchObject({
      kind: "collector-error",
      name: "UndeclaredTerminalGeometry",
      message: expect.stringContaining(id),
    })
    expect(batch.observations, id).toEqual([])
    expect(writes, id).toEqual([])
  } finally {
    definition.termNeedsGeometry = original
    definition.termAssertionType = originalAssertionType
  }
})

/**
 * editing.decsace compares the same measured 2x8 pixel cells across its seed and two extents.
 * The collector must supply owned geometry and retain the cell digests and crop rectangle through
 * canonical parsing, while keeping the completed observation in suiteComplete.
 *
 * The expected set is narrowed to this probe (the pattern the collector-error tests above use) so the
 * assertion is about the real completeness formula, `expected ⊆ observed ∪ notTested AND no
 * diagnostics`, without running every app probe through its real query timeouts.
 */
it("grades editing.decsace on measured pixel cells and keeps suiteComplete", async () => {
  verifiedBatchFixture()
  const others = ALL_PROBES.filter((probe) => probe.id !== "editing.decsace" && probe.term !== null)
  const originals = others.map((probe) => probe.term)
  let reads = 0
  const labels: string[] = []
  const geometry = { cellWidth: 8, cellHeight: 16, textWidth: 640, textHeight: 384 }
  const originalWrite = process.stdout.write
  process.stdout.write = (() => true) as typeof process.stdout.write
  try {
    for (const probe of others) probe.term = null
    const batch = await runProbeBatch({
      ownedTerminal: geometryOwner(measured(24, 80)),
      prepareCapture: async ({ source: probeSource }) => {
        probeSource.captureGeometry = { geometry, source: "measured by complete raster calibration" }
      },
      capture: async ({ role, label, cells, pixelGeometry }) => {
        expect(cells).toEqual({ top: 1, left: 1, bottom: 2, right: 8 })
        expect(pixelGeometry).toEqual(geometry)
        reads += 1
        labels.push(label)
        // The seed pair shares measured cells; encoded refs, whole frames and cells are distinct
        // facts, and only the two DECSACE extents change the compared cells.
        const measured = label.includes("rectangle") ? "b" : label.includes("stream") ? "c" : "a"
        const digest = (kind: string) => `sha256:${createHash("sha256").update(`${kind}:${measured}`).digest("hex")}`
        return {
          frame: {
            role,
            label,
            capturedAt: reads,
            ref: digest(`encoded:${reads}`),
            pixelsDigest: digest("whole"),
            regionDigest: digest("cells"),
            regionRectangle: { x: 0, y: 0, width: 64, height: 32 },
          },
          trace: {},
        }
      },
    })
    expect(batch.ungradedDiagnostics).toEqual({})
    expect(batch.suiteComplete).toBe(true)
    expect(batch.observations).toMatchObject([
      { featureId: "editing.decsace", outcome: "supported", assertionType: "screenshot" },
    ])
    expect(
      decodeCollectorDraft(
        "decsace.json",
        JSON.stringify({ ...asRun(batch), screenshotRefs: batch.screenshotRefs }),
        manifest,
        sourceRevision,
      ).run.results.filter((result) => result.featureId === "editing.decsace"),
    ).toMatchObject([{ featureId: "editing.decsace", status: "supported", assertionType: "screenshot" }])
    expect(labels).toEqual([
      // The seed paint happens first, then the shared stability pair reads the seeded screen: its
      // second read IS the seed frame, so the extent frames follow.
      "editing.decsace: seed stability 1",
      "editing.decsace: seed stability 2",
      "editing.decsace: DECSACE 2 rectangle frame",
      "editing.decsace: DECSACE 0 stream frame",
    ])
  } finally {
    process.stdout.write = originalWrite
    others.forEach((probe, index) => {
      probe.term = originals[index] ?? null
    })
  }
})

// 27863: a feature whose app callback reads the measured grid must declare termNeedsGeometry; a
// missing declaration is a collector error that silently costs the feature every run.
it("grades cursor.shape and cursor.reverse-wrap when each declares its measured-grid read", async () => {
  verifiedBatchFixture()
  const originalWrite = process.stdout.write
  // cursor.shape asks for its own cell first (row 2, column 3) and needs no key: a run without the keyboard is
  // exactly the run that used to end before its first picture. Then mode 45 set: home, wrapped, reversed to the
  // last column; mode 45 reset: wrapped again, held at column 1; then hard line break with mode 45 set and reset.
  const replies = [
    "\x1b[2;3R",
    "\x1b[1;1R",
    "\x1b[2;2R",
    "\x1b[1;61R",
    "\x1b[2;2R",
    "\x1b[2;1R",
    "\x1b[6;1R",
    "\x1b[6;1R",
    "\x1b[6;1R",
    "\x1b[6;1R",
  ]
  process.stdout.write = ((text: string) => {
    if (text === "\x1b[6n") {
      const reply = replies.shift()
      if (reply) process.stdin.emit("data", Buffer.from(reply))
    }
    answerStatus(text)
    return true
  }) as typeof process.stdout.write
  const geometry = { cellWidth: 8, cellHeight: 16, textWidth: 640, textHeight: 384 }
  try {
    const batch = await runProbeBatch({
      ids: ["cursor.shape", "cursor.reverse-wrap"],
      prepareCapture: async ({ source }) => {
        source.captureGeometry = { geometry, source: "measured by complete raster calibration" }
      },
      // One picture per shape, and the made-up style is the block again, as a steady cursor in its configured
      // shape is: the row decides on these cells alone, and the second bar is drawn like the first.
      capture: async ({ role, label }) => {
        const lower = label.toLowerCase()
        const shape = lower.includes("again")
          ? "steady bar cursor"
          : lower.includes("stability") || lower.includes("made-up")
            ? "steady block"
            : lower
        const digest = (kind: string) => `sha256:${createHash("sha256").update(`${kind}:${shape}`).digest("hex")}`
        return {
          frame: {
            role,
            label,
            capturedAt: Date.now(),
            ref: digest("ref"),
            pixelsDigest: digest("whole"),
            regionDigest: digest("cells"),
            regionRectangle: { x: 16, y: 16, width: 8, height: 16 },
          },
          trace: {},
        }
      },
      ownedTerminal: geometryOwner(measured(24, 61)),
    })
    expect(batch.ungradedDiagnostics).toEqual({})
    expect(batch.observations.find((item) => item.featureId === "cursor.shape")).toMatchObject({
      outcome: "supported",
      assertionType: "screenshot",
    })
    expect(batch.observations.find((item) => item.featureId === "cursor.reverse-wrap")).toMatchObject({
      outcome: "supported",
      assertionType: "query_reply",
    })
  } finally {
    process.stdout.write = originalWrite
  }
})

// A text adapter answers a cell-readback row where pixel geometry was refused, and its ref lands in
// the text list — never in `screenshotRefs`, whose every consumer assumes a PNG.
it("keeps a text frame's ref out of screenshotRefs on the row whose verdict reads cells", async () => {
  verifiedBatchFixture()
  let reads = 0
  const refs: string[] = []
  const written: string[] = []
  process.stdout.write = ((text: string) => {
    written.push(text)
    return true
  }) as typeof process.stdout.write
  const batch = await runProbeBatch({
    ids: ["erase.el-with-attrs"],
    captureKind: "text-cells",
    captureGeometryRefusal: "the app answers no cell geometry",
    capture: async ({ role, label }) => {
      reads += 1
      // A fresh screen each read: the paint witness must differ from its baseline, as it does on a
      // terminal that actually painted.
      const ref = `sha256:${String(reads).padStart(64, "0")}`
      refs.push(ref)
      return {
        frame: {
          kind: "text-cells",
          role,
          label,
          capturedAt: reads,
          ref,
          cellDigest: ref,
          frameDigest: ref,
          cellRectangle: { top: 1, left: 1, bottom: 24, right: 80 },
        },
        trace: { kind: "text-cells", retained: "snapshot.txt", source: "the terminal's own text snapshot" },
      }
    },
    ownedTerminal: geometryOwner(measured(24, 80)),
  })
  expect(reads).toBeGreaterThan(0)
  expect(written.length).toBeGreaterThan(0)
  expect(batch.screenshotRefs).toEqual([])
  expect(batch.textSnapshotRefs).toEqual([...new Set(refs)])
})

// 30055 AC4: the host a text capture actually recorded reaches the observation as image, path and
// digest. `pid` and `ppid` stay in the artifact trace, because they name one process instance rather
// than a host a reader can check (@cto ruling 6255e75d conditions 1 and 5).
it("carries the console host a text capture recorded onto the observation, without its pids", async () => {
  verifiedBatchFixture()
  let reads = 0
  process.stdout.write = (() => true) as typeof process.stdout.write
  const owner = {
    image: "OpenConsole.exe",
    pid: 7216,
    ppid: 4684,
    executablePath: "C:\\Windows\\System32\\OpenConsole.exe",
    executableSha256: `sha256:${"c".repeat(64)}`,
  }
  const batch = await runProbeBatch({
    ids: ["erase.el-with-attrs"],
    captureKind: "text-cells",
    captureGeometryRefusal: "the app answers no cell geometry",
    capture: async ({ role, label }) => {
      reads += 1
      const ref = `sha256:${String(reads).padStart(64, "0")}`
      return {
        frame: {
          kind: "text-cells" as const,
          role,
          label,
          capturedAt: reads,
          ref,
          cellDigest: ref,
          frameDigest: ref,
          cellRectangle: { top: 1, left: 1, bottom: 24, right: 80 },
        },
        trace: {
          kind: "text-cells",
          retained: "snapshot.txt",
          source: "the console host's buffer",
          bufferOwner: owner,
        },
      }
    },
    ownedTerminal: geometryOwner(measured(24, 80)),
  })
  const observation = batch.observations.find((item) => item.featureId === "erase.el-with-attrs")
  expect(observation).toMatchObject({ assertionType: "buffer_state" })
  expect(observation?.host).toEqual({
    image: "OpenConsole.exe",
    executablePath: owner.executablePath,
    executableSha256: owner.executableSha256,
  })
  // The artifact still carries the pids; the observation never does.
  expect(batch.rawReplies["erase.el-with-attrs"]).toContain('"pid":7216')
  expect(JSON.stringify(observation)).not.toContain("7216")
})

// Only the region readback can decide a row from cells. Every other consumer reads pixels, so a text
// run hands it no adapter at all and it takes its own named no-capture branch instead of recording a
// pixel claim over a text frame.
it("offers a text run's adapter to cell-readback probes alone and never gates it on pixel geometry", () => {
  const refused = "the app answers no cell geometry"
  expect(captureAdapterEligible({ cellReadback: true }, "text-cells", refused)).toBe(true)
  expect(captureAdapterEligible({ cellReadback: true }, "text-cells", undefined)).toBe(true)
  expect(captureAdapterEligible({}, "text-cells", undefined)).toBe(false)
  expect(captureAdapterEligible({}, "text-cells", refused)).toBe(false)
  expect(captureAdapterEligible({ cellReadback: true }, "pixels", refused)).toBe(false)
  expect(captureAdapterEligible({ cellReadback: true }, "pixels", undefined)).toBe(true)
  expect(captureAdapterEligible({}, undefined, undefined)).toBe(true)
})

// @failure The OSC22 image path replaces Kitty's query reader or reaches an unreviewed App tuple.
// Generic capture eligibility has no subject/version boundary; exercise the actual batch wiring.
// @level l1
// @consumer Exact owned App subject -> unified capture forwarding -> OSC22 callback.
it.each([
  { kind: "term", id: "xterm", version: "411", os: "linux", allowed: true },
  // 34932 (@cto 672197f0 response 21:33): the exact 412 build every hourly xterm Linux run measures since Nov 13 is
  // admitted as a measurement route; a near version, a prefix, an absent version and another OS stay out.
  { kind: "term", id: "xterm", version: "412", os: "linux", allowed: true },
  { kind: "term", id: "xterm", version: "414", os: "linux", allowed: true },
  { kind: "term", id: "xterm", version: "413", os: "linux", allowed: false },
  { kind: "term", id: "xterm", version: "41", os: "linux", allowed: false },
  { kind: "term", id: "xterm", version: undefined, os: "linux", allowed: false },
  { kind: "term", id: "xterm", version: "412", os: "darwin", allowed: false },
  { kind: "term", id: "wezterm", version: "0-unstable-2026-10-10", os: "linux", allowed: true },
  // 34932 (@cto 1852): the exact 11-08 build the hourly runs measure is admitted; a near version, a prefix and an
  // absent version stay out.
  { kind: "term", id: "wezterm", version: "0-unstable-2026-11-08", os: "linux", allowed: true },
  { kind: "term", id: "wezterm", version: "0-unstable-2026-11-20", os: "linux", allowed: true },
  { kind: "term", id: "wezterm", version: "0-unstable-2026-12-10", os: "linux", allowed: true },
  { kind: "term", id: "wezterm", version: "0-unstable-2026-11-21", os: "linux", allowed: false },
  { kind: "term", id: "wezterm", version: "0-unstable-2026-11-09", os: "linux", allowed: false },
  { kind: "term", id: "wezterm", version: "0-unstable-2026", os: "linux", allowed: false },
  { kind: "term", id: "wezterm", version: undefined, os: "linux", allowed: false },
  { kind: "term", id: "wezterm", version: "0-unstable-2026-11-08", os: "darwin", allowed: false },
  { kind: "term", id: "wezterm", version: "0-unstable-2026-11-20", os: "darwin", allowed: false },
  // 32593: the off-window control decides Ghostty 1.4.0 and Alacritty 0.17.0; other versions stay unreviewed.
  { kind: "term", id: "ghostty", version: "1.4.0", os: "linux", allowed: true },
  { kind: "term", id: "alacritty", version: "0.17.0", os: "linux", allowed: true },
  { kind: "term", id: "ghostty", version: "1.3.1", os: "linux", allowed: false },
  { kind: "term", id: "alacritty", version: "0.16.1", os: "linux", allowed: false },
  { kind: "term", id: "kitty", version: "0.49.2", os: "linux", allowed: false },
  { kind: "mux", id: "tmux", version: "3.8", os: "linux", allowed: false },
  { kind: "term", id: "xterm", version: "411", os: "darwin", allowed: false },
] as const)("limits OSC22 image forwarding to the reviewed $id/$version/$os tuple", async (entry) => {
  verifiedBatchFixture()
  process.stdout.write = (() => true) as typeof process.stdout.write
  const definitions = ["extensions.osc22-pointer", "device.primary-da"].map((id) =>
    ALL_PROBES.find((p) => p.id === id)!,
  )
  const originals = definitions.map(({ term, termNeedsDisposable }) => ({ term, termNeedsDisposable }))
  const seen: boolean[] = []
  try {
    for (const definition of definitions) {
      // This routing-only callback performs no mutation; ownership itself is covered above.
      delete definition.termNeedsDisposable
      definition.term = async (ctx) => {
        seen.push(typeof ctx.capture === "function")
        return notTestedResult("Capture routing exercised without terminal operations", {})
      }
    }
    await runProbeBatch({
      ids: definitions.map(({ id }) => id),
      subject: { kind: entry.kind, id: entry.id, version: entry.version, os: entry.os },
      draft: {
        results: definitions.map(({ id }) => ({
          featureId: id,
          status: "probe-todo",
          attempt: { scope: "none" },
          tests: [],
        })),
      },
      ownedTerminal: geometryOwner(noGeometry),
      capture: async () => {
        throw new Error("Routing test must not capture")
      },
    })
    expect(seen).toEqual([entry.allowed, entry.allowed, true, true])
  } finally {
    definitions.forEach((definition, index) => Object.assign(definition, originals[index]!))
  }
})

it("hands no adapter to a non-cell-readback probe on a text run", async () => {
  verifiedBatchFixture()
  let reads = 0
  const written: string[] = []
  process.stdout.write = ((text: string) => {
    written.push(text)
    return true
  }) as typeof process.stdout.write
  const batch = await runProbeBatch({
    ids: ["cursor.shape"],
    captureKind: "text-cells",
    captureGeometryRefusal: "the app answers no cell geometry",
    capture: async () => {
      reads += 1
      throw new Error("a non-region probe must not be handed the text adapter")
    },
    ownedTerminal: geometryOwner(measured(24, 80)),
  })
  expect(reads).toBe(0)
  expect(batch.screenshotRefs).toEqual([])
  expect(batch.textSnapshotRefs ?? []).toEqual([])
  expect(batch.results.find((item) => item.featureId === "cursor.shape")).toMatchObject({ status: "probe-invalid" })
  expect(batch.observations.find((item) => item.featureId === "cursor.shape")?.assertionType).not.toBe("pixels")
})

// A callback that fails after its text read is a collector error about cells, not a pixel claim.
it("records a text run's collector throw as text evidence", async () => {
  verifiedBatchFixture()
  let reads = 0
  const batch = await runProbeBatch({
    ids: ["erase.el-with-attrs"],
    captureKind: "text-cells",
    captureGeometryRefusal: "the app answers no cell geometry",
    capture: async ({ role, label }) => {
      reads += 1
      if (reads > 1) throw new Error("the snapshot read failed after a frame")
      const ref = `sha256:${"e".repeat(64)}`
      return {
        frame: {
          kind: "text-cells",
          role,
          label,
          capturedAt: 1,
          ref,
          cellDigest: ref,
          frameDigest: ref,
          cellRectangle: { top: 1, left: 1, bottom: 24, right: 80 },
        },
        trace: { kind: "text-cells", retained: "snapshot.txt", source: "the terminal's own text snapshot" },
      }
    },
    ownedTerminal: geometryOwner(measured(24, 80)),
  })
  expect(batch.results.find((item) => item.featureId === "erase.el-with-attrs")).toMatchObject({
    status: "probe-invalid",
  })
})

// #34940 (@cto 28ff372f): a pixel run that also holds the qualified terminal-owned text adapter. The text fake
// answers each checkpoint from its own label: a seed, the post-sequence target and the expected frame are distinct
// screens, and `applied` says what the target shows: the expected frame (the DEC glyph drawn, the region scrolled),
// the seed (the sequence ignored) or a third screen (a wrong margin). Expected characters never enter a target read.
function mixedTextAdapter(applied: "expected" | "seed" | "other", calls: string[], fail = false): ProbeCapture {
  return async ({ featureId, role, label }) => {
    calls.push(featureId)
    if (fail) throw new Error("the terminal's text snapshot read refused")
    const step = label.split(": ").slice(1).join(": ")
    const content = label.includes("capture stability")
      ? "stable"
      : step.startsWith("post-sequence target")
        ? "edited"
        : step.startsWith("expected frame")
          ? "expected"
          : "seed"
    const phase = label.endsWith("— baseline") ? "base" : label.includes("paint witness") ? "witness" : "measured"
    const screen = content === "edited" && phase === "measured" ? applied : content
    const cells = `sha256:${createHash("sha256").update(`${screen}:${phase}`).digest("hex")}`
    const whole = `sha256:${createHash("sha256").update(`${screen}:${phase}:whole`).digest("hex")}`
    return {
      frame: {
        kind: "text-cells" as const,
        role,
        label,
        capturedAt: Date.now(),
        ref: whole,
        cellDigest: cells,
        frameDigest: whole,
        cellRectangle: { top: 1, left: 1, bottom: 24, right: 80 },
      },
      trace: { kind: "text-cells", retained: "snapshot.txt", source: "the terminal's own text snapshot" },
    }
  }
}

describe("a pixel run with a qualified text adapter (#34940)", () => {
  const claimed = ["charsets.dec-special", "scrollback.decstbm", "scrollback.decstbm-reset"] as const
  const subject = { kind: "term" as const, id: "terminal-app", version: "2.15", os: "macos" }
  // The charsets rows ask the run's decode context; answer it here so these runs neither wait on a
  // terminal reply nor leave calls on the shared mock for the once-per-run test below.
  beforeEach(() => {
    vi.mocked(measureUtf8Decoding).mockResolvedValue("utf8")
  })
  afterEach(() => {
    vi.mocked(measureUtf8Decoding).mockRestore()
  })

  // @failure A text-claimed cell row keeps the run's pixel reader (or a pixel row gets text) because the route is
  //   chosen per run, so Terminal.app's DEC-glyph and margin rows stay a pixel "third distinct frame" forever.
  it("routes admitted text-claimed rows to text cells and retains the disposable-receipt refusal", async () => {
    verifiedBatchFixture()
    process.stdout.write = (() => true) as typeof process.stdout.write
    // The manifest's textClaims are every app probe declaring textClaim "characters" (admin/versions.ts).
    const claims = ALL_PROBES.filter((p) => p.term !== null && p.textClaim === "characters").map((p) => p.id)
    expect(claims).toHaveLength(43)
    const textRows = claims.filter((id) => ALL_PROBES.find((p) => p.id === id)!.cellReadback === true)
    const ids = [...claims, "erase.el-with-attrs", "cursor.shape"]
    const definitions = ids.map((id) => ALL_PROBES.find((p) => p.id === id)!)
    const needsDisposable = new Set(
      definitions.filter((definition) => definition.termNeedsDisposable).map(({ id }) => id),
    )
    const originals = definitions.map(({ term }) => term)
    const seen: Record<string, { kind: string | undefined; cells: boolean; pixels: boolean }> = {}
    try {
      for (const definition of definitions) {
        definition.term = async (ctx) => {
          seen[definition.id] = {
            kind: ctx.captureKind,
            cells: typeof ctx.cells === "function",
            pixels: typeof ctx.capture === "function",
          }
          return notTestedResult("Capture routing exercised without terminal operations", {})
        }
      }
      const pixelCalls: string[] = []
      const run = (withText: boolean, runSubject: typeof subject) =>
        runProbeBatch({
          ids,
          capture: async () => {
            pixelCalls.push("pixels")
            throw new Error("Routing test must not capture")
          },
          ...(withText && { textCellsCapture: mixedTextAdapter("expected", []) }),
          subject: runSubject,
          ownedTerminal: geometryOwner(measured(24, 80)),
        })
      const pixelRoute = { kind: undefined, cells: false, pixels: true }
      const batch = await run(true, subject)
      expect(textRows.length).toBeGreaterThan(0)
      for (const id of claims) {
        if (needsDisposable.has(id)) {
          expect(seen[id], id).toBeUndefined()
          expect(
            batch.results.find((row) => row.featureId === id),
            id,
          ).toMatchObject({
            status: "probe-todo",
            attempt: { scope: "none" },
            reason: "Required grant missing: no verified disposable-ownership receipt was presented",
          })
          continue
        }
        expect(seen[id], id).toEqual(
          textRows.includes(id) ? { kind: "text-cells", cells: true, pixels: false } : pixelRoute,
        )
      }
      for (const id of ["erase.el-with-attrs", "cursor.shape"]) expect(seen[id], id).toEqual(pixelRoute)
      // Without the text adapter, and on another app that has a text recipe, every row keeps today's pixel route.
      for (const [withText, runSubject] of [
        [false, subject],
        [true, { ...subject, id: "iterm2", version: "3.6.11" }],
      ] as const) {
        await run(withText, runSubject)
        for (const id of ids) {
          expect(seen[id], `${runSubject.id} ${id}`).toEqual(needsDisposable.has(id) ? undefined : pixelRoute)
        }
      }
      expect(pixelCalls).toEqual([])
    } finally {
      definitions.forEach((definition, index) => (definition.term = originals[index]!))
    }
  })

  // @failure A run-wide pixel geometry refusal also withholds the text reader, or erases the pixel rows' refusal.
  it("keeps the text reader for claimed rows when pixel geometry was refused, and the refusal for pixel rows", async () => {
    verifiedBatchFixture()
    process.stdout.write = (() => true) as typeof process.stdout.write
    const textCalls: string[] = []
    const pixelCalls: string[] = []
    const refusal = "the app answers no cell geometry"
    const batch = await runProbeBatch({
      ids: ["charsets.dec-special", "erase.el-with-attrs"],
      captureGeometryRefusal: refusal,
      capture: async ({ featureId }) => {
        pixelCalls.push(featureId)
        throw new Error("a refused pixel route must not be read")
      },
      textCellsCapture: mixedTextAdapter("expected", textCalls),
      subject,
      ownedTerminal: geometryOwner(measured(24, 80)),
    })
    expect(pixelCalls).toEqual([])
    expect(new Set(textCalls)).toEqual(new Set(["charsets.dec-special"]))
    expect(batch.observations.find((item) => item.featureId === "charsets.dec-special")).toMatchObject({
      outcome: "supported",
      assertionType: "buffer_state",
    })
    const pixelRow = batch.results.find((item) => item.featureId === "erase.el-with-attrs")
    expect(pixelRow?.status).not.toBe("supported")
    expect(JSON.stringify(pixelRow)).toContain(refusal)
    expect(batch.screenshotRefs).toEqual([])
    expect(batch.textSnapshotRefs?.length).toBeGreaterThan(0)
  })

  // @failure Windows Terminal's picture run reads the claimed rows from pixels, so a Sixel picture and the text results
  //   never come from the same run (#45872), or another Windows app gets a text route its run never installed.
  it.each([
    ["windows-terminal", "windows", true],
    ["wezterm", "windows", false],
    ["windows-terminal", "macos", false],
  ] as const)("reads a claimed row of %s on %s as text: %s", async (id, os, asText) => {
    verifiedBatchFixture()
    process.stdout.write = (() => true) as typeof process.stdout.write
    const textCalls: string[] = []
    const pixelCalls: string[] = []
    await runProbeBatch({
      ids: ["charsets.dec-special"],
      capture: async ({ featureId }) => {
        pixelCalls.push(featureId)
        throw new Error("pixel route")
      },
      textCellsCapture: mixedTextAdapter("expected", textCalls),
      subject: { kind: "term", id, version: "1.25.1", os },
      ownedTerminal: geometryOwner(measured(24, 80)),
    })
    expect(textCalls.length > 0).toBe(asText)
    if (asText) expect(pixelCalls).toEqual([])
  })

  // @failure A failed selected text read is labelled a screenshot error, or the row quietly retries on pixels.
  it("attributes a throwing selected text reader to buffer_state and never reads pixels", async () => {
    verifiedBatchFixture()
    process.stdout.write = (() => true) as typeof process.stdout.write
    const pixelCalls: string[] = []
    const batch = await runProbeBatch({
      ids: ["charsets.dec-special"],
      capture: async ({ featureId }) => {
        pixelCalls.push(featureId)
        throw new Error("a text-routed row must not fall back to pixels")
      },
      textCellsCapture: mixedTextAdapter("expected", [], true),
      subject,
      ownedTerminal: geometryOwner(measured(24, 80)),
    })
    expect(pixelCalls).toEqual([])
    const observation = batch.observations.find((item) => item.featureId === "charsets.dec-special")
    expect(observation).toMatchObject({ outcome: "error", assertionType: "buffer_state" })
    expect(observation?.note).toContain("text snapshot read refused")
    expect(batch.screenshotRefs).toEqual([])
  })

  // @failure A mixed run's text-decided row stays Supported without a passing qualification, its pixel row loses
  //   the refusal, or the strict draft reader drops one of the two reference lists.
  it("holds a mixed run's text row to the qualification and keeps both reference lists through the reader", async () => {
    verifiedBatchFixture()
    process.stdout.write = (() => true) as typeof process.stdout.write
    const refusal = "the app answers no cell geometry"
    const batch = await runProbeBatch({
      ids: ["charsets.dec-special", "erase.el-with-attrs"],
      captureGeometryRefusal: refusal,
      capture: async () => {
        throw new Error("a refused pixel route must not be read")
      },
      textCellsCapture: mixedTextAdapter("expected", []),
      subject,
      ownedTerminal: geometryOwner(measured(24, 80)),
    })
    const textClaims = ALL_PROBES.filter((p) => p.term !== null && p.textClaim === "characters").map((p) => p.id)
    const claimedManifest = { ...manifest, textClaims, textQualification: TEXT_QUALIFICATION_SPEC }
    const pixelBefore = batch.results.find((row) => row.featureId === "erase.el-with-attrs")
    expect(batch.results.find((row) => row.featureId === "charsets.dec-special")?.status).toBe("supported")
    for (const [attempt, status, reason] of [
      [undefined, "probe-todo", "Text qualification has not been attempted"],
      [{ scope: "probe" as const, startedAt: "2026-09-28T00:00:00.000Z" }, "probe-invalid", undefined],
    ] as const) {
      const run = asRun(batch, claimedManifest) as CapturedRunDraft
      run.subject = { ...run.subject!, id: "terminal-app", version: "2.15", os: "macos" }
      run.intendedSubject = { kind: "term", id: "terminal-app" }
      recordTextQualificationTests(run, claimedManifest, new Map(), attempt)
      const textRow = run.results.find((row) => row.featureId === "charsets.dec-special")
      expect(textRow?.status, status).toBe(status)
      if (reason) expect(textRow?.reason).toBe(reason)
      expect(
        run.results.find((row) => row.featureId === "erase.el-with-attrs"),
        status,
      ).toEqual(pixelBefore)
      const decoded = decodeCollectorDraft("mixed.json", JSON.stringify(run), claimedManifest, sourceRevision).run
      expect(decoded.results.find((row) => row.featureId === "charsets.dec-special")?.status).toBe(status)
      expect(decoded.textSnapshotRefs).toEqual(batch.textSnapshotRefs)
      expect(decoded.screenshotRefs).toEqual(batch.screenshotRefs)
      expect(JSON.stringify(decoded.results.find((row) => row.featureId === "erase.el-with-attrs"))).toContain(refusal)
    }
  })

  // @failure The text route decides a DEC glyph from the literal seed, or an ignored or wrong margin as scrolled.
  it.each([
    ["expected", "supported"],
    ["seed", "unsupported"],
    ["other", "inconclusive"],
  ] as const)("grades each claimed row from its own text reads when the target shows %s", async (applied, outcome) => {
    verifiedBatchFixture()
    process.stdout.write = (() => true) as typeof process.stdout.write
    const textCalls: string[] = []
    const batch = await runProbeBatch({
      ids: [...claimed],
      capture: async () => {
        throw new Error("a text-routed row must not read pixels")
      },
      textCellsCapture: mixedTextAdapter(applied, textCalls),
      subject,
      ownedTerminal: geometryOwner(measured(24, 80)),
    })
    for (const id of claimed) {
      expect(textCalls, id).toContain(id)
      const observation = batch.observations.find((item) => item.featureId === id)
      expect(observation, id).toMatchObject({ outcome, assertionType: "buffer_state" })
      expect(
        observation?.frames?.every((frame) => frame.kind === "text-cells"),
        id,
      ).toBe(true)
    }
  })
})

// The public inline runner must put both callback writes and nested CPR queries on its selected TTY.
it("uses the injected TTY for callback writes, columns, and nested cursor queries", async () => {
  verifiedBatchFixture()
  // Qualify disposable ownership without changing the selected TTY or its recorded traffic.
  vi.spyOn(terminalOwnership, "ownedTerminalProcessBasisFor").mockReturnValue({
    basis: "owned disposable regression process",
    scope: "process",
  })
  const definition = ALL_PROBES.find((item) => item.id === "text.wrap")!
  const original = definition.termNeedsGeometry
  definition.termNeedsGeometry = true
  const writes: string[] = []
  const cursorReplies = ["\x1b[1;1R", "\x1b[1;12R", "\x1b[2;2R"]
  const out = {
    columns: 12,
    write(chunk: string) {
      writes.push(chunk)
      if (chunk === "\x1b[?7$p\x1b[c") process.stdin.emit("data", Buffer.from("\x1b[?7;1$y\x1b[?62c"))
      if (chunk === "\x1b[6n") {
        const reply = cursorReplies.shift()
        if (reply) process.stdin.emit("data", Buffer.from(reply))
      }
      return true
    },
  } as unknown as NodeJS.WriteStream
  process.stdout.write = (() => {
    throw new Error("probe traffic reached stdout")
  }) as typeof process.stdout.write

  let batch: Awaited<ReturnType<typeof runProbeBatch>>
  try {
    batch = await runProbeBatch({
      ids: ["text.wrap"],
      out,
      geometryCorroboration: {
        status: "silent",
        query: {
          sequence: "\x1b[18t",
          outbound: "\x1b[18t\x1b[c",
          reason: "sentinel",
          raw: "\x1b[?62c",
          rawBase64: Buffer.from("\x1b[?62c").toString("base64"),
        },
      },
      ownedTerminal: geometryOwner(measured(24, 12)),
    })
  } finally {
    definition.termNeedsGeometry = original
  }
  expect(writes).toEqual([
    "\x1b[?7$p\x1b[c",
    "\x1b[1;1H",
    "\x1b[6n",
    "\x1b[1;1H\x1b[2K",
    "W".repeat(11),
    "\x1b[6n",
    "\x1b[1;1H\x1b[2K",
    `${"W".repeat(12)}X`,
    "\x1b[6n",
  ])
  expect(batch.observations.find((item) => item.featureId === "text.wrap")).toMatchObject({
    outcome: "supported",
    assertionType: "query_reply",
  })
  expect(batch.ungradedDiagnostics["text.wrap"]).toBeUndefined()
  expect(JSON.parse(batch.rawReplies["collector.geometry"]!)).toMatchObject({ corroboration: { status: "silent" } })
  const trace = JSON.parse(batch.rawReplies["text.wrap"]!) as { writes: string[]; queries: Array<{ sequence: string }> }
  expect(trace.writes).toEqual([
    "\x1b[1;1H",
    "\x1b[1;1H\x1b[2K",
    "W".repeat(11),
    "\x1b[1;1H\x1b[2K",
    `${"W".repeat(12)}X`,
  ])
  expect(trace.queries).toMatchObject([
    { sequence: "\x1b[?7$p\x1b[c" },
    { sequence: "\x1b[6n" },
    { sequence: "\x1b[6n" },
    { sequence: "\x1b[6n" },
  ])
})

it("binds an explicit DA1 observation to exact outbound and reply bytes", async () => {
  const received = Buffer.from([0xff, ...Buffer.from("\x1b[?62;4c")])
  process.stdout.write = (() => {
    process.stdin.emit("data", received)
    return true
  }) as typeof process.stdout.write
  const batch = await runProbeBatch({ ids: ["device.primary-da"] })
  expect(batch.observations).toEqual([
    expect.objectContaining({
      featureId: "device.primary-da",
      outcome: "supported",
      assertionType: "query_reply",
      rawReplyRef: "device.primary-da",
    }),
  ])
  expect(batch.assertions).toEqual([
    expect.objectContaining({ featureId: "device.primary-da", kind: "positive", rawReplyRef: "device.primary-da" }),
  ])
  expect(batch.ungradedDiagnostics["device.primary-da"]).toBeUndefined()
  expect(batch.suiteComplete).toBe(false)
  expect(batch.rawReplies["device.primary-da"]).toBe(received.toString())
  const trace = JSON.parse(batch.rawReplies["device.primary-da.trace"]!) as {
    queries: Array<{ sequence: string; reason: string; rawBase64: string }>
  }
  expect(trace.queries).toMatchObject([{ sequence: "\x1b[c", reason: "reply", rawBase64: received.toString("base64") }])
})

it("keeps the reply trace when stdin emits outside the callback's async context", async () => {
  let wrote: (() => void) | undefined
  const outbound = new Promise<void>((resolve) => {
    wrote = resolve
  })
  process.stdout.write = (() => {
    wrote?.()
    return true
  }) as typeof process.stdout.write
  const pending = runProbeBatch({ ids: ["device.primary-da"] })
  await outbound
  process.stdin.emit("data", Buffer.from("\x1b[?62;4c"))
  const batch = await pending
  const trace = JSON.parse(batch.rawReplies["device.primary-da.trace"]!) as {
    events: Array<{ kind: string; sequence: string }>
  }
  expect(trace.events).toMatchObject([{ kind: "query", sequence: "\x1b[c" }])
})

it("records an opted-in query callback exception as collector error, never support", async () => {
  process.stdout.write = (() => {
    throw new Error("TTY write failed")
  }) as typeof process.stdout.write
  const batch = await runProbeBatch({ ids: ["device.primary-da"] })
  expect(batch.results.filter((result) => ["device.primary-da"].includes(result.featureId))).toMatchObject([
    { status: "probe-invalid", featureId: "device.primary-da", reason: "TTY write failed" },
  ])
  expect(batch.ungradedDiagnostics["device.primary-da"]).toMatchObject({
    kind: "collector-error",
    message: "TTY write failed",
  })
  expect(batch.suiteComplete).toBe(false)
})

it("retains a generated region callback's early write failure as a collector error", async () => {
  verifiedBatchFixture()
  const definition = ALL_PROBES.find((item) => item.id === "editing.insert-chars")!
  process.stdout.write = (() => {
    throw new Error("Region TTY write failed")
  }) as typeof process.stdout.write
  const batch = await runProbeBatch({
    ids: [definition.id],
    ownedTerminal: geometryOwner(measured(24, 80)),
    capture: async () => {
      throw new Error("A frame cannot precede the failed region write")
    },
  })
  expect(batch.results.filter((result) => [definition.id].includes(result.featureId))).toMatchObject([
    { status: "probe-invalid", featureId: definition.id, reason: "Region TTY write failed" },
  ])
  expect(batch.ungradedDiagnostics[definition.id]).toMatchObject({ kind: "collector-error" })
  expect(batch.suiteComplete).toBe(false)
})

it("does not use a headless-only marker to grade an app callback exception", async () => {
  const definition = ALL_PROBES.find((item) => item.id === "device.primary-da")!
  const originalApp = definition.termAssertionType
  const originalHeadless = definition.libAssertionType
  definition.termAssertionType = undefined
  definition.libAssertionType = "buffer_state"
  process.stdout.write = (() => {
    throw new Error("App TTY write failed")
  }) as typeof process.stdout.write
  try {
    const batch = await runProbeBatch({ ids: [definition.id] })
    expect(batch.observations).toEqual([])
    expect(batch.assertions).toEqual([])
    expect(batch.ungradedDiagnostics).toEqual({
      [definition.id]: { kind: "collector-error", name: "Error", message: "App TTY write failed" },
    })
  } finally {
    definition.termAssertionType = originalApp
    definition.libAssertionType = originalHeadless
  }
})

// A covered window, or one left in another size, would be measured by every row that follows (@cto 3acd596a, 1fefd874).
it.each([POINTER_OVER_OTHER_WINDOW, WINDOW_SIZE_LOST])("ends the batch instead of grading the row: %s", async (state) => {
  verifiedBatchFixture()
  const probes = ALL_PROBES.filter((probe) => probe.term && !probe.termNeedsGeometry).slice(0, 2)
  const originals = probes.map((probe) => ({ probe, term: probe.term }))
  const after = vi.fn(async () => ({ pass: true, observation: { outcome: "supported", assertionType: "query_reply" } }) as const)
  try {
    probes[0]!.term = async () => {
      throw new Error(`macOS input: ${state}: window 9`)
    }
    probes[1]!.term = after
    const run = runProbeBatch({
      ids: probes.map((probe) => probe.id),
      subject: { kind: "term", id: "iterm2", os: "macos" },
      ownedTerminal: geometryOwner(measured(24, 80)),
    })
    await expect(run).rejects.toThrow(state)
    expect(after).not.toHaveBeenCalled()
  } finally {
    for (const { probe, term } of originals) probe.term = term
  }
})

// A live fixture must bind its independent X11 events to the same feature trace, after pixel checkpoints.
it.each(["start", "read", "write"])(
  "keeps a transient clipboard %s custody refusal and stops the batch",
  async (site) => {
    verifiedBatchFixture()
    const refusal = new Error(`clipboard ${site} custody lost once`)
    let phase = "idle",
      refused = false
    const assertOwned = async () => {
      if (phase === site && !refused) {
        refused = true
        throw refusal
      }
    }
    const probes = ALL_PROBES.filter(
      (probe) => probe.term && probe.termNeedsGeometry && !probe.termNeedsDisposable,
    ).slice(0, 2)
    expect(probes).toHaveLength(2)
    const callbacks = vi.fn()
    const readGeometry = vi.fn(async () => measured(24, 80))
    const originals = probes.map((probe) => ({ probe, term: probe.term }))
    try {
      probes[0]!.term = async (probeSource) => {
        callbacks()
        return probeSource.withClipboardFixture!(async (fixture) => {
          await fixture.readText()
          await fixture.writeText("fixture")
          return { pass: true, observation: { outcome: "supported", assertionType: "query_reply" } }
        })
      }
      probes[1]!.term = async () => {
        callbacks()
        return { pass: true, observation: { outcome: "supported", assertionType: "query_reply" } }
      }
      await expect(
        runProbeBatch({
          ids: probes.map((probe) => probe.id),
          ownedTerminal: {
            ...geometryOwner(measured(24, 80)),
            readGeometry,
            clipboard: {
              profile: "allow",
              config: "fixture",
              permissions: "fixture",
              summary: "{}",
              assertOwned,
              readTitle: async () => {
                throw new Error("This clipboard fixture has no title reader")
              },
              dispose: async () => {},
              async withClipboardFixture(work, _trace, verify) {
                try {
                  phase = "start"
                  await verify()
                  return await work({
                    readText: async () => {
                      phase = "read"
                      await verify()
                      return "fixture"
                    },
                    writeText: async () => {
                      phase = "write"
                      await verify()
                    },
                  })
                } finally {
                  phase = "idle"
                }
              },
            },
          },
        }),
      ).rejects.toBe(refusal)
      expect(callbacks).toHaveBeenCalledTimes(1)
      // The catch must stop before the next probe's geometry callback, not only at the final check.
      expect(readGeometry).toHaveBeenCalledTimes(2)
    } finally {
      originals.forEach(({ probe, term }) => {
        probe.term = term
      })
    }
  },
)

it("#44175: the text-colour rows run after every other picture row, before the clipboard and consent rows", () => {
  const ids = selectAppProbes().selected.map((probe) => probe.id)
  expect(ids.slice(ids.indexOf("extensions.osc110-reset-fg"))).toEqual([
    "extensions.osc110-reset-fg",
    "extensions.osc30001-color-stack-push",
    "extensions.osc30101-color-stack-pop",
    "extensions.osc52-clipboard",
    "extensions.osc52-write",
    "extensions.osc52-read",
    "modes.deccolm",
    "editing.decrqcra",
    "extensions.iterm2-images",
  ])
})

it("reads iTerm2's clipboard after everything else, and runs iTerm2's text-colour rows after orderedConsent (#34529 Piece 23)", () => {
  const order = (app?: string, ids?: string[]) => selectAppProbes(ids, app).selected.map((probe) => probe.id)
  expect(order("iterm2").slice(-9)).toEqual([
    "extensions.osc52-write",
    "modes.deccolm",
    "editing.decrqcra",
    "extensions.iterm2-images",
    "extensions.osc110-reset-fg",
    "extensions.osc30001-color-stack-push",
    "extensions.osc30101-color-stack-pop",
    "extensions.osc52-clipboard",
    "extensions.osc52-read",
  ])
  expect(order("iterm2").toSorted()).toEqual(order().toSorted())
  expect(order("ghostty")).toEqual(order())
  const own = ["extensions.osc52-read", "extensions.osc110-reset-fg", "extensions.iterm2-images", "sgr.bold"]
  expect(order("iterm2", own)).toEqual([
    "sgr.bold",
    "extensions.iterm2-images",
    "extensions.osc110-reset-fg",
    "extensions.osc52-read",
  ])
  expect(order("ghostty", own)).toEqual([
    "sgr.bold",
    "extensions.osc110-reset-fg",
    "extensions.osc52-read",
    "extensions.iterm2-images",
  ])
})

it("#44175: a text colour left behind refuses every later picture by name, and rows without pictures go on", async () => {
  verifiedBatchFixture()
  const reason = "extensions.osc110-reset-fg set the text color and could not show that it was put back: fixture"
  const ids = ["extensions.osc110-reset-fg", "extensions.osc30001-color-stack-push", "editing.decrqcra"]
  const definitions = ids.map((id) => ALL_PROBES.find((item) => item.id === id)!)
  const originals = definitions.map((definition) => ({ ...definition }))
  const seen: Array<{ capture: boolean; refusal: string | undefined }> = []
  let preparations = 0
  process.stdout.write = (() => true) as typeof process.stdout.write
  try {
    for (const [index, definition] of definitions.entries()) {
      delete definition.termNeedsGeometry
      delete definition.termNeedsDisposable
      definition.termWrites = "query"
      definition.term = async (source) => {
        seen.push({ capture: source.capture !== undefined, refusal: source.captureGeometryRefusal })
        // The full reset would normally earn a new calibration; the colour left behind must outlive it.
        if (index === 0) source.write("\x1bc")
        if (index === 0) source.refuseLaterCaptures?.(reason)
        return index === 2
          ? { pass: true, observation: { outcome: "supported", assertionType: "query_reply" } }
          : { pass: false, tests: [{ id: "criterion", status: "probe-todo", reason: "fixture" }] }
      }
    }
    const batch = await runProbeBatch({
      ids,
      ownedTerminal: geometryOwner(measured(24, 80)),
      capture: async () => {
        throw new Error("no fixture row takes a picture")
      },
      prepareCapture: async ({ source }) => {
        preparations++
        source.captureGeometry = {
          geometry: { cellWidth: 8, cellHeight: 16, textWidth: 640, textHeight: 384 },
          source: "measured by complete raster calibration",
        }
      },
    })
    // Each row runs once live and once from its own call log, so the hook's call replays too.
    expect(seen).toEqual([
      { capture: true, refusal: undefined },
      { capture: true, refusal: undefined },
      { capture: false, refusal: reason },
      { capture: false, refusal: reason },
      { capture: false, refusal: reason },
      { capture: false, refusal: reason },
    ])
    expect(preparations).toBe(1)
    expect(batch.results.find((result) => result.featureId === ids[2])?.status).toBe("supported")
  } finally {
    definitions.forEach((definition, index) => Object.assign(definition, originals[index]))
  }
})

it("stops the batch when modes.deccolm leaves a different stty size", async () => {
  verifiedBatchFixture()
  const deccolm = ALL_PROBES.find((probe) => probe.id === "modes.deccolm")
  // Pick a geometry probe scheduled AFTER modes.deccolm (#39042 moved deccolm into consentOrder).
  const next = ALL_PROBES.find((probe) => probe.id === "extensions.iterm2-images")
  if (!deccolm?.term || !next?.term) throw new Error("missing geometry probes")
  const original = { term: deccolm.term, disposable: deccolm.termNeedsDisposable, next: next.term }
  const calls: string[] = []
  let reads = 0
  const readGeometry = vi.fn(async () => {
    reads += 1
    return reads === 1 ? measured(30, 120) : measured(30, 80)
  })
  try {
    deccolm.termNeedsDisposable = undefined
    deccolm.term = async () => {
      calls.push(deccolm.id)
      return { pass: true, observation: { outcome: "supported", assertionType: "query_reply" } }
    }
    next.term = async () => {
      calls.push(next.id)
      return { pass: true, observation: { outcome: "supported", assertionType: "query_reply" } }
    }
    const batch = await runProbeBatch({
      ids: [deccolm.id, next.id],
      ownedTerminal: geometryOwner(measured(30, 120), readGeometry),
    })
    expect(calls).toEqual(["modes.deccolm", "modes.deccolm"])
    expect(readGeometry).toHaveBeenCalledTimes(2)
    // Read back as a stored run: as "probe-invalid" without an attempt this row cost Windows run 51372567028 all 278 (#44173).
    const { run } = decodeCollectorDraft("size-left.json", JSON.stringify(asRun(batch)), manifest, sourceRevision)
    expect(run.results.find((result) => result.featureId === next.id)).toMatchObject({
      status: "probe-todo",
      reason:
        "Not run, because the window kept a different size after the 80/132-column test (modes.deccolm): 30x80 instead of 30x120",
    })
  } finally {
    deccolm.term = original.term
    deccolm.termNeedsDisposable = original.disposable
    next.term = original.next
  }
})

/**
 * The OS word a Mac run records, taken from production's own function rather than typed here (#31741):
 * serve.ts builds the subject from `terminal.os`, which detectOS() produces. The old gate compared this
 * word against the literal "darwin", so a fixture-free test could keep it green while it admitted nothing.
 */
const MACOS = (() => {
  const platform = vi.spyOn(process, "platform", "get").mockReturnValue("darwin")
  try {
    return detectOS()
  } finally {
    platform.mockRestore()
  }
})()

it("#31741 builds a Mac subject from the producer's os word, not the darwin literal", () => {
  expect(MACOS).toBe("macos")
  expect(MACOS).not.toBe("darwin")
})

const defaultClipboardCases: Array<{
  name: string
  featureId?: string
  profile?: ClipboardAdapter["profile"]
  subject?: { kind: "term" | "lib" | "mux"; id: string; os: string }
  targetless?: boolean
  mismatched?: boolean
  unowned?: boolean
  attached?: boolean | "terminal-only" | "clipboard-only"
  attachedMux?: "tmux" | "screen" | "zellij" | "herdr"
  refuseWrite?: boolean
  nullMode2004?: boolean
  pasteboard?: "darwin" | "windows"
  menuPaste?: boolean
  /** The app's own Command-V on a rented Mac (#34529). */
  macPaste?: boolean
  /** The app the recorded pasteboard belongs to; defaults to the subject's own id. */
  pasteboardApp?: string
  /** The declined row must name these, instead of claiming the run had no fixture (#31741). */
  expectRefusalNames?: readonly string[]
  /** The receipt owns no PRIMARY baseline, so a PRIMARY route must refuse loudly. */
  noPrimary?: boolean
  /** What the app's own documentation says a read does as shipped. */
  readDefault?: "ask" | "deny" | "absent"
  /** Another row of the same run. */
  beside?: string
  /** The app is asked, its question stays unanswered, and the row stays open. */
  asks?: boolean
  eligible: boolean
}> = [
  { name: "direct Kitty default paste", eligible: true },
  {
    name: "direct Alacritty default paste",
    subject: { kind: "term", id: "alacritty", os: "linux" },
    eligible: true,
  },
  {
    name: "direct Ghostty default paste",
    subject: { kind: "term", id: "ghostty", os: "linux" },
    eligible: true,
  },
  {
    name: "direct WezTerm default paste",
    subject: { kind: "term", id: "wezterm", os: "linux" },
    eligible: true,
  },
  {
    name: "direct xterm default paste through owned PRIMARY and Shift+Insert",
    subject: { kind: "term", id: "xterm", os: "linux" },
    eligible: true,
  },
  {
    name: "direct xterm default paste refuses when the receipt owns no PRIMARY",
    subject: { kind: "term", id: "xterm", os: "linux" },
    noPrimary: true,
    eligible: false,
  },
  {
    name: "unreviewed Linux app default paste stays gated",
    subject: { kind: "term", id: "foot", os: "linux" },
    eligible: false,
  },
  {
    name: "verified tmux default paste",
    subject: { kind: "mux", id: "tmux", os: "linux", outerTerminal: "kitty" },
    attachedMux: "tmux",
    eligible: true,
  },
  {
    name: "verified Screen default paste with blind 2004 setup",
    subject: { kind: "mux", id: "screen", os: "linux", outerTerminal: "kitty" },
    attachedMux: "screen",
    nullMode2004: true,
    eligible: true,
  },
  // #34529: both were refused by name, although the launcher proves their attachment like the other two.
  ...(["zellij", "herdr"] as const).flatMap((id) =>
    ["extensions.clipboard-paste", "modes.bracketed-paste", "extensions.osc52-write"].map((featureId) => ({
      name: `verified ${id} default ${featureId}`,
      featureId,
      subject: { kind: "mux" as const, id, os: "linux", outerTerminal: "kitty" },
      attachedMux: id,
      // Zellij answers nothing about mode 2004 (run f6a218a1), so there it is set blind, as for Screen.
      nullMode2004: id === "zellij",
      eligible: true,
    })),
  ),
  { name: "default OSC52 write", featureId: "extensions.osc52-write", eligible: true },
  {
    name: "default OSC52 write on other Linux app",
    featureId: "extensions.osc52-write",
    subject: { kind: "term", id: "ghostty", os: "linux" },
    eligible: true,
  },
  {
    name: "default OSC52 write on xterm refusing write",
    featureId: "extensions.osc52-write",
    subject: { kind: "term", id: "xterm", os: "linux" },
    refuseWrite: true,
    eligible: true,
  },
  {
    name: "verified tmux default OSC52 write",
    featureId: "extensions.osc52-write",
    subject: { kind: "mux", id: "tmux", os: "linux" },
    attachedMux: "tmux",
    refuseWrite: true,
    eligible: true,
  },
  {
    name: "verified Screen default OSC52 write",
    featureId: "extensions.osc52-write",
    subject: { kind: "mux", id: "screen", os: "linux" },
    attachedMux: "screen",
    refuseWrite: true,
    eligible: true,
  },
  {
    name: "verified tmux default OSC52 read",
    featureId: "extensions.osc52-read",
    subject: { kind: "mux", id: "tmux", os: "linux" },
    attachedMux: "tmux",
    refuseWrite: true,
    eligible: true,
  },
  {
    name: "verified Screen default OSC52 read",
    featureId: "extensions.osc52-read",
    subject: { kind: "mux", id: "screen", os: "linux" },
    attachedMux: "screen",
    refuseWrite: true,
    eligible: true,
  },
  {
    name: "verified tmux default OSC52 roundtrip",
    featureId: "extensions.osc52-clipboard",
    subject: { kind: "mux", id: "tmux", os: "linux" },
    attachedMux: "tmux",
    refuseWrite: true,
    eligible: true,
  },
  {
    name: "verified Screen default OSC52 roundtrip",
    featureId: "extensions.osc52-clipboard",
    subject: { kind: "mux", id: "screen", os: "linux" },
    attachedMux: "screen",
    refuseWrite: true,
    eligible: true,
  },
  ...["kitty", "ghostty", "alacritty", "wezterm", "xterm"].flatMap((id) => [
    {
      name: `default OSC52 read stays gated on ${id}`,
      featureId: "extensions.osc52-read",
      subject: { kind: "term" as const, id, os: "linux" },
      eligible: false,
    },
    {
      name: `default OSC52 roundtrip stays gated on ${id}`,
      featureId: "extensions.osc52-clipboard",
      subject: { kind: "term" as const, id, os: "linux" },
      eligible: false,
    },
  ]),
  // #44175 (@cto 145a7517): the read is asked as shipped, and silence is a no, only where the documentation says off.
  ...["alacritty", "xterm"].map((id) => ({
    name: `default OSC52 read on ${id}, whose documentation turns reading off`,
    featureId: "extensions.osc52-read",
    subject: { kind: "term" as const, id, os: "linux" },
    readDefault: "deny" as const,
    refuseWrite: true,
    eligible: true,
  })),
  {
    name: "default OSC52 roundtrip where the documentation turns reading off",
    featureId: "extensions.osc52-clipboard",
    subject: { kind: "term", id: "alacritty", os: "linux" },
    readDefault: "deny",
    eligible: false,
  },
  ...(["ask", "absent"] as const).map((readDefault) => ({
    name: `default OSC52 read beside another row where the documented default is ${readDefault}`,
    featureId: "extensions.osc52-read",
    subject: { kind: "term" as const, id: "kitty", os: "linux" },
    readDefault,
    beside: "device.primary-da",
    eligible: false,
  })),
  // #34529: only alone, because an open question could cover another row's picture.
  {
    name: "default OSC52 read alone where the documented default is absent",
    featureId: "extensions.osc52-read",
    subject: { kind: "term", id: "wezterm", os: "linux" },
    readDefault: "absent",
    eligible: false,
  },
  {
    name: "default OSC52 read alone, which puts Ghostty's own question on screen",
    featureId: "extensions.osc52-read",
    subject: { kind: "term", id: "ghostty", os: "linux" },
    readDefault: "ask",
    asks: true,
    expectRefusalNames: ["default asks the user; the prompt was not answered"],
    eligible: false,
  },
  {
    name: "unverified mux subject without attachment proof",
    subject: { kind: "mux", id: "tmux", os: "linux" },
    eligible: false,
  },
  {
    name: "default OSC52 write on unverified mux subject",
    featureId: "extensions.osc52-write",
    subject: { kind: "mux", id: "tmux", os: "linux" },
    eligible: false,
  },
  {
    name: "mux subject with mismatched attachment proof",
    subject: { kind: "mux", id: "screen", os: "linux" },
    attachedMux: "tmux",
    eligible: false,
  },
  {
    // #33058 (@cto d0e1a960): Screen answers no 2004 mode report, so the row is decided by the same
    // disposable paste read as clipboard-paste.
    name: "Screen modes.bracketed-paste decides by the disposable paste effect read",
    featureId: "modes.bracketed-paste",
    subject: { kind: "mux", id: "screen", os: "linux", outerTerminal: "kitty" },
    attachedMux: "screen",
    nullMode2004: true,
    eligible: true,
  },
  // #44175 11 (@cpo/term): the mux paste route presses Kitty's own key, so it exists only when the terminal around
  // the mux is Kitty. A tmux over xterm must come back "not tested", never invalid: an invalid attempt would
  // withdraw the good result the same mux got inside Kitty.
  {
    name: "tmux inside xterm gets no paste route for extensions.clipboard-paste",
    featureId: "extensions.clipboard-paste",
    subject: { kind: "mux", id: "tmux", os: "linux", outerTerminal: "xterm" },
    attachedMux: "tmux",
    eligible: false,
    expectedStatus: "probe-todo",
    expectRefusalNames: ["tmux ran inside a terminal", "pasting wasn't tested"],
  },
  {
    name: "tmux inside xterm gets no paste route for modes.bracketed-paste",
    featureId: "modes.bracketed-paste",
    subject: { kind: "mux", id: "tmux", os: "linux", outerTerminal: "xterm" },
    attachedMux: "tmux",
    eligible: false,
    expectedStatus: "probe-todo",
  },
  {
    name: "tmux inside Kitty still presses its paste key",
    featureId: "extensions.clipboard-paste",
    subject: { kind: "mux", id: "tmux", os: "linux", outerTerminal: "kitty" },
    attachedMux: "tmux",
    eligible: true,
  },
  ...["alacritty", "ghostty", "kitty", "wezterm", "xterm"].map((id) => ({
    // #44175 8: a direct Linux program's paste key serves both paste tests, not only extensions.clipboard-paste.
    name: `direct Linux ${id} gives modes.bracketed-paste its clipboard`,
    featureId: "modes.bracketed-paste",
    subject: { kind: "term" as const, id, os: "linux" },
    eligible: true,
  })),
  {
    name: "a direct Linux program with no reviewed paste route gets no clipboard",
    featureId: "modes.bracketed-paste",
    subject: { kind: "term" as const, id: "cursor", os: "linux" },
    eligible: false,
    expectedStatus: "probe-todo",
  },
  { name: "library subject", subject: { kind: "lib", id: "kitty", os: "linux" }, eligible: false },
  { name: "other OS", subject: { kind: "term", id: "kitty", os: "darwin" }, eligible: false },
  {
    // #31741: the OS word is the producer's (`macos`), never a hand-typed `darwin` — that literal is
    // what let this gate read as working while admitting nothing in production.
    name: "hosted darwin OSC52 write under the producer's os spelling",
    featureId: "extensions.osc52-write",
    subject: { kind: "term", id: "iterm2", os: MACOS },
    pasteboard: "darwin" as const,
    eligible: true,
  },
  {
    // A pasteboard built for cmux must not admit an iTerm2 run: the binding is the field, not the sentence.
    name: "hosted darwin pasteboard recorded for another app",
    featureId: "extensions.osc52-write",
    subject: { kind: "term", id: "iterm2", os: MACOS },
    pasteboard: "darwin" as const,
    pasteboardApp: "cmux",
    expectRefusalNames: ["belongs to", "cmux", "not to the run subject", "iterm2"],
    eligible: false,
  },
  ...["extensions.clipboard-paste", "modes.bracketed-paste"].map((featureId) => ({
    name: `hosted console menu for ${featureId}`,
    featureId,
    subject: { kind: "term" as const, id: "conhost", os: "windows" },
    pasteboard: "windows" as const,
    menuPaste: true,
    targetless: true,
    eligible: true,
  })),
  // Terminal.app and Warp answer nothing about mode 2004, so there it is set blind, as for Screen (#34529).
  ...["iterm2", "terminal-app", "warp", "cmux", "cursor", "com.microsoft.VSCode"].flatMap((id) =>
    ["extensions.clipboard-paste", "modes.bracketed-paste"].map((featureId) => ({
      name: `rented Mac, ${id}, Command-V for ${featureId}`,
      featureId,
      subject: { kind: "term" as const, id, os: MACOS },
      pasteboard: "darwin" as const,
      macPaste: true,
      nullMode2004: id === "terminal-app" || id === "warp",
      targetless: true,
      eligible: true,
    })),
  ),
  {
    name: "rented Mac, an app whose paste key nobody read",
    subject: { kind: "term", id: "alacritty", os: MACOS },
    pasteboard: "darwin",
    macPaste: true,
    targetless: true,
    eligible: false,
    expectRefusalNames: ["reviewed", "paste"],
  },
  {
    name: "hosted console OSC52 write without a paste command",
    featureId: "extensions.osc52-write",
    subject: { kind: "term", id: "conhost", os: "windows" },
    pasteboard: "windows",
    targetless: true,
    eligible: true,
  },
  {
    name: "hosted console without a reviewed paste command",
    subject: { kind: "term", id: "conhost", os: "windows" },
    pasteboard: "windows",
    targetless: true,
    eligible: false,
    expectRefusalNames: ["reviewed", "paste"],
  },
  {
    name: "hosted console with a different pasteboard app",
    subject: { kind: "term", id: "conhost", os: "windows" },
    pasteboard: "windows",
    pasteboardApp: "windows-terminal",
    menuPaste: true,
    eligible: false,
    expectRefusalNames: ["belongs to", "windows-terminal", "conhost"],
  },
  {
    name: "Windows pasteboard with an otherwise eligible Linux subject",
    subject: { kind: "term", id: "kitty", os: "linux" },
    pasteboard: "windows",
    menuPaste: true,
    eligible: false,
  },
  {
    name: "Windows pasteboard with a multiplexer attached",
    subject: { kind: "term", id: "conhost", os: "windows" },
    pasteboard: "windows",
    menuPaste: true,
    attached: true,
    eligible: false,
  },
  {
    name: "Windows pasteboard when only the terminal reports a multiplexer",
    subject: { kind: "term", id: "conhost", os: "windows" },
    pasteboard: "windows",
    menuPaste: true,
    attached: "terminal-only",
    eligible: false,
  },
  {
    name: "Windows pasteboard when only the clipboard reports a multiplexer",
    subject: { kind: "term", id: "conhost", os: "windows" },
    pasteboard: "windows",
    menuPaste: true,
    attached: "clipboard-only",
    eligible: false,
  },
  {
    name: "Windows pasteboard on a different Windows app even when the app field matches",
    subject: { kind: "term", id: "windows-terminal", os: "windows" },
    pasteboard: "windows",
    menuPaste: true,
    eligible: false,
  },
  {
    name: "Darwin pasteboard has no implicit paste key",
    subject: { kind: "term", id: "iterm2", os: MACOS },
    pasteboard: "darwin",
    targetless: true,
    eligible: false,
    expectRefusalNames: ["reviewed", "paste"],
  },
  { name: "targetless receipt", targetless: true, eligible: false },
  {
    name: "default OSC52 write on targetless receipt",
    featureId: "extensions.osc52-write",
    targetless: true,
    eligible: false,
  },
  { name: "mismatched declaration", mismatched: true, eligible: false },
  { name: "unowned output", unowned: true, eligible: false },
  { name: "attached outer Kitty", attached: true, eligible: false },
  {
    name: "default OSC52 write with attached outer Kitty",
    featureId: "extensions.osc52-write",
    attached: true,
    eligible: false,
  },
  { name: "existing allow profile without target", profile: "allow", targetless: true, eligible: true },
  { name: "existing deny-read profile without target", profile: "deny-read", targetless: true, eligible: true },
]

it.each(defaultClipboardCases)("keeps clipboard fixture routing scoped to $name", async (scenario) => {
  verifiedBatchFixture()
  if (scenario.unowned) vi.mocked(terminalOwnership.ownedTerminalVerifiedFor).mockReturnValue(false)
  const subject = scenario.subject ?? { kind: "term" as const, id: "kitty", os: "linux" }
  const receipt = validContainerReceipt()
  receipt.declaredTarget = {
    kind: subject.kind === "term" ? "app" : subject.kind === "lib" ? "headless" : "mux",
    id: scenario.mismatched ? "ghostty" : subject.id,
    version: "0.49.2",
    os: subject.os,
  }
  const directory = mkdtempSync(join(tmpdir(), "terminfo-disposable-receipts-"))
  receiptDirectories.push(directory)
  const receiptPath = join(directory, "host-measured.json")
  writeFileSync(receiptPath, JSON.stringify(scenario.targetless ? hostedLaunchReceipt() : receipt))
  process.env.TERMINFO_DISPOSABLE_RECEIPT = receiptPath
  const writes: string[] = []
  let bracketedPaste = false
  const baseline = "owned clipboard baseline"
  let clipboardText = baseline
  process.stdout.write = ((text: string) => {
    writes.push(text)
    if (text === "\x1b[?2004h") bracketedPaste = true
    if (text === "\x1b[?2004l") bracketedPaste = false
    if (text.includes("\x1b[?2004$p")) {
      const reply = scenario.nullMode2004 ? "\x1b[?1;2c" : `\x1b[?2004;${bracketedPaste ? 1 : 2}$y\x1b[?1;2c`
      queueMicrotask(() => process.stdin.emit("data", Buffer.from(reply)))
    }
    if (text.includes("\x1b]52;c;?\x07") && text.includes("\x1b[c")) {
      queueMicrotask(() => process.stdin.emit("data", Buffer.from("\x1b[?1;2c")))
    } else if (text.startsWith("\x1b]52;c;") && !scenario.refuseWrite) {
      clipboardText = atob(/\x1b\]52;c;([^\x07]+)\x07/.exec(text)?.[1] ?? "")
    }
    if (text === "\x1b[6n") {
      queueMicrotask(() => process.stdin.emit("data", Buffer.from("\x1b[1;1R")))
    }
    return true
  }) as typeof process.stdout.write
  const attachedMux = scenario.attachedMux ?? (scenario.attached ? "tmux" : undefined)
  const baseTransaction = createClipboardTransaction(
    baseline,
    {
      async readText(trace, kind, verify) {
        await verify()
        trace({ kind, at: new Date().toISOString(), length: clipboardText.length })
        return clipboardText
      },
      async writeText(text, trace, kind, verify) {
        await verify()
        clipboardText = text
        trace({ kind, at: new Date().toISOString(), length: text.length })
      },
    },
    { writeDeadlineMs: 25, writePollMs: 5 },
  )
  // #44175 8: both paste tests read xterm's own route, shift+Insert over the PRIMARY selection.
  const isXtermPaste =
    ["extensions.clipboard-paste", "modes.bracketed-paste"].includes(scenario.featureId ?? "extensions.clipboard-paste") &&
    subject.kind === "term" &&
    subject.id === "xterm" &&
    subject.os === "linux"
  const primaryBaseline = "owned primary baseline"
  let primaryText = primaryBaseline
  const primaryTransaction = createClipboardTransaction(primaryBaseline, {
    async readText(trace, kind, verify) {
      await verify()
      trace({ kind, at: new Date().toISOString(), length: primaryText.length })
      return primaryText
    },
    async writeText(text, trace, kind, verify) {
      await verify()
      primaryText = text
      trace({ kind, at: new Date().toISOString(), length: text.length })
    },
  })
  const withPrimaryFixture = vi.fn(primaryTransaction)
  const readDefault = scenario.readDefault && { posture: scenario.readDefault, source: "the app's own documentation" }
  const withClipboardFixture = vi.fn(((work, trace, verify) =>
    baseTransaction(
      (fixture) =>
        work({
          ...fixture,
          ...(attachedMux === "tmux" && { tmuxSetClipboard: "external" }),
          ...(readDefault && { readDefault }),
        }),
      trace,
      verify,
    )) as ClipboardAdapter["withClipboardFixture"])
  const processIdentity = { pid: 42, startTicks: "1", ttyRdev: 34816 }
  const muxAttachmentProof = attachedMux
    ? {
        platform: "linux" as const,
        mux: attachedMux,
        bootId: "00000000-0000-0000-0000-000000000001",
        receiptSha256: "a".repeat(64),
        launchRunId: "b".repeat(32),
        captureRunId: "a".repeat(32),
        preflightCollector: processIdentity,
        outerShell: processIdentity,
        outerTerminal: processIdentity,
        collector: processIdentity,
        attachedClient: processIdentity,
        chain: [{ ...processIdentity, executablePath: `/fixture/${attachedMux}` }],
        executable: {
          path: `/fixture/${attachedMux}`,
          sha256: "c".repeat(64),
          version: attachedMux === "tmux" ? "3.8" : "5.0.2",
        },
        config: { path: "/fixture/empty.conf", sha256: "d".repeat(64) },
        socketPath: `/fixture/${attachedMux}.sock`,
        session: "fixture",
      }
    : undefined
  const menuPress = vi.fn(async () => {
    const text = bracketedPaste ? `\x1b[200~${clipboardText}\x1b[201~` : clipboardText
    process.stdin.emit("data", Buffer.from(text))
  })
  // Each key pastes the selection its real binding reads: Shift+Insert PRIMARY, Ctrl+Shift+V CLIPBOARD.
  const injectKey = vi.fn(async (keys: string) => {
    const pasted = keys === "shift+Insert" ? primaryText : clipboardText
    const text = keys === "a" ? "a" : bracketedPaste ? `\x1b[200~${pasted}\x1b[201~` : pasted
    process.stdin.emit("data", Buffer.from(text))
  })
  const macRoute = scenario.macPaste ? darwinPasteRoute(subject.id, injectKey) : undefined
  const clipboard: ClipboardAdapter = {
    profile: scenario.profile ?? "default",
    config: "fixture",
    permissions: "clipboard: read=default,write=default",
    summary: "{}",
    ...(readDefault && { readDefault }),
    ...(scenario.pasteboard && {
      pasteboard: scenario.pasteboard,
      pasteboardApp: scenario.pasteboardApp ?? (subject.kind === "term" ? subject.id : "kitty"),
    }),
    ...(scenario.menuPaste && {
      pasteRoute: { selection: "clipboard" as const, label: "Edit > Paste", press: menuPress, binding: "own menu" },
    }),
    ...(macRoute && { pasteRoute: macRoute }),
    assertOwned: async () => {},
    readTitle: async () => {
      throw new Error("This clipboard fixture has no title reader")
    },
    dispose: async () => {},
    withClipboardFixture,
    ...(!scenario.noPrimary && { withPrimaryFixture }),
    ...(muxAttachmentProof && scenario.attached !== "terminal-only" && { muxAttachmentProof }),
  }
  const featureId = scenario.featureId ?? "extensions.clipboard-paste"
  const isOsc52 = featureId.startsWith("extensions.osc52-")
  const isOsc52WriteOrRoundtrip = featureId === "extensions.osc52-write" || featureId === "extensions.osc52-clipboard"
  const isOsc52Read = featureId === "extensions.osc52-read"
  const appDeclarations =
    subject.kind === "term" && subject.id === "xterm"
      ? appSemanticDeclarations({ kind: "term", id: "xterm", version: "411", os: "linux" })
      : undefined
  const collected = runProbeBatch({
    ids: [featureId, ...(scenario.beside ? [scenario.beside] : [])],
    subject,
    captureRunId: "a".repeat(32),
    ownedTerminal: {
      ...geometryOwner(measured(24, 80)),
      clipboard,
      ...(muxAttachmentProof && scenario.attached !== "clipboard-only" && { muxAttachmentProof }),
    },
    input: { injectKey, injectClick: async () => {} },
    ...(appDeclarations && { appDeclarations }),
  })
  if (scenario.mismatched) {
    await expect(collected).rejects.toThrow(/disagree/)
  } else if (scenario.noPrimary) {
    const batch = await collected
    expect(JSON.stringify(batch.results.find((result) => result.featureId === featureId))).toContain(
      "Owned PRIMARY selection is absent from this run's clipboard receipt",
    )
  } else {
    const batch = await collected
    const expectedOutcome = scenario.refuseWrite ? "unsupported" : "supported"
    // #44175 8: a direct Linux app with no reviewed paste route is "not tested", as it was before the paste
    // set widened; the invalid reading belongs to a run whose gate itself refused.
    const expectedStatus =
      (scenario as { expectedStatus?: string }).expectedStatus ??
      (scenario.eligible ? expectedOutcome : featureId === "modes.bracketed-paste" ? "probe-invalid" : "probe-todo")
    expect(batch.results.find((result) => result.featureId === featureId)?.status).toBe(expectedStatus)
    if (scenario.expectRefusalNames !== undefined) {
      // #31741: the declined row names what the gate found, never "no owned clipboard fixture" — the
      // same artifact records the fixture as present.
      const row = JSON.stringify(batch.results.find((result) => result.featureId === featureId))
      for (const named of scenario.expectRefusalNames) expect(row).toContain(named)
      expect(row).not.toContain("No owned clipboard fixture on this run for this probe")
    }
    if (scenario.eligible) {
      const expectedAssertionType = isOsc52Read ? "query_reply" : isOsc52WriteOrRoundtrip ? "clipboard" : "input_bytes"
      expect(batch.observations).toContainEqual(
        expect.objectContaining({
          featureId,
          outcome: expectedOutcome,
          assertionType: expectedAssertionType,
        }),
      )
      if (featureId === "extensions.clipboard-paste") {
        // The row says how it was measured: selection and key are in its evidence (@cto a4ec8fe2 condition 2).
        const route = isXtermPaste
          ? { selection: "primary", key: "shift+Insert" }
          : { selection: "clipboard", key: macRoute?.label ?? (scenario.menuPaste ? "Edit > Paste" : "ctrl+shift+v") }
        if (scenario.menuPaste) {
          expect(batch.assertions.find((assertion) => assertion.featureId === featureId)?.expected).toContain(
            "SendInput",
          )
        }
        expect(batch.assertions.find((assertion) => assertion.featureId === featureId)).toMatchObject({
          action: `clipboard-paste:${route.selection}:${route.key}`,
        })
        expect(batch.assertions.find((assertion) => assertion.featureId === featureId)?.observed).toContain(
          `"selection":"${route.selection}","key":"${route.key}"`,
        )
      }
      if (scenario.nullMode2004 && featureId === "extensions.clipboard-paste") {
        expect(batch.observations.find((obs) => obs.featureId === featureId)?.note).toContain("set blind")
      }
      if (attachedMux === "tmux" && isOsc52) {
        expect(batch.observations.find((obs) => obs.featureId === featureId)?.note).toContain("set-clipboard=external")
      }
      const trace = JSON.parse(batch.rawReplies[featureId]!) as { clipboard: Array<{ kind: string }> }
      if (isOsc52WriteOrRoundtrip && scenario.refuseWrite) {
        const kinds = trace.clipboard.map((event) => event.kind)
        expect(kinds.slice(0, 3)).toEqual(["clipboard-read", "clipboard-read", "clipboard-read"])
        expect(kinds.slice(-2)).toEqual(["clipboard-restore", "clipboard-verify"])
        expect(kinds.slice(0, -2).every((kind) => kind === "clipboard-read")).toBe(true)
      } else {
        expect(trace.clipboard.map((event) => event.kind)).toEqual(
          isOsc52WriteOrRoundtrip
            ? ["clipboard-read", "clipboard-read", "clipboard-restore", "clipboard-verify"]
            : ["clipboard-read", "clipboard-write", "clipboard-restore", "clipboard-verify"],
        )
      }
      const draft = asRun(batch)
      const decoded = decodeCollectorDraft("owned-clipboard.json", JSON.stringify(draft), manifest, sourceRevision).run
      expect(decoded.results.find((row) => row.featureId === featureId)?.status).toBe(expectedOutcome)
      expect(decoded.assertions).toContainEqual(
        expect.objectContaining({
          featureId,
          assertionType: expectedAssertionType,
          kind: scenario.refuseWrite ? "negative" : "positive",
          rawReplyRef: featureId,
        }),
      )
      const parsed = parseRun(
        "owned-clipboard.json",
        JSON.stringify(draft),
        [featureId],
        new Map([[manifest.probeHash, manifest]]),
      )
      expect(parsed.results?.find((row) => row.featureId === featureId)).toMatchObject({
        featureId,
        status: expectedOutcome,
        assertionType: expectedAssertionType,
        rawReplyRef: featureId,
      })
      expect(parsed.assertions).toContainEqual(
        expect.objectContaining({
          featureId,
          assertionType: expectedAssertionType,
          kind: scenario.refuseWrite ? "negative" : "positive",
          rawReplyRef: featureId,
        }),
      )
    } else {
      expect(batch.assertions.filter((assertion) => assertion.featureId === featureId)).toEqual([])
    }
  }
  expect(withClipboardFixture).toHaveBeenCalledTimes((scenario.eligible && !isXtermPaste) || scenario.asks ? 1 : 0)
  expect(withPrimaryFixture).toHaveBeenCalledTimes(scenario.eligible && isXtermPaste ? 1 : 0)
  const pasteKey = macRoute?.label ?? (isXtermPaste ? "shift+Insert" : "ctrl+shift+v")
  expect(injectKey.mock.calls.map(([keys]) => keys)).toEqual(
    scenario.eligible && !isOsc52 ? (scenario.menuPaste ? ["a"] : ["a", pasteKey, pasteKey, pasteKey]) : [],
  )
  expect(menuPress).toHaveBeenCalledTimes(scenario.menuPaste && scenario.eligible ? 3 : 0)
  expect(clipboardText).toBe(baseline)
  expect(primaryText).toBe(primaryBaseline)
  if ((scenario.eligible && isOsc52) || scenario.asks) {
    expect(writes.join("")).toContain("\x1b]52;c;")
  } else {
    expect(writes.join("")).not.toContain("\x1b]52;")
  }
})

it("runs owned OSC 52 after pixels and retains timestamped independent clipboard operations", async () => {
  verifiedBatchFixture()
  const writes: string[] = []
  const order: string[] = []
  const baseline = "owned OSC52 baseline"
  let clipboardText = baseline
  process.stdout.write = ((text: string) => {
    writes.push(text)
    // No SGR readback: answer its DA1 sentinel so this pixel-ordering case does not wait for a timeout.
    if (text === "\x1bP$qm\x1b\\\x1b[c") process.stdin.emit("data", Buffer.from("\x1b[?1;2c"))
    if (text.startsWith("\x1b]52;c;")) {
      order.push("osc52")
      clipboardText = atob(/\x1b\]52;c;([^\x07]+)\x07/.exec(text)?.[1] ?? "")
    }
    if (text === "\x1b[6n") process.stdin.emit("data", Buffer.from("\x1b[1;1R"))
    return true
  }) as typeof process.stdout.write
  // sgr.blink samples on a real 7500 ms schedule; fake timers keep that wall out of this test.
  vi.useFakeTimers()
  const batch = await (async () => {
    try {
      const [collected] = await Promise.all([
        runProbeBatch({
          ids: ["extensions.osc52-write", "sgr.blink"],
          capture: async ({ role, label }) => {
            order.push(`capture-${role}`)
            return { frame: { role, label, capturedAt: Date.now(), ref: `sha256:${"a".repeat(64)}` }, trace: {} }
          },
          ownedTerminal: {
            ...geometryOwner(measured(24, 80)),
            clipboard: {
              profile: "allow",
              config: "fixture",
              permissions: "fixture",
              summary: "{}",
              assertOwned: async () => {},
              readTitle: async () => {
                throw new Error("This clipboard fixture has no title reader")
              },
              dispose: async () => {},
              withClipboardFixture: createClipboardTransaction(baseline, {
                async readText(trace, kind, verify) {
                  await verify()
                  trace({
                    kind,
                    at: new Date().toISOString(),
                    sha256: createHash("sha256").update(clipboardText).digest("hex"),
                    length: clipboardText.length,
                  })
                  return clipboardText
                },
                async writeText(text, trace, kind, verify) {
                  await verify()
                  clipboardText = text
                  trace({
                    kind,
                    at: new Date().toISOString(),
                    sha256: createHash("sha256").update(text).digest("hex"),
                    length: text.length,
                  })
                },
              }),
            },
          },
        }),
        vi.runAllTimersAsync(),
      ])
      return collected
    } finally {
      vi.useRealTimers()
    }
  })()
  expect(order).toEqual(["capture-control", ...Array.from({ length: 16 }, () => "capture-target"), "osc52"])
  expect(batch.observations.find((item) => item.featureId === "extensions.osc52-write")).toMatchObject({
    outcome: "supported",
    rawReplyRef: "extensions.osc52-write",
  })
  const trace = JSON.parse(batch.rawReplies["extensions.osc52-write"]!) as {
    clipboard: Array<{ kind: string; at: string }>
  }
  expect(trace.clipboard.map((event) => event.kind)).toEqual([
    "clipboard-read",
    "clipboard-read",
    "clipboard-restore",
    "clipboard-verify",
  ])
  expect(clipboardText).toBe(baseline)
  expect(trace.clipboard.every((event) => !Number.isNaN(Date.parse(event.at)))).toBe(true)
})

it("records failed clipboard restoration as collector error rather than retaining callback success", async () => {
  verifiedBatchFixture()
  process.stdout.write = (() => true) as typeof process.stdout.write
  const batch = await runProbeBatch({
    ids: ["extensions.osc52-write"],
    ownedTerminal: {
      ...geometryOwner(noGeometry),
      clipboard: {
        profile: "allow",
        config: "fixture",
        permissions: "fixture",
        summary: "{}",
        assertOwned: async () => {},
        readTitle: async () => {
          throw new Error("This clipboard fixture has no title reader")
        },
        dispose: async () => {},
        async withClipboardFixture(_work, trace) {
          trace({ kind: "clipboard-restore", at: new Date().toISOString(), sha256: "b".repeat(64), length: 8 })
          throw new Error("Owned clipboard restoration failed")
        },
      },
    },
  })
  expect(batch.results.filter((result) => ["extensions.osc52-write"].includes(result.featureId))).toMatchObject([
    { status: "probe-invalid", featureId: "extensions.osc52-write", rawReplyRef: "extensions.osc52-write" },
  ])
  expect(batch.suiteComplete).toBe(false)
})

// A direct semantic reading cannot see the collector's publishable call log or run-level failure.
// The actual batch and shared observer must retain a home URI privately and revoke a failed restore.
it.each([false, true])(
  "WezTerm CWD batch keeps host URIs private and reports failed restoration: %s",
  async (failRestore) => {
    verifiedBatchFixture()
    process.stdout.write = (() => true) as typeof process.stdout.write
    const directory = mkdtempSync(join(tmpdir(), "terminfo-cwd-batch-"))
    receiptDirectories.push(directory)
    const initial = "file:///Users/private-person/secret-project"
    let cwd = initial
    let text = ""
    const privateWrites: string[] = []
    const retainedPhases: Array<{ path: string; sha256: string }> = []
    const captured: { reading?: AppSemanticReading } = {}
    const id = "extensions.osc7-cwd"
    const batch = await runProbeBatch({
      ids: [id],
      ownedTerminal: {
        ...geometryOwner(noGeometry),
        async readAppSemanticState(featureId, _publishableWrite) {
          expect(featureId).toBe(id)
          captured.reading = await readWezTermCwd({
            onRetained: (artifact) => retainedPhases.push(artifact),
            runId: "a".repeat(32),
            captureDirectory: directory,
            write(bytes) {
              privateWrites.push(bytes)
              text = bytes
              const command = /\x1b\]7;([^\x07]*)\x07/.exec(bytes)
              if (command && !(failRestore && command[1] === initial)) cwd = command[1]!
            },
            readPane: async () => cwd,
            readText: async () => text,
          })
          return captured.reading
        },
      },
    })
    const published = JSON.stringify(batch)
    expect(published).not.toContain(initial)
    expect(published).not.toContain("private-person")
    expect(privateWrites).toHaveLength(4)
    expect(privateWrites.at(-1)).toContain(initial)
    const phaseRecord = JSON.parse(readFileSync(retainedPhases.at(-1)!.path, "utf8")) as {
      initial?: string
      phases: unknown[]
    }
    expect(phaseRecord.initial).toBe(initial)
    expect(phaseRecord.phases).toContainEqual(
      expect.objectContaining({ name: "restoration", feed: expect.stringContaining(initial) }),
    )
    const row = batch.results.find((result) => result.featureId === id)
    if (failRestore) {
      expect(batch.rawReplies[id]).toBeDefined()
      expect(cwd).not.toBe(initial)
      expect(row?.status).not.toBe("supported")
      expect(batch.suiteComplete).toBe(false)
      expect(JSON.stringify(batch.ungradedDiagnostics[id])).toContain("pane's reported directory was left changed")
      expect(phaseRecord.phases).toContainEqual(
        expect.objectContaining({ name: "restoration", error: expect.any(String) }),
      )
    } else {
      expect(batch.rawReplies[`${id}.callLog`]).toBeDefined()
      expect(cwd).toBe(initial)
      expect(row?.status).toBe("supported")
      expect(batch.ungradedDiagnostics[id]).toBeUndefined()
      const reading = captured.reading
      if (reading?.status !== "measured") throw new Error("No measured CWD reading")
      const detail = reading.detail as { privateEvidence: string; restoredEqual: boolean }
      expect(detail.restoredEqual).toBe(true)
      expect(retainedPhases.some((artifact) => basename(artifact.path) === detail.privateEvidence)).toBe(true)
      expect(readFileSync(join(directory, detail.privateEvidence), "utf8")).toContain(initial)
    }
  },
  15_000,
)

// #30932 AC3: a TTY-only log loses the source's optional capture method. The saved-rendition
// reference now needs pixel geometry before capture; replay must retain that same source shape
// and named refusal rather than taking a different no-capture path.
// #30932 S2: this row replays sgr.reset on real timers (the recorded paint-witness schedule waits for real), so
// it sits near the 5 s default under load; the explicit timeout matches its neighbours.
it("retains SGR capture source shape and pixel-geometry refusal for strict offline replay", async (context) => {
  verifiedBatchFixture()
  const writes: string[] = []
  let sgrState = "0"
  process.stdout.write = ((value: string) => {
    writes.push(value)
    if (value === "\x1b[0m") sgrState = "0"
    if (value === "\x1b[1;3;4m") sgrState = "1;3;4"
    if (value.includes("\x1bP$qm")) {
      process.stdin.emit("data", Buffer.from(`\x1bP1$r${sgrState}m\x1b\\\x1b[?1;2c`))
    }
    answerStatus(value)
    return true
  }) as typeof process.stdout.write
  const capture = vi.fn(async () => {
    throw new Error("Missing pixel geometry must not invoke capture")
  })
  vi.useFakeTimers()
  const batch = await (async () => {
    try {
      const [collected] = await Promise.all([
        runProbeBatch({
          ids: ["sgr.reset"],
          subject: { kind: "term", id: "kitty", os: "linux" },
          ownedTerminal: geometryOwner(measured(24, 80)),
          capture,
        }),
        vi.runAllTimersAsync(),
      ])
      return collected
    } finally {
      vi.useRealTimers()
    }
  })()
  expect(batch.results.find(({ featureId }) => featureId === "sgr.reset")).toMatchObject({
    status: "probe-invalid",
    reason: expect.stringContaining("no cell size can be mapped"),
  })
  // The persistence boundary must accept a terminal query-reply capture without
  // inventing an erase buffer/geometry manifest or a headless runtime identity.
  const directory = mkdtempSync(join(tmpdir(), "terminfo-disposable-receipts-"))
  receiptDirectories.push(directory)
  const draft = asRun(batch)
  if (!draft.subject || !draft.identity || !draft.measuredAt || !draft.origin) throw new Error("Incomplete fixture")
  const path = saveDaemonProbeRun(
    { ...draft, subject: draft.subject, identity: draft.identity, measuredAt: draft.measuredAt, origin: draft.origin },
    directory,
  )
  const bytes = readFileSync(path)
  const source = {
    kind: "trace" as const,
    trace: { path: basename(path), sha256: createHash("sha256").update(bytes).digest("hex") },
    captureRunId: draft.runId,
    captureSuiteId: draft.suiteId,
    captureSourceRevision: draft.sourceRevision,
  }
  const expected = { manifest, sourceRevision, subject: draft.subject }
  const { capture: validated } = readProbeCapture(directory, source, expected)
  const log = readCallLog(JSON.parse(validated.rawReplies["sgr.reset.callLog"]!))
  for (const invalid of [
    { ...source, captureRunId: "other-capture" },
    { ...source, captureSuiteId: "other-suite" },
    { ...source, captureSourceRevision: "other-source" },
    { ...source, trace: { ...source.trace, sha256: "0".repeat(64) } },
    { ...source, trace: { ...source.trace, path: "../outside.json" } },
  ]) {
    expect(() => readProbeCapture(directory, invalid, expected)).toThrow()
  }
  expect(() =>
    readProbeCapture(directory, source, { ...expected, subject: { ...expected.subject, version: "other" } }),
  ).toThrow()
  expect(() => readProbeCapture(directory, source, { ...expected, sourceRevision: "other-source" })).toThrow(
    /binding differs/,
  )
  const replay = withCallLog<TermProbeSource>(null, { mode: "replay", log })
  expect(typeof replay.context.capture).toBe("function")
  const callback = ALL_PROBES.find(({ id }) => id === "sgr.reset")?.term
  if (!callback) throw new Error("Missing SGR reset callback")
  const beforeReplay = writes.length
  const result = await callback(replay.context)
  replay.finish()
  expect(result.observation).toBeUndefined()
  expect(result.notTested).toBeUndefined()
  expect(result.tests).toMatchObject([
    { id: "criterion", status: "probe-invalid", reason: expect.stringContaining("no cell size can be mapped") },
  ])
  expect(writes).toHaveLength(beforeReplay)
  expect(capture).not.toHaveBeenCalled()
  const nativeIdentity = vi.spyOn(headlessIdentity, "headlessRuntimeIdentity").mockImplementation(async () => {
    throw new Error("Offline SGR assertion attempted native runtime discovery")
  })
  try {
    const record = await runEraseReplay(context, { directory, source, expected, featureId: "sgr.reset" })
    expect(record.assertions).toHaveLength(2)
    expect(new Set(record.assertions.map(({ runId }) => runId)).size).toBe(2)
    const executingManifest = await derivedSuiteManifest()
    const executingSourceRevision = sourceSuiteEnvironment().TERMINFO_SOURCE_REVISION
    for (const assertion of record.assertions) {
      expect(assertion.runId).not.toBe(draft.runId)
      expect(assertion.source).toEqual(source)
      expect(assertion.subject).toEqual(draft.subject)
      const replayed = assertion.results.find(({ featureId }) => featureId === "sgr.reset")
      expect(replayed).toMatchObject({
        status: "probe-invalid",
        reason: expect.stringContaining("no cell size can be mapped"),
      })
      // An unavailable pixel mapping records the failure, without a deciding observation type.
      expect(replayed?.assertionType).toBeUndefined()
      expect(replayed?.rawReplyRef).toBeUndefined()
      expect(replayed?.tests.map(({ rawReplyRef }) => rawReplyRef)).toEqual([undefined])
      const assertionPath = record.files.find((file) => file.endsWith(assertion.runId + ".assertion.draft.json"))
      if (!assertionPath) throw new Error("Missing persisted assertion")
      expect(assertion.suiteId).toBe(executingManifest.probeHash)
      expect(assertion.sourceRevision).toBe(executingSourceRevision)
      expect(assertion.sourceRevision).not.toBe(draft.sourceRevision)
      expect(
        parseRun(
          assertionPath,
          readFileSync(assertionPath, "utf8"),
          executingManifest.catalogIds!,
          new Map([[executingManifest.probeHash, executingManifest]]),
        ).source,
      ).toEqual(source)
    }
    // A syntactically valid recording can still be incomplete for this callback.
    // These reach the persisted runner, which the core recorder tests cannot cover.
    for (const fault of [
      "missing-log",
      "tty-root",
      "missing-call",
      "unconsumed-call",
      "missing-dependency",
      "resized",
      "non-live",
    ] as const) {
      const rawReplies = { ...draft.rawReplies }
      const stored = JSON.parse(rawReplies["sgr.reset.callLog"]!) as {
        root: { entries: Array<[string, unknown]> }
        calls: Array<Record<string, unknown>>
      }
      if (fault === "missing-log") delete rawReplies["sgr.reset.callLog"]
      else {
        if (fault === "tty-root") stored.root.entries = stored.root.entries.filter(([key]) => key !== "kind")
        if (fault === "missing-call") stored.calls.pop()
        if (fault === "unconsumed-call") {
          const last = stored.calls.at(-1)
          if (!last) throw new Error("Fixture has no ordered calls")
          stored.calls.push({ ...last, id: stored.calls.length })
        }
        rawReplies["sgr.reset.callLog"] = JSON.stringify(stored)
      }
      if (fault === "resized") {
        const geometry = JSON.parse(rawReplies["collector.geometry"]!) as { checks: [{ post: { cols: number } }] }
        geometry.checks[0].post.cols = 79
        rawReplies["collector.geometry"] = JSON.stringify(geometry)
      }
      const invalid = {
        ...draft,
        subject: draft.subject,
        identity: draft.identity,
        measuredAt: draft.measuredAt,
        origin: draft.origin,
        runId: randomUUID(),
        rawReplies,
        screenshotRefs: fault === "missing-dependency" ? [`sha256:${"d".repeat(64)}`] : [],
      }
      const invalidPath = saveDaemonProbeRun(invalid, directory)
      if (fault === "non-live") {
        const nonLive = JSON.parse(readFileSync(invalidPath, "utf8")) as { source: typeof source }
        nonLive.source = source
        writeFileSync(invalidPath, JSON.stringify(nonLive))
      }
      const invalidSource = {
        ...source,
        captureRunId: invalid.runId,
        trace: {
          path: basename(invalidPath),
          sha256: createHash("sha256").update(readFileSync(invalidPath)).digest("hex"),
        },
      }
      await expect(
        runEraseReplay(context, { directory, source: invalidSource, expected, featureId: "sgr.reset" }),
        fault,
      ).rejects.toThrow(
        fault === "tty-root" ? /Source shape does not match its live capture: sgr.reset/ : /SGR replay:/,
      )
      expect(context.task.meta.terminfoErase?.failureResults, fault).toMatchObject([
        { featureId: "sgr.reset", status: "probe-invalid" },
      ])
    }
    await expect(
      runEraseReplay(context, { directory, source, expected, featureId: "extensions.osc52-write" }),
    ).rejects.toThrow(/SGR replay:.*Missing selected SGR/)
    await expect(
      runEraseReplay(context, {
        directory,
        source: { ...source, trace: { ...source.trace, path: "missing-trace.json" } },
        expected,
        featureId: "sgr.reset",
      }),
    ).rejects.toThrow(/SGR replay:.*ENOENT/)
    // A batch may retain another probe's blob beside this query-only log. Its
    // existing manifest binds the bytes; no pixel observation is fabricated here.
    const blob = Buffer.from("unrelated retained capture dependency")
    const digest = createHash("sha256").update(blob).digest("hex")
    const blobRef = `sha256:${digest}`
    writeFileSync(join(directory, blobRef), blob)
    const bound = {
      ...draft,
      subject: draft.subject,
      identity: draft.identity,
      measuredAt: draft.measuredAt,
      origin: draft.origin,
      runId: randomUUID(),
      screenshotRefs: [blobRef],
      rawReplies: {
        ...draft.rawReplies,
        "collector.traceManifest": JSON.stringify({
          captureKind: "buffer_state",
          geometry: { rows: 24, cols: 80 },
          blobs: [{ path: blobRef, sha256: digest }],
        }),
      },
    }
    const boundPath = saveDaemonProbeRun(bound, directory)
    const boundSource = {
      ...source,
      captureRunId: bound.runId,
      trace: { path: basename(boundPath), sha256: createHash("sha256").update(readFileSync(boundPath)).digest("hex") },
    }
    // A bound blob must exist; a digest/path in the manifest alone is not retained evidence.
    const missingBlobRef = `sha256:${"e".repeat(64)}`
    const missingBlob = {
      ...bound,
      runId: randomUUID(),
      screenshotRefs: [missingBlobRef],
      rawReplies: {
        ...bound.rawReplies,
        "collector.traceManifest": JSON.stringify({ blobs: [{ path: missingBlobRef, sha256: digest }] }),
      },
    }
    const missingBlobPath = saveDaemonProbeRun(missingBlob, directory)
    await expect(
      runEraseReplay(context, {
        directory,
        source: {
          ...source,
          captureRunId: missingBlob.runId,
          trace: {
            path: basename(missingBlobPath),
            sha256: createHash("sha256").update(readFileSync(missingBlobPath)).digest("hex"),
          },
        },
        expected,
        featureId: "sgr.reset",
      }),
    ).rejects.toThrow(/SGR replay:.*ENOENT/)
    const boundRecord = await runEraseReplay(context, {
      directory,
      source: boundSource,
      expected,
      featureId: "sgr.reset",
    })
    expect(boundRecord.files).toContain(join(directory, blobRef))
    expect(
      boundRecord.assertions.map(({ results }) => results.find(({ featureId }) => featureId === "sgr.reset")?.status),
    ).toEqual(["probe-invalid", "probe-invalid"])
    expect(nativeIdentity).not.toHaveBeenCalled()
    expect(writes).toHaveLength(beforeReplay)
    expect(capture).not.toHaveBeenCalled()
  } finally {
    nativeIdentity.mockRestore()
  }
  expect(readFileSync(path)).toEqual(bytes)
}, 30_000)

// #30932 S1 (@cto PROCEED 1220, R4): the real positive beside the negative control above. A
// collector-installed measured raster reaches the SGR callback, the batch persists the row's
// association to the calibration it used, the bound reader validates that association, and the
// callback replays offline with every live route forbidden, keeping the live status and order.
it("binds an SGR row to its installed calibration and replays it offline with the live status", async (context) => {
  verifiedBatchFixture()
  const writes: string[] = []
  let sgrState = "0"
  process.stdout.write = ((value: string) => {
    writes.push(value)
    if (value === "\x1b[0m") sgrState = "0"
    if (value === "\x1b[1;3;4m") sgrState = "1;3;4"
    if (value.includes("\x1bP$qm")) {
      process.stdin.emit("data", Buffer.from(`\x1bP1$r${sgrState}m\x1b\\\x1b[?1;2c`))
    }
    return true
  }) as typeof process.stdout.write
  // 80x24 cells of 2x4 pixels: the whole text area is one small decoded frame.
  const geometry = { cellWidth: 2, cellHeight: 4, textWidth: 160, textHeight: 96 }
  const sentinel = { form: "basic" as const, rgb: [255, 0, 0] as const }
  const captured: Array<{ label: string; pixelGeometry: unknown }> = []
  // A real retained frame through the capture writer, so the bound reader checks its blob.
  const directory = mkdtempSync(join(tmpdir(), "terminfo-capture-binding-"))
  receiptDirectories.push(directory)
  const artifacts = join(directory, "artifacts")
  mkdirSync(artifacts)
  const blobs = new Map<string, { path: string; sha256: string }>()
  let captures = 0
  const capture = async (request: CaptureRequest & { featureId: string }) => {
    const { featureId, role, label, pixelGeometry } = request
    captures += 1
    captured.push({ label, pixelGeometry })
    const png = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==",
      "base64",
    )
    return finishCapture({
      directory: artifacts,
      onRetained: ({ path, sha256 }) => blobs.set(path, { path: "artifacts/" + basename(path), sha256 }),
      checkpoint: request,
      source: { format: "png", bytes: png, width: 160, height: 96, capturedAt: captures },
      png,
      decoded: { width: 160, height: 96, rgba: new Uint8Array(160 * 96 * 4).fill(250 - captures) },
      origin: { origin: { x: 0, y: 0 }, basis: "whole-frame fixture" },
      trace: {},
    })
  }
  vi.useFakeTimers()
  const batch = await (async () => {
    try {
      const [collected] = await Promise.all([
        runProbeBatch({
          ids: ["sgr.reset"],
          subject: { kind: "term", id: "kitty", os: "linux" },
          ownedTerminal: geometryOwner(measured(24, 80)),
          prepareCapture: async ({ source: probeSource }) => {
            probeSource.captureGeometry = { geometry, source: "measured by complete raster calibration", sentinel }
          },
          capture,
        }),
        vi.runAllTimersAsync(),
      ])
      return collected
    } finally {
      vi.useRealTimers()
    }
  })()
  const live = batch.results.find(({ featureId }) => featureId === "sgr.reset")
  if (!live) throw new Error("Missing live SGR reset row")
  // The measured raster, never a query-derived size, is what the row's crops used.
  expect(captured.length).toBeGreaterThan(0)
  for (const request of captured) expect(request.pixelGeometry).toEqual(geometry)
  expect(JSON.parse(batch.rawReplies["sgr.reset.captureBinding"]!)).toEqual({
    format: "terminfo.capture-binding",
    version: 1,
    calibrationId: "collector.captureCalibration",
    rowIndex: 0,
    outcome: "installed",
    captureGeometry: { geometry, source: "measured by complete raster calibration", sentinel },
  })
  // The installation records the row it was prepared for and what it handed, under its own id.
  expect(JSON.parse(batch.rawReplies["collector.captureCalibration.trace"]!)).toMatchObject({
    preparedAt: { row: "sgr.reset", index: 0 },
    captureGeometry: { geometry, source: "measured by complete raster calibration", sentinel },
  })
  batch.rawReplies["collector.traceManifest"] = JSON.stringify({ blobs: [...blobs.values()] })
  const draft = asRun(batch)
  if (!draft.subject || !draft.identity || !draft.measuredAt || !draft.origin) throw new Error("Incomplete fixture")
  const path = saveDaemonProbeRun(
    { ...draft, subject: draft.subject, identity: draft.identity, measuredAt: draft.measuredAt, origin: draft.origin },
    directory,
  )
  const bytes = readFileSync(path)
  const source = {
    kind: "trace" as const,
    trace: { path: basename(path), sha256: createHash("sha256").update(bytes).digest("hex") },
    captureRunId: draft.runId,
    captureSuiteId: draft.suiteId,
    captureSourceRevision: draft.sourceRevision,
  }
  const expected = { manifest, sourceRevision, subject: draft.subject }
  const { capture: validated } = readProbeCapture(directory, source, expected)
  expect(readCaptureBinding(validated.rawReplies, "sgr.reset")).toMatchObject({
    calibrationId: "collector.captureCalibration",
    outcome: "installed",
  })
  // R2: the association stays private. The public trace reads a raw reply only through a result's
  // rawReplyRef, and the stored run with the new record publishes none of it.
  const publicTrace = currentTrace({
    ...draft,
    schemaVersion: 4,
    sha256: source.trace.sha256,
    probeHash: draft.suiteId,
    catalogIds: manifest.catalogIds ?? [],
    results: draft.results ?? [],
    readRaw: () => ({ rawReplies: draft.rawReplies, assertions: draft.assertions ?? [], identity: draft.identity }),
  } as unknown as Parameters<typeof currentTrace>[0])
  expect(publicTrace?.bytes).toBeDefined()
  expect(publicTrace?.bytes).not.toContain("terminfo.capture-binding")
  expect(publicTrace?.bytes).not.toContain("captureBinding")
  // The association is evidence checked inside the bound read, never an override: each fault is a
  // named incomplete replay, and none of them touches the stored row.
  const tampered = (label: string, edit: (rawReplies: Record<string, string>) => void) => {
    const rawReplies = { ...draft.rawReplies }
    edit(rawReplies)
    const candidateBytes = Buffer.from(JSON.stringify({ ...draft, rawReplies }))
    const candidatePath = "binding-" + label + ".json"
    writeFileSync(join(directory, candidatePath), candidateBytes, { flag: "wx" })
    return () =>
      readProbeCapture(
        directory,
        {
          ...source,
          trace: { path: candidatePath, sha256: createHash("sha256").update(candidateBytes).digest("hex") },
        },
        expected,
      )
  }
  const binding = JSON.parse(draft.rawReplies["sgr.reset.captureBinding"]!) as Record<string, unknown>
  const otherGeometry = {
    ...binding,
    captureGeometry: { ...(binding.captureGeometry as object), geometry: { ...geometry, cellWidth: 3 } },
  }
  const faults: Array<[string, (rawReplies: Record<string, string>) => void, string]> = [
    [
      "missing",
      (rawReplies) => delete rawReplies["sgr.reset.captureBinding"],
      "no capture binding recorded (run predates it) (sgr.reset)",
    ],
    [
      "malformed",
      (rawReplies) => (rawReplies["sgr.reset.captureBinding"] = JSON.stringify({ ...binding, version: 2 })),
      "capture binding malformed: version (sgr.reset)",
    ],
    [
      "unrecorded-renewal",
      (rawReplies) =>
        (rawReplies["sgr.reset.captureBinding"] = JSON.stringify({
          ...binding,
          calibrationId: "collector.captureCalibration.renewal.1",
        })),
      "capture binding names collector.captureCalibration.renewal.1, which this run did not record (sgr.reset)",
    ],
    [
      // A recorded but wrong reference at equal dimensions: a later renewal handed the same geometry
      // (another origin), and this row's association names it instead of the installation it ran on.
      "recorded-wrong-renewal",
      (rawReplies) => {
        rawReplies["collector.captureCalibration.renewal.1.trace"] = JSON.stringify({
          ...(JSON.parse(rawReplies["collector.captureCalibration.trace"]!) as Record<string, unknown>),
          preparedAt: { row: "sgr.later", index: 1 },
        })
        rawReplies["sgr.reset.captureBinding"] = JSON.stringify({
          ...binding,
          calibrationId: "collector.captureCalibration.renewal.1",
        })
      },
      "capture binding names collector.captureCalibration.renewal.1, installed at row sgr.later, after this row ran (sgr.reset)",
    ],
    [
      "installation-predates",
      (rawReplies) => {
        const trace = JSON.parse(rawReplies["collector.captureCalibration.trace"]!) as Record<string, unknown>
        delete trace.preparedAt
        rawReplies["collector.captureCalibration.trace"] = JSON.stringify(trace)
      },
      "collector.captureCalibration records no preparing row (run predates it) (sgr.reset)",
    ],
    [
      "unrecorded-calibration",
      (rawReplies) => {
        delete rawReplies["collector.captureCalibration.callLog"]
        delete rawReplies["collector.captureCalibration.trace"]
      },
      "capture binding names collector.captureCalibration, which this run did not record (sgr.reset)",
    ],
    [
      "other-geometry",
      (rawReplies) => (rawReplies["sgr.reset.captureBinding"] = JSON.stringify(otherGeometry)),
      "capture binding names collector.captureCalibration, whose recorded geometry differs from the one this row carries (sgr.reset)",
    ],
    [
      // The installation record and the association agree with each other but not with the context
      // the recorded callback read: the call log stays the authority for what the row was handed.
      "other-geometry-recorded",
      (rawReplies) => {
        rawReplies["sgr.reset.captureBinding"] = JSON.stringify(otherGeometry)
        rawReplies["collector.captureCalibration.trace"] = JSON.stringify({
          ...(JSON.parse(rawReplies["collector.captureCalibration.trace"]!) as Record<string, unknown>),
          captureGeometry: otherGeometry.captureGeometry,
        })
      },
      "capture binding differs from the geometry the recorded callback was handed (sgr.reset)",
    ],
  ]
  // A preparation that refused by throwing keeps its trace but no finished paint log; its refused
  // association is checked against the refusal that installation recorded.
  const refused = { ...binding, outcome: "refused", refusal: "fixture refused" }
  delete (refused as Record<string, unknown>).captureGeometry
  const refusedTrace = JSON.stringify({ preparedAt: { row: "row", index: 0 }, refusal: "fixture refused" })
  expect(
    readCaptureBinding(
      { "row.captureBinding": JSON.stringify(refused), "collector.captureCalibration.trace": refusedTrace },
      "row",
    ),
  ).toEqual(refused)
  expect(() =>
    readCaptureBinding(
      {
        "row.captureBinding": JSON.stringify({ ...refused, refusal: "another refusal" }),
        "collector.captureCalibration.trace": refusedTrace,
      },
      "row",
    ),
  ).toThrow("whose recorded refusal differs from the one this row carries (row)")
  for (const [label, edit, message] of faults) {
    expect(tampered(label, edit), label).toThrow("replay-incomplete: " + message)
  }
  const log = readCallLog(JSON.parse(validated.rawReplies["sgr.reset.callLog"]!))
  const replay = withCallLog<TermProbeSource>(null, { mode: "replay", log })
  expect(replay.context.captureGeometry?.geometry).toEqual(geometry)
  const callback = ALL_PROBES.find(({ id }) => id === "sgr.reset")?.term
  if (!callback) throw new Error("Missing SGR reset callback")
  const beforeReplay = writes.length
  const liveCaptures = captures
  // #30932 S2: the paint-witness deadlines read the recorded source clock, so the replay asks for the live
  // row's polls on this machine's real timers; no fake clock stands in for the live one.
  const result = await callback(replay.context)
  replay.finish()
  expect(writes).toHaveLength(beforeReplay)
  expect(captures).toBe(liveCaptures)
  // The replay reaches the live row's observation from the recorded calls alone.
  const liveObservation = batch.observations.find(({ featureId }) => featureId === "sgr.reset")
  if (!liveObservation) throw new Error("Missing live SGR reset observation")
  expect(result.observation).toMatchObject({
    outcome: liveObservation.outcome,
    assertionType: liveObservation.assertionType,
    ...(liveObservation.reason !== undefined && { reason: liveObservation.reason }),
  })
  const nativeIdentity = vi.spyOn(headlessIdentity, "headlessRuntimeIdentity").mockImplementation(async () => {
    throw new Error("Offline SGR assertion attempted native runtime discovery")
  })
  try {
    const record = await runEraseReplay(context, { directory, source, expected, featureId: "sgr.reset" })
    for (const assertion of record.assertions) {
      const replayed = assertion.results.find(({ featureId }) => featureId === "sgr.reset")
      expect(replayed?.status).toBe(live.status)
    }
  } finally {
    nativeIdentity.mockRestore()
  }
}, 60_000)

/**
 * #30932 S2: record one SGR row through the real collector, with a scripted terminal and a real retained frame,
 * and save it as a private run. A scripted recording proves source determinism; it is not native evidence.
 */
async function recordBoundSgrRun(options: { refusal?: string; ids?: string[] } = {}) {
  verifiedBatchFixture()
  let sgrState = "0"
  process.stdout.write = ((value: string) => {
    if (value === "\x1b[0m") sgrState = "0"
    if (value === "\x1b[1;3;4m") sgrState = "1;3;4"
    if (value.includes("\x1bP$qm")) {
      process.stdin.emit("data", Buffer.from(`\x1bP1$r${sgrState}m\x1b\\\x1b[?1;2c`))
    }
    return true
  }) as typeof process.stdout.write
  const geometry = { cellWidth: 2, cellHeight: 4, textWidth: 160, textHeight: 96 }
  const sentinel = { form: "basic" as const, rgb: [255, 0, 0] as const }
  const directory = mkdtempSync(join(tmpdir(), "terminfo-shadow-"))
  receiptDirectories.push(directory)
  const artifacts = join(directory, "artifacts")
  mkdirSync(artifacts)
  const blobs = new Map<string, { path: string; sha256: string }>()
  let captures = 0
  const capture = async (request: CaptureRequest & { featureId: string }) => {
    captures += 1
    const png = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==",
      "base64",
    )
    return finishCapture({
      directory: artifacts,
      onRetained: ({ path, sha256 }) => blobs.set(path, { path: "artifacts/" + basename(path), sha256 }),
      checkpoint: request,
      source: { format: "png", bytes: png, width: 160, height: 96, capturedAt: captures },
      png,
      decoded: { width: 160, height: 96, rgba: new Uint8Array(160 * 96 * 4).fill(255) },
      origin: { origin: { x: 0, y: 0 }, basis: "whole-frame fixture" },
      trace: {},
    })
  }
  vi.useFakeTimers()
  const batch = await (async () => {
    try {
      const [collected] = await Promise.all([
        runProbeBatch({
          ids: options.ids ?? ["sgr.reset"],
          subject: { kind: "term", id: "kitty", os: "linux" },
          ownedTerminal: geometryOwner(measured(24, 80)),
          prepareCapture: async ({ source: probeSource }) => {
            if (options.refusal !== undefined) {
              probeSource.captureGeometryRefusal = options.refusal
              return
            }
            probeSource.captureGeometry = { geometry, source: "measured by complete raster calibration", sentinel }
          },
          capture,
        }),
        vi.runAllTimersAsync(),
      ])
      return collected
    } finally {
      vi.useRealTimers()
    }
  })()
  batch.rawReplies["collector.traceManifest"] = JSON.stringify({ blobs: [...blobs.values()] })
  const draft = asRun(batch)
  if (!draft.subject || !draft.identity || !draft.measuredAt || !draft.origin) throw new Error("Incomplete fixture")
  const path = saveDaemonProbeRun(
    { ...draft, subject: draft.subject, identity: draft.identity, measuredAt: draft.measuredAt, origin: draft.origin },
    directory,
  )
  return { batch, directory, path, suite: { manifest, sourceRevision } }
}

/** Edit one saved private run in place, standing in for a stored run whose bytes differ from what was recorded. */
function rewriteStoredRun(path: string, edit: (run: Record<string, any>) => void) {
  const run = JSON.parse(readFileSync(path, "utf8")) as Record<string, any>
  edit(run)
  writeFileSync(path, JSON.stringify(run, null, 2) + "\n")
}

describe("#30932 S2 stored-run shadow (scripted recordings prove source determinism only, never native evidence)", () => {
  it("replays a fresh recording to agree on real timers, counts every row once and leaves the run's bytes alone", async () => {
    const recorded = await recordBoundSgrRun()
    const before = readFileSync(recorded.path)
    const stored = JSON.parse(before.toString("utf8")) as { runId: string; suiteId: string; results: unknown[] }
    const report = await shadowStoredRun(recorded.path, recorded.suite)
    expect(readFileSync(recorded.path).equals(before)).toBe(true)
    expect(report).toMatchObject({
      format: "terminfo.shadow-report",
      version: 1,
      run: {
        runId: stored.runId,
        suiteId: stored.suiteId,
        sourceRevision,
        artifact: { path: basename(recorded.path), sha256: createHash("sha256").update(before).digest("hex") },
      },
    })
    expect(report.runIncomplete).toBeUndefined()
    expect(report.rows).toEqual([
      { featureId: "sgr.reset", family: "sgr", outcome: "agree", status: "probe-todo", reasonsEqual: true },
    ])
    expect(report.families).toEqual([
      { family: "sgr", rows: 1, agree: 1, disagree: 0, incomplete: 0, notComparable: 0 },
      { family: "outer-command", rows: 0, agree: 0, disagree: 0, incomplete: 0, notComparable: 0 },
    ])
    // Rows outside the shadow stay visible with a reason; none is silently dropped.
    expect(report.excluded.map(({ reason }) => reason)).toEqual(["not executed in this run"])
    const counted = report.rows.length + report.excluded.reduce((sum, { rows }) => sum + rows, 0)
    expect(counted).toBe(stored.results.length)
  }, 60_000)

  it("reports a disagreement with both statuses and reasons when a stored status differs with complete evidence", async () => {
    const recorded = await recordBoundSgrRun()
    rewriteStoredRun(recorded.path, (run) => {
      run.results.find((row: { featureId: string }) => row.featureId === "sgr.reset").status = "probe-invalid"
    })
    const report = await shadowStoredRun(recorded.path, recorded.suite)
    const reason = "graded from a status reply only; this row is decided by what is painted"
    expect(report.rows).toEqual([
      {
        featureId: "sgr.reset",
        family: "sgr",
        outcome: "disagree",
        stored: { status: "probe-invalid", reason },
        replayed: { status: "probe-todo", reason },
      },
    ])
    expect(report.families[0]).toMatchObject({ family: "sgr", disagree: 1, agree: 0 })
  }, 60_000)

  it("names the missing clock on the preserved S1-era log instead of synthesizing its timestamps", async () => {
    const preClock = readFileSync(
      new URL("../../../probes/fixtures/s1-sgr-reset-pre-clock.callLog.json", import.meta.url),
      "utf8",
    )
    // The S1-era bytes are kept exactly as they were captured.
    expect(createHash("sha256").update(preClock).digest("hex").slice(0, 16)).toBe("1ad0590d46bc5998")
    const recorded = await recordBoundSgrRun()
    rewriteStoredRun(recorded.path, (run) => {
      run.rawReplies["sgr.reset.callLog"] = preClock
    })
    const report = await shadowStoredRun(recorded.path, recorded.suite)
    expect(report.rows).toEqual([
      {
        featureId: "sgr.reset",
        family: "sgr",
        outcome: "incomplete",
        reason: "Incomplete: call log predates the recorded source clock (sgr.reset)",
      },
    ])
  }, 60_000)

  it("is incomplete, never agree, when the capture binding or the row's log is missing or corrupt", async () => {
    const tampered = await recordBoundSgrRun()
    rewriteStoredRun(tampered.path, (run) => {
      const binding = JSON.parse(run.rawReplies["sgr.reset.captureBinding"]) as Record<string, unknown>
      run.rawReplies["sgr.reset.captureBinding"] = JSON.stringify({
        ...binding,
        calibrationId: "collector.captureCalibration.renewal.1",
      })
    })
    const bindingReport = await shadowStoredRun(tampered.path, tampered.suite)
    expect(bindingReport.runIncomplete).toMatch(/capture binding names collector.captureCalibration.renewal.1/)
    expect(bindingReport.rows).toEqual([
      expect.objectContaining({ featureId: "sgr.reset", outcome: "incomplete", reason: bindingReport.runIncomplete }),
    ])

    const missing = await recordBoundSgrRun()
    rewriteStoredRun(missing.path, (run) => {
      delete run.rawReplies["sgr.reset.callLog"]
    })
    const missingReport = await shadowStoredRun(missing.path, missing.suite)
    expect(missingReport.rows).toEqual([expect.objectContaining({ featureId: "sgr.reset", outcome: "incomplete" })])
    expect(missingReport.excluded.map(({ reason }) => reason)).toEqual(["not executed in this run"])
  }, 60_000)

  it("leaves one row incomplete, not the whole run, when a live input it checks cannot be read", async () => {
    const recorded = await recordBoundSgrRun()
    rewriteStoredRun(recorded.path, (run) => {
      run.rawReplies["collector.geometry"] = "{not json"
    })
    const report = await shadowStoredRun(recorded.path, recorded.suite)
    expect(report.runIncomplete).toBeUndefined()
    expect(report.rows).toEqual([
      expect.objectContaining({
        featureId: "sgr.reset",
        outcome: "incomplete",
        reason: expect.stringMatching(/^live inputs unreadable: /),
      }),
    ])
  }, 60_000)

  it("calls an over-time row and a refused capture not-comparable even where the statuses are equal", async () => {
    const overTime = await recordBoundSgrRun()
    rewriteStoredRun(overTime.path, (run) => {
      run.results.find((row: { featureId: string }) => row.featureId === "sgr.reset").harnessOutcome = "probe-exceeded"
    })
    expect((await shadowStoredRun(overTime.path, overTime.suite)).rows).toEqual([
      {
        featureId: "sgr.reset",
        family: "sgr",
        outcome: "not-comparable",
        input: "harness outcome probe-exceeded",
        storedStatus: "probe-todo",
      },
    ])
    const refused = await recordBoundSgrRun({ refusal: "fixture refused calibration" })
    const live = refused.batch.results.find(({ featureId }) => featureId === "sgr.reset")
    // The live finalizer's refusal kept the same status a replay grades to; it still decides nothing here.
    expect(live?.status).toBe("probe-todo")
    const report = await shadowStoredRun(refused.path, refused.suite)
    expect(report.rows).toEqual([
      {
        featureId: "sgr.reset",
        family: "sgr",
        outcome: "not-comparable",
        input: "harness outcome capture-refused",
        storedStatus: "probe-todo",
      },
    ])
    expect(report.families[0]).toMatchObject({ notComparable: 1, agree: 0, disagree: 0 })
  }, 60_000)

  it("keeps the collection's report private beside the run, where a reader of the run directory never sees it", async () => {
    const recorded = await recordBoundSgrRun()
    const before = readFileSync(recorded.path)
    vi.spyOn(serveModule, "getTrustedSuiteReceipt").mockResolvedValue({ manifest, collectorRevision: sourceRevision })
    const log = vi.spyOn(console, "log").mockImplementation(() => {})
    await shadowCollectedRun(recorded.path)
    const path = shadowReportPath(recorded.path)
    expect(path).toBe(join(recorded.directory, "shadow", basename(recorded.path, ".json") + ".shadow.json"))
    expect(nodeFs.statSync(path).mode & 0o777).toBe(0o600)
    expect(nodeFs.statSync(join(recorded.directory, "shadow")).mode & 0o777).toBe(0o700)
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual(
      JSON.parse(JSON.stringify(await shadowStoredRun(recorded.path, recorded.suite))),
    )
    expect(String(log.mock.calls.at(-1)?.[0])).toContain("Shadow sgr 1 rows: 1 agree, 0 disagree")
    // The run's own bytes are unchanged, and the directory still holds exactly one run JSON.
    expect(readFileSync(recorded.path).equals(before)).toBe(true)
    expect(nodeFs.readdirSync(recorded.directory).filter((name) => name.endsWith(".json"))).toEqual([
      basename(recorded.path),
    ])
  }, 60_000)

  it("records a failed replay as an error, never agreement, and leaves the run and the collection's result alone", async () => {
    const recorded = await recordBoundSgrRun()
    const before = readFileSync(recorded.path)
    vi.spyOn(serveModule, "getTrustedSuiteReceipt").mockImplementation(() => {
      throw new Error("Collector source is uncommitted: fixture detail")
    })
    const error = vi.spyOn(console, "error").mockImplementation(() => {})
    const log = vi.spyOn(console, "log").mockImplementation(() => {})
    await expect(shadowCollectedRun(recorded.path)).resolves.toBeUndefined()
    const report = JSON.parse(readFileSync(shadowReportPath(recorded.path), "utf8"))
    expect(report).toMatchObject({
      format: "terminfo.shadow-report",
      outcome: "shadow-error",
      run: basename(recorded.path),
      error: { name: "Error", message: "Collector source is uncommitted: fixture detail" },
    })
    expect(report).not.toHaveProperty("rows")
    const line = String(error.mock.calls.at(-1)?.[0])
    expect(line).toContain("FAILED (Error)")
    // The raw error stays in the private report.
    expect(line).not.toContain("fixture detail")
    expect(String(log.mock.calls.at(-1)?.[0])).toContain("Shadow FAILED (Error); private report")
    expect(readFileSync(recorded.path).equals(before)).toBe(true)
  }, 60_000)

  it("names a report it could not write, without overwriting what is there or touching the run", async () => {
    const recorded = await recordBoundSgrRun()
    const before = readFileSync(recorded.path)
    const path = shadowReportPath(recorded.path)
    mkdirSync(join(recorded.directory, "shadow"), { mode: 0o700 })
    writeFileSync(path, "earlier report\n")
    vi.spyOn(serveModule, "getTrustedSuiteReceipt").mockResolvedValue({ manifest, collectorRevision: sourceRevision })
    const error = vi.spyOn(console, "error").mockImplementation(() => {})
    await expect(shadowCollectedRun(recorded.path)).resolves.toBeUndefined()
    expect(String(error.mock.calls.at(-1)?.[0])).toMatch(/Shadow report for .* NOT WRITTEN to .* \(EEXIST\)/)
    expect(readFileSync(path, "utf8")).toBe("earlier report\n")
    expect(readFileSync(recorded.path).equals(before)).toBe(true)
  }, 60_000)

  it("replays non-SGR term probes from full-source call logs, flags missing logs incomplete, and retains TTY event fields (AC1+AC4)", async () => {
    verifiedBatchFixture()
    const da1 = "\x1b[?1;2c"
    process.stdout.write = ((value: string) => {
      if (value === "\x1b[?7$p\x1b[c") process.stdin.emit("data", Buffer.from("\x1b[?7;2$y" + da1))
      else if (value === "\x1b[c") process.stdin.emit("data", Buffer.from(da1))
      else if (value === "\x1b[>0q\x1b[c") process.stdin.emit("data", Buffer.from(da1))
      else if (value.startsWith("\x1b]99;i=")) process.stdin.emit("data", Buffer.from(da1))
      return true
    }) as typeof process.stdout.write
    const ids = ["device.decrpm", "device.primary-da", "device.xtversion", "extensions.osc99-kitty-notify"]
    const batch = await runProbeBatch({
      ids,
      subject: { kind: "term", id: "kitty", os: "linux" },
      ownedTerminal: geometryOwner(measured(24, 80)),
    })
    const directory = mkdtempSync(join(tmpdir(), "terminfo-shadow-term-"))
    receiptDirectories.push(directory)
    const draft = asRun(batch)
    if (!draft.subject || !draft.identity || !draft.measuredAt || !draft.origin) throw new Error("Incomplete fixture")
    const path = saveDaemonProbeRun(
      {
        ...draft,
        subject: draft.subject,
        identity: draft.identity,
        measuredAt: draft.measuredAt,
        origin: draft.origin,
      },
      directory,
    )
    const suite = { manifest, sourceRevision }
    const report = await shadowStoredRun(path, suite)
    expect(report.runIncomplete).toBeUndefined()
    for (const id of ids) {
      expect(
        report.rows.find((row) => row.featureId === id),
        id,
      ).toMatchObject({
        outcome: "agree",
        reasonsEqual: true,
      })
    }
    expect(report.families).toContainEqual({
      family: "term:device",
      rows: 3,
      agree: 3,
      disagree: 0,
      incomplete: 0,
      notComparable: 0,
    })
    expect(report.families).toContainEqual({
      family: "term:extensions",
      rows: 1,
      agree: 1,
      disagree: 0,
      incomplete: 0,
      notComparable: 0,
    })
    // Full-source log holds randomUUID draw for osc99-kitty-notify.
    const osc99Log = JSON.parse(batch.rawReplies["extensions.osc99-kitty-notify.callLog"]!) as {
      calls: Array<{ path: string }>
    }
    expect(osc99Log.calls.some((call) => call.path === "context.randomUUID")).toBe(true)
    // AC4: TTY trace retains all event fields (kind, sequence, timeoutMs, reason, raw, rawBase64, match, sentinel).
    const decrpmTrace = JSON.parse(batch.rawReplies["device.decrpm"]!) as {
      queries: Array<Record<string, unknown>>
      events: Array<Record<string, unknown>>
    }
    expect(decrpmTrace.queries[0]).toMatchObject({
      sequence: "\x1b[?7$p\x1b[c",
      reason: "reply",
      raw: expect.stringContaining("\x1b[?7;2$y"),
      rawBase64: expect.any(String),
      timeoutMs: expect.any(Number),
      match: expect.any(Array),
    })
    expect(decrpmTrace.events[0]).toMatchObject({ kind: "query", ...decrpmTrace.queries[0] })
    const xtversionTrace = JSON.parse(batch.rawReplies["device.xtversion.trace"]!) as {
      queries: Array<Record<string, unknown>>
      events: Array<Record<string, unknown>>
    }
    expect(xtversionTrace.queries[0]).toMatchObject({
      sequence: "\x1b[>0q\x1b[c",
      reason: "sentinel",
      raw: da1,
      rawBase64: Buffer.from(da1).toString("base64"),
      timeoutMs: expect.any(Number),
      match: null,
      sentinel: { atMs: expect.any(Number), graceMs: expect.any(Number) },
    })
    expect(xtversionTrace.events[0]).toMatchObject({ kind: "query", ...xtversionTrace.queries[0] })

    // Deleting a non-SGR log on a full-source run reports incomplete in its term family (never silently excluded).
    rewriteStoredRun(path, (run) => {
      delete run.rawReplies["device.decrpm.callLog"]
    })
    const missing = await shadowStoredRun(path, suite)
    expect(missing.rows.find((row) => row.featureId === "device.decrpm")).toMatchObject({
      family: "term:device",
      outcome: "incomplete",
    })

    // Legacy host-level-only logs (matchResponse, no kind) remain excluded by name for backward compatibility.
    const legacyLog = createCallLog()
    const legacySession = withCallLog({ write() {}, matchResponse: () => null }, { mode: "record", log: legacyLog })
    legacySession.finish()
    rewriteStoredRun(path, (run) => {
      for (const id of ids) run.rawReplies[id + ".callLog"] = JSON.stringify(legacyLog)
    })
    const legacy = await shadowStoredRun(path, suite)
    expect(legacy.rows).toEqual([])
    expect(legacy.excluded).toContainEqual(
      expect.objectContaining({ reason: "host-level log only (device.*)", rows: 3 }),
    )
  }, 60_000)
})

// AC1/AC3: retain the unchanged blink capture/replay path; the attribute kind has its own deciding tests.
// Images belong to the callback's run before it is sealed. Existing
// transport tests only observe replies and cannot detect a detached screenshot.
// 34127: an X window dump source is retained zstd-compressed, so this producer-to-replay chain runs for
// both source kinds; the .xwd.zst blob has to satisfy the manifest, the generic stored-byte read, the
// private-copy check and the offline replay exactly as a PNG source does.
async function retainsSameCallbackFrames(sourceFormat: "png" | "xwd", context: TestContext) {
  verifiedBatchFixture()
  // sgr.blink samples on a real 7500 ms schedule in the live callback and both replays below;
  // fake timers drive those waits so this retention contract costs no wall time per pass.
  const withFakeTimers = async <T>(operation: () => Promise<T>): Promise<T> => {
    vi.useFakeTimers()
    try {
      const [value] = await Promise.all([operation(), vi.runAllTimersAsync()])
      return value
    } finally {
      vi.useRealTimers()
    }
  }
  const writes: string[] = []
  process.stdout.write = ((value: string) => {
    writes.push(value)
    if (value.includes("\x1b[6n")) process.stdin.emit("data", Buffer.from("\x1b[1;2R"))
    return true
  }) as typeof process.stdout.write
  const directory = mkdtempSync(join(tmpdir(), "terminfo-disposable-receipts-"))
  receiptDirectories.push(directory)
  const artifacts = join(directory, "artifacts")
  mkdirSync(artifacts)
  const blobs = new Map<string, { path: string; sha256: string }>()
  const frames: ObservationFrame[] = []
  const checkpoints: Array<{ featureId: string; role: string; writes: string }> = []
  const batch = await withFakeTimers(() =>
    runProbeBatch({
      ids: ["sgr.blink"],
      ownedTerminal: geometryOwner(measured(24, 80)),
      capture: async ({ featureId, role, label }) => {
        checkpoints.push({ featureId, role, writes: writes.join("") })
        const png = Buffer.from(
          "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==",
          "base64",
        )
        const captured = await finishCapture({
          directory: artifacts,
          onRetained: ({ path, sha256 }) => blobs.set(path, { path: "artifacts/" + basename(path), sha256 }),
          checkpoint: { featureId, role, label },
          source: {
            format: sourceFormat,
            bytes: sourceFormat === "png" ? png : Buffer.from(`XWD fixture for checkpoint ${checkpoints.length}`),
            width: 1,
            height: 1,
            capturedAt: checkpoints.length,
          },
          png,
          decoded: { width: 1, height: 1, rgba: new Uint8Array([255, 0, 0, 255]) },
          origin: { origin: { x: 0, y: 0 }, basis: "whole-frame fixture" },
          trace: {},
        })
        frames.push(captured.frame)
        return captured
      },
    }),
  )
  expect(checkpoints.map(({ featureId, role }) => ({ featureId, role }))).toEqual([
    { featureId: "sgr.blink", role: "control" },
    ...Array.from({ length: 16 }, () => ({ featureId: "sgr.blink", role: "target" })),
  ])
  // The DECRQSS readback attempt writes the styled sequence to set the state it queries, so assert
  // on the rendered sample: the control frame renders it unstyled, the target frame styled.
  const styledSample = "\x1b[5mAaBb 0123456789 - terminal text"
  expect(checkpoints[0]?.writes).not.toContain(styledSample)
  expect(checkpoints[1]?.writes).toContain(styledSample)
  expect(batch.screenshotRefs).toEqual([...new Set(frames.map(({ ref }) => ref))])
  expect(batch.observations).toEqual([
    expect.objectContaining({
      featureId: "sgr.blink",
      outcome: "inconclusive",
      assertionType: "screenshot",
      reason: "insufficient-evidence",
      screenshotRef: frames[1]?.ref,
      frames,
      rawReplyRef: "sgr.blink",
    }),
  ])
  const trace = JSON.parse(batch.rawReplies["sgr.blink"]!) as { captures: unknown[] }
  expect(trace.captures).toHaveLength(17)
  // The capture writer clones the batch before persistence; recorder proxies must not escape.
  expect(structuredClone(batch)).toEqual(batch)
  expect(JSON.parse(batch.rawReplies["collector.geometry"]!)).toMatchObject({
    checks: [{ featureId: "sgr.blink", pre: { rows: 24, cols: 80 }, post: { rows: 24, cols: 80 } }],
  })
  expect(batch.suiteComplete).toBe(false)
  batch.rawReplies["collector.traceManifest"] = JSON.stringify({ blobs: [...blobs.values()] })
  // 34127: what each source kind leaves in the manifest. An XWD source is one .xwd.zst blob per frame,
  // named by its stored bytes, read back through the generic reader and decompressed to the exact dump;
  // the same blob with one byte changed is refused by that reader.
  const sourceBlobs = [...blobs.values()].filter(({ path }) => !path.endsWith(".png"))
  if (sourceFormat === "xwd") {
    expect(sourceBlobs.length).toBeGreaterThan(0)
    for (const blob of sourceBlobs) {
      expect(blob.path).toBe(`artifacts/${blob.sha256}.xwd.zst`)
      expect(zstdDecompressSync(resolveReference(directory, blob).bytes).toString()).toMatch(
        /^XWD fixture for checkpoint \d+$/,
      )
    }
    for (const frame of frames) {
      expect(sourceBlobs.some(({ sha256 }) => frame.sourceRef === `sha256:${sha256}`)).toBe(true)
    }
    const corrupt = mkdtempSync(join(tmpdir(), "terminfo-disposable-receipts-"))
    receiptDirectories.push(corrupt)
    const first = sourceBlobs[0]!
    const altered = readFileSync(join(directory, first.path))
    altered.writeUInt8(altered.readUInt8(altered.length - 1) ^ 1, altered.length - 1)
    mkdirSync(join(corrupt, "artifacts"))
    writeFileSync(join(corrupt, first.path), altered)
    expect(() => resolveReference(corrupt, first)).toThrow(/SHA256 differs/)
  } else {
    expect(sourceBlobs).toEqual([])
  }
  const draft = asRun(batch)
  const open = (candidate: typeof draft, label: string) => {
    const bytes = Buffer.from(JSON.stringify(candidate)),
      path = label + ".json"
    writeFileSync(join(directory, path), bytes, { flag: "wx" })
    return readProbeCapture(
      directory,
      {
        kind: "trace",
        trace: { path, sha256: createHash("sha256").update(bytes).digest("hex") },
        captureRunId: draft.runId,
        captureSuiteId: draft.suiteId,
        captureSourceRevision: draft.sourceRevision,
      },
      { manifest, sourceRevision, subject: draft.subject! },
    )
  }
  expect(open(draft, "source-log-positive").files.length).toBeGreaterThan(1)
  const log = readCallLog(JSON.parse(batch.rawReplies["sgr.blink.callLog"]!))
  const replay = withCallLog<TermProbeSource>(null, { mode: "replay", log })
  const negativeLog = createCallLog()
  const changedSource = Object.defineProperties(
    {},
    Object.fromEntries(
      Object.entries(Object.getOwnPropertyDescriptors(replay.context)).map(([key, descriptor]) => [
        key,
        descriptor.get
          ? { enumerable: true, configurable: true, get: () => Reflect.get(replay.context, key) }
          : { enumerable: true, configurable: true, writable: true, value: Reflect.get(replay.context, key) },
      ]),
    ),
  ) as TermProbeSource
  changedSource.capture = async (checkpoint) => ({
    ...(await replay.context.capture!(checkpoint)),
    sourceRef: "sha256:" + "e".repeat(64),
  })
  const recording = withCallLog(changedSource, { mode: "record", log: negativeLog })
  const callback = ALL_PROBES.find(({ id }) => id === "sgr.blink")?.term
  if (!callback) throw new Error("Missing retained SGR callback")
  await withFakeTimers(() => callback(recording.context))
  recording.finish()
  replay.finish()
  const negative = structuredClone(draft)
  negative.rawReplies["sgr.blink.callLog"] = JSON.stringify(negativeLog)
  expect(() => open(negative, "source-log-negative")).toThrow(/unbound blob/)

  // The same producer-made SGR bundle must survive launch cleanup and reach the
  // existing callback/finalizer twice offline. Reader-only checks miss that handoff.
  if (!draft.subject || !draft.identity || !draft.measuredAt || !draft.origin) {
    throw new Error("Incomplete retained SGR fixture")
  }
  const originalBytes = Buffer.from(JSON.stringify(draft))
  const original = join(directory, "response.json")
  writeFileSync(original, originalBytes)
  const finalRoot = mkdtempSync(join(tmpdir(), "terminfo-disposable-receipts-"))
  receiptDirectories.push(finalRoot)
  const persistenceLog = vi.spyOn(console, "log").mockImplementation(() => {})
  const saved = retainCollectedRun(
    {
      ...draft,
      subject: draft.subject,
      identity: draft.identity,
      measuredAt: draft.measuredAt,
      origin: draft.origin,
    },
    original,
    undefined,
    finalRoot,
    directory,
  )
  expect(persistenceLog).toHaveBeenCalledWith(`  Retained private collected run ${saved}`)
  persistenceLog.mockRestore()
  expect(readFileSync(join(finalRoot, "response.json"))).toEqual(originalBytes)
  const savedRun = JSON.parse(readFileSync(saved, "utf8")) as { rawReplies: Record<string, string> }
  expect(savedRun.rawReplies["collector.traceManifest"]).toBe(batch.rawReplies["collector.traceManifest"])
  rmSync(directory, { recursive: true })
  const source = {
    kind: "trace" as const,
    trace: { path: "response.json", sha256: createHash("sha256").update(originalBytes).digest("hex") },
    captureRunId: draft.runId,
    captureSuiteId: draft.suiteId,
    captureSourceRevision: draft.sourceRevision,
  }
  const expected = { manifest, sourceRevision, subject: draft.subject }
  expect(readProbeCapture(finalRoot, source, expected).files.length).toBeGreaterThan(1)
  const beforeOffline = writes.length
  // Derive the real declaration before the fake clock: native build I/O schedules the replay's
  // first timer after runAllTimersAsync has already found an empty timer queue.
  const currentManifest = await derivedSuiteManifest()
  const declaration = vi
    .spyOn(await import("../../../admin/versions.ts"), "derivedSuiteManifest")
    .mockResolvedValue(currentManifest)
  let replayed: Awaited<ReturnType<typeof runEraseReplay>>
  try {
    replayed = await withFakeTimers(() =>
      runEraseReplay(context, {
        directory: finalRoot,
        source,
        expected,
        featureId: "sgr.blink",
      }),
    )
  } finally {
    declaration.mockRestore()
  }
  expect(replayed.assertions).toHaveLength(2)
  expect(structuredClone(replayed)).toEqual(replayed)
  const live = batch.results.find(({ featureId }) => featureId === "sgr.blink")!
  for (const assertion of replayed.assertions) {
    const result = assertion.results.find(({ featureId }) => featureId === live.featureId)
    expect(result).toMatchObject({
      status: live.status,
      reason: live.reason,
      assertionType: live.assertionType,
      frames: live.frames,
      rawReplyRef: live.featureId,
    })
    expect(result?.tests).toContainEqual(expect.objectContaining({ rawReplyRef: live.featureId }))
    expect(typeof assertion.rawReplies[live.featureId]).toBe("string")
  }
  expect(writes).toHaveLength(beforeOffline)
}
for (const sourceFormat of ["png", "xwd"] as const) {
  it(
    `retains same-callback control and target frames without declaring visual support (${sourceFormat} source)`,
    (context) => retainsSameCallbackFrames(sourceFormat, context),
    30_000,
  )
}

// 27875: a controlled-Linux run with no capture directory cannot make a frame. A probe that needs
// one must say so by name, in its own result, and must not claim pixels that do not exist.
it("records a FrameUnavailable capture as a named collector error, never invented pixels", async () => {
  verifiedBatchFixture()
  process.stdout.write = (() => true) as typeof process.stdout.write
  const batch = await runProbeBatch({
    ids: ["sgr.blink"],
    ownedTerminal: geometryOwner(measured(24, 80)),
    captureRunId: "a".repeat(32),
    capture: async () => {
      const error = new Error("This run has no capture directory, so no frame is available for a probe that needs one")
      error.name = "FrameUnavailable"
      throw error
    },
  })
  expect(batch.ungradedDiagnostics["sgr.blink"]).toMatchObject({
    kind: "collector-error",
    name: "FrameUnavailable",
    message: expect.stringContaining("no capture directory"),
  })
  expect(batch.results.find((result) => result.featureId === "sgr.blink")).toMatchObject({
    status: "probe-todo",
    reason: "This run has no capture directory, so no frame is available for a probe that needs one",
    tests: [
      expect.objectContaining({
        id: "criterion",
        status: "probe-todo",
        reason: "This run has no capture directory, so no frame is available for a probe that needs one",
      }),
    ],
  })
  expect(batch.observations).toEqual([])
})

// The stub is installed only on a controlled-Linux run with no capture directory. Everywhere else
// no capture callback exists at all, and the row stays a graceful absence — but its label is the
// honest one: the DECSCUSR set and the DECRQSS query are written before the probe gives up, so the
// silence is query/no-response, never none (8753a5e2, implementing @cto 05101f84; supersedes 27875).
it("keeps today's graceful absence row when no capture callback is installed", async () => {
  verifiedBatchFixture()
  process.stdout.write = (() => true) as typeof process.stdout.write
  const batch = await runProbeBatch({
    ids: ["cursor.shape"],
    ownedTerminal: geometryOwner(measured(24, 80)),
    captureRunId: "a".repeat(32),
  })
  expect(batch.results.filter((result) => ["cursor.shape"].includes(result.featureId))).toMatchObject([
    {
      status: "probe-invalid",
      featureId: "cursor.shape",
      reason: expect.stringMatching(/no usable DECRQSS cursor-style reply;.*no pixel readback for shape/),
    },
  ])
  expect(batch.ungradedDiagnostics).toEqual({})
})

it("records an installed capture adapter failure as an error rather than quietly dropping pixels", async () => {
  verifiedBatchFixture()
  process.stdout.write = ((value: string) => {
    if (value.includes("\x1b[6n")) process.stdin.emit("data", Buffer.from("\x1b[1;2R"))
    return true
  }) as typeof process.stdout.write
  const batch = await runProbeBatch({
    ids: ["sgr.blink"],
    ownedTerminal: geometryOwner(measured(24, 80)),
    capture: () => Promise.reject(new Error("Owned window disappeared")),
  })
  expect(batch.results.filter((result) => ["sgr.blink"].includes(result.featureId))).toMatchObject([
    { status: "probe-invalid", featureId: "sgr.blink", reason: "Owned window disappeared" },
  ])
  expect(batch.screenshotRefs).toEqual([])
  expect(batch.ungradedDiagnostics).toEqual({})
})

// 27874 part 2: a receipt is bound to the run's own target BEFORE the first write. Checking it after
// the batch would mean a mismatched receipt had already authorized mutate+readback against the
// wrong app, so the refusal has to happen with nothing written.
it("refuses a receipt for another target before writing any byte", async () => {
  verifiedBatchFixture()
  const directory = mkdtempSync(join(tmpdir(), "terminfo-disposable-receipts-"))
  receiptDirectories.push(directory)
  const path = join(directory, "host-measured.json")
  writeFileSync(path, JSON.stringify(validContainerReceipt()))
  process.env.TERMINFO_DISPOSABLE_RECEIPT = path
  const writes: string[] = []
  process.stdout.write = ((text: string) => {
    writes.push(text)
    return true
  }) as typeof process.stdout.write
  await expect(
    runProbeBatch({
      ids: ["extensions.osc110-reset-fg"],
      subject: { kind: "term", id: "wezterm", os: "linux" },
    }),
  ).rejects.toThrow(/receipt declares target .*kitty.* but this run is .*wezterm/)
  expect(writes).toEqual([])
})

// A receipt that names a target cannot be bound to nothing: the caller must supply the run's own
// target, so a caller that forgot is loud rather than silently unbound.
it("refuses a receipt that names a target when the caller supplied no run target", async () => {
  verifiedBatchFixture()
  const directory = mkdtempSync(join(tmpdir(), "terminfo-disposable-receipts-"))
  receiptDirectories.push(directory)
  const path = join(directory, "host-measured.json")
  writeFileSync(path, JSON.stringify(validContainerReceipt()))
  process.env.TERMINFO_DISPOSABLE_RECEIPT = path
  const writes: string[] = []
  process.stdout.write = ((text: string) => {
    writes.push(text)
    return true
  }) as typeof process.stdout.write
  await expect(runProbeBatch({ ids: ["extensions.osc110-reset-fg"] })).rejects.toThrow(
    /no run target was supplied to bind it to/,
  )
  expect(writes).toEqual([])
})

// 28752: the run measures how its terminal decodes plain-written UTF-8 ONCE, records the fact
// beside the other collector facts, and hands every row the same answer — the context a
// plain-written oracle assumes is measured, never inherited from whatever locale launched it.
it("measures the decode context once per run and records it beside the other collector facts", async () => {
  verifiedBatchFixture()
  const actual = await vi.importActual<typeof import("../tty.ts")>("../tty.ts")
  vi.mocked(measureUtf8Decoding).mockImplementation(actual.measureUtf8Decoding)
  const replies = ["\x1b[2;1R", "\x1b[2;3R"]
  const pending = [...replies]
  const emitted: string[] = []
  process.stdout.write = ((sequence: string) => {
    emitted.push(sequence)
    if (sequence === "\x1b[6n") process.stdin.emit("data", Buffer.from(pending.shift()!))
    return true
  }) as typeof process.stdout.write
  const definition = ALL_PROBES.find((item) => item.id === "device.primary-da")!
  const originalTerm = definition.term
  const seen: Array<string | null> = []
  definition.term = async (ctx) => {
    if (!ctx.utf8Decoding) throw new Error("collector did not install the measured decode context")
    seen.push(await ctx.utf8Decoding())
    seen.push(await ctx.utf8Decoding())
    return {
      pass: false,
      observation: { outcome: "inconclusive", reason: "insufficient-evidence", assertionType: "query_reply" },
    }
  }
  try {
    const batch = await runProbeBatch({ ids: [definition.id] })
    expect(seen).toEqual(["8-bit", "8-bit", "8-bit", "8-bit"])
    expect(vi.mocked(measureUtf8Decoding)).toHaveBeenCalledTimes(1)
    expect(pending).toEqual([])
    const writes = emitted.filter((sequence) => sequence !== "\x1b[6n")
    expect(writes).toEqual(["\x1b7", "\x1b[2;1H", "\x1b[0më", "\x1b[2;1H\x1b[2X", "\x1b8"])
    expect(JSON.parse(batch.rawReplies["collector.utf8Decoding"]!)).toMatchObject({
      decoding: "8-bit",
      writes,
      queries: replies.map((raw) => ({
        sequence: "\x1b[6n",
        match: [...raw.match(/\x1b\[(\d+);(\d+)R/)!],
        reason: "reply",
        raw,
        rawBase64: Buffer.from(raw).toString("base64"),
      })),
      events: emitted.map((sequence) => ({ sequence })),
    })
    expect(batch.rawReplies[definition.id]).toBe("")
  } finally {
    definition.term = originalTerm
    vi.mocked(measureUtf8Decoding).mockRestore()
  }
})

// @dev/review2: the memo has to hold the ATTEMPT, not its fulfilled value. A row that asks again
// while the first round trip is still in flight must join it, not start a second one.
it("joins the in-flight attempt, so a row asking before it returns measures nothing twice", async () => {
  verifiedBatchFixture()
  const measured = vi.mocked(measureUtf8Decoding)
  const original = measured.getMockImplementation()
  let attempts = 0
  let release: (reading: "8-bit") => void = () => {}
  measured.mockImplementation(() => {
    attempts += 1
    return new Promise<"8-bit">((resolve) => {
      release = resolve
    })
  })
  const definition = ALL_PROBES.find((item) => item.id === "device.primary-da")!
  const originalTerm = definition.term
  definition.term = async (ctx) => {
    if (!ctx.utf8Decoding) throw new Error("collector did not install the measured decode context")
    const first = ctx.utf8Decoding()
    const second = ctx.utf8Decoding()
    release("8-bit")
    const seen = await Promise.all([first, second])
    expect(seen).toEqual(["8-bit", "8-bit"])
    return {
      pass: false,
      observation: { outcome: "inconclusive", reason: "insufficient-evidence", assertionType: "query_reply" },
    }
  }
  try {
    const batch = await runProbeBatch({ ids: [definition.id] })
    expect(attempts).toBe(1)
    expect(JSON.parse(batch.rawReplies["collector.utf8Decoding"]!)).toEqual({
      decoding: "8-bit",
      writes: [],
      queries: [],
      events: [],
    })
  } finally {
    definition.term = originalTerm
    if (original) measured.mockImplementation(original)
    else measured.mockReset()
  }
})

// @dev/review2: a failed attempt must stay failed for the batch. Retrying it per row would hide the
// failure behind a later, differently-contexted measurement and re-open the round trip every row.
it("keeps a failed attempt failed for the batch, so no later row re-measures the same context", async () => {
  verifiedBatchFixture()
  const actual = await vi.importActual<typeof import("../tty.ts")>("../tty.ts")
  const raw = "\x1b[2;1R"
  process.stdout.write = ((sequence: string) => {
    if (sequence === "\x1b[6n") process.stdin.emit("data", Buffer.from(raw))
    if (sequence === "\x1b[0më") throw new Error("the decode round trip failed")
    return true
  }) as typeof process.stdout.write
  const measured = vi.mocked(measureUtf8Decoding)
  const original = measured.getMockImplementation()
  let attempts = 0
  measured.mockImplementation(() => {
    attempts += 1
    return actual.measureUtf8Decoding()
  })
  const definition = ALL_PROBES.find((item) => item.id === "device.primary-da")!
  const originalTerm = definition.term
  const seen: string[] = []
  definition.term = async (ctx) => {
    if (!ctx.utf8Decoding) throw new Error("collector did not install the measured decode context")
    for (let ask = 0; ask < 2; ask += 1) {
      seen.push(await ctx.utf8Decoding().catch((error: Error) => `failed: ${error.message}`))
    }
    return {
      pass: false,
      observation: { outcome: "inconclusive", reason: "insufficient-evidence", assertionType: "query_reply" },
    }
  }
  try {
    const batch = await runProbeBatch({ ids: [definition.id] })
    expect(attempts).toBe(1)
    expect(seen).toEqual([
      "failed: the decode round trip failed",
      "failed: the decode round trip failed",
      "failed: the decode round trip failed",
      "failed: the decode round trip failed",
    ])
    const retained = batch.rawReplies["collector.utf8Decoding"]
    expect(retained).toBeTruthy()
    expect(JSON.parse(retained!)).not.toHaveProperty("decoding")
    expect(JSON.parse(retained!)).toMatchObject({
      writes: ["\x1b7", "\x1b[2;1H", "\x1b[0më", "\x1b8"],
      queries: [
        {
          sequence: "\x1b[6n",
          reason: "reply",
          match: [raw, "2", "1"],
          raw,
          rawBase64: Buffer.from(raw).toString("base64"),
        },
      ],
    })
  } finally {
    definition.term = originalTerm
    if (original) measured.mockImplementation(original)
    else measured.mockReset()
  }
})

it.each(["CaptureRestoreFailed", "QueryTimeout", "QueryIOError", "CapturePermissionError", "OwnershipError"])(
  "a calibration %s aborts the batch before any callback",
  async (name) => {
    verifiedBatchFixture()
    const id = "device.decrpm"
    const definition = ALL_PROBES.find((probe) => probe.id === id)
    if (!definition) throw new Error("Missing existing DECRPM facility probe")
    const original = definition.term
    let callbacks = 0
    definition.term = async () => {
      callbacks++
      return {
        pass: false,
        tests: [{ id: "criterion", status: "probe-todo", reason: "insufficient-evidence" }],
      }
    }
    const failure = Object.assign(new Error("Witnessed restore did not match the pre-paint frame"), {
      name,
    })
    try {
      await expect(
        runProbeBatch({
          ids: [id],
          ownedTerminal: geometryOwner(measured(24, 80)),
          prepareCapture: async () => {
            throw failure
          },
        }),
      ).rejects.toBe(failure)
      expect(callbacks).toBe(0)
    } finally {
      definition.term = original
    }
  },
)

it("capture preparation refuses unavailable counts instead of using output defaults", async () => {
  verifiedBatchFixture()
  let painted = false
  await expect(
    runProbeBatch({
      ids: ["device.decrpm"],
      ownedTerminal: geometryOwner(noGeometry),
      prepareCapture: async () => {
        painted = true
      },
    }),
  ).rejects.toThrow(/verified.*grid|grid.*unavailable/)
  expect(painted).toBe(false)
})

it("capture preparation refuses a changed owned grid before a query callback can paint a stale subset", async () => {
  verifiedBatchFixture()
  vi.spyOn(process.stdout, "write").mockReturnValue(true)
  let painted = false
  await expect(
    runProbeBatch({
      ids: ["device.decrpm"],
      ownedTerminal: geometryOwner(measured(24, 80), async () => measured(30, 120)),
      prepareCapture: async () => {
        painted = true
      },
    }),
  ).rejects.toThrow(/grid.*changed|grid.*disagree/)
  expect(painted).toBe(false)
})

it("a retained terminal grid reply supplies preparation counts when declared size is unavailable", async () => {
  verifiedBatchFixture()
  vi.spyOn(process.stdout, "write").mockReturnValue(true)
  let seen: number[] | undefined
  const raw = "\x1b[8;30;120t"
  await runProbeBatch({
    ids: ["device.decrpm"],
    ownedTerminal: geometryOwner(noGeometry),
    geometryCorroboration: {
      status: "uncorroborated",
      rows: 30,
      cols: 120,
      query: {
        sequence: "\x1b[18t",
        outbound: "\x1b[18t\x1b[c",
        reason: "reply",
        raw,
        rawBase64: Buffer.from(raw).toString("base64"),
      },
    },
    prepareCapture: async ({ source: probeSource }) => {
      seen = [probeSource.rows, probeSource.cols]
    },
  })
  expect(seen).toEqual([30, 120])
})

it.each(["conflict", "malformed", "live mismatch"] as const)(
  "capture refuses %s without painting and retains the 18t evidence",
  async (fault) => {
    verifiedBatchFixture()
    vi.spyOn(process.stdout, "write").mockReturnValue(true)
    let painted = false
    const raw = "\x1b[8;30;120t"
    const batch = await runProbeBatch({
      ids: ["device.decrpm"],
      ownedTerminal: geometryOwner(measured(24, 80)),
      geometryCorroboration: {
        status: fault === "live mismatch" ? "agree" : fault,
        rows: 30,
        cols: 120,
        query: {
          sequence: "\x1b[18t",
          outbound: "\x1b[18t\x1b[c",
          reason: "reply",
          raw,
          rawBase64: Buffer.from(raw).toString("base64"),
        },
      },
      prepareCapture: async () => {
        painted = true
      },
    })
    expect(painted).toBe(false)
    expect(batch.rawReplies["collector.captureCalibration.trace"]).toContain(raw.replaceAll("\x1b", "\\u001b"))
    expect(JSON.parse(batch.rawReplies["collector.captureCalibration.trace"]!)).toMatchObject({
      refusal: expect.stringMatching(/grid.*disagree|grid.*malformed/),
    })
  },
)

// 33917 (@cto 860aef2f after-merge read): the deleted cursor-mode group was the only unified.test.ts case that
// drove the real calibrateCaptureOrigin to a refusal and checked the batch. Keep that boundary on a
// still-reachable refusal: the paint is observed only in the alpha byte, so the solid witness has no changed RGB.
it("a solid-grid refusal reaches the capture rows as probe-todo and leaves query rows graded", async () => {
  verifiedBatchFixture()
  vi.spyOn(process.stdout, "write").mockImplementation(((text: string) => {
    if (text === "\x1b[c") process.stdin.emit("data", Buffer.from("\x1b[?62;4c"))
    return true
  }) as typeof process.stdout.write)
  const frame = (alpha: number) => {
    const rgba = new Uint8Array(8 * 8 * 4)
    for (let offset = 3; offset < rgba.length; offset += 4) rgba[offset] = alpha
    return { width: 8, height: 8, rgba }
  }
  let calls = 0
  const capture = vi.fn()
  const captureRaw = vi.fn(async () => frame((calls += 1) > 2 && (calls += 0) <= 4 ? 255 : 0))
  const batch = await runProbeBatch({
    ids: ["device.primary-da", "erase.line.all"],
    ownedTerminal: geometryOwner(measured(24, 80)),
    capture,
    prepareCapture: async ({ source: probeSource }) => {
      await calibrateCaptureOrigin({ ctx: probeSource, timeoutMs: 100, captureRaw })
    },
  })
  expect(batch.observations).toContainEqual(
    expect.objectContaining({ featureId: "device.primary-da", outcome: "supported", assertionType: "query_reply" }),
  )
  expect(batch.results.find((result) => result.featureId === "erase.line.all")).toMatchObject({
    status: "probe-todo",
    reason: expect.stringMatching(/no changed pixels/),
  })
  expect(JSON.parse(batch.rawReplies["collector.captureCalibration.trace"]!)).toMatchObject({
    refusal: expect.stringMatching(/no changed pixels/),
  })
  expect(capture).not.toHaveBeenCalled()
})

// 34672 (@cto warp-geometry-ruling-1252, Q1 option 1): a reply that agrees on columns and differs only in
// rows no longer refuses before painting. The complete-raster calibration tests ONE candidate - the stable
// owned PTY grid - and the conflict stays in the trace exactly as the terminal answered it.
it("lets the complete-raster calibration test the owned grid on a rows-only conflict", async () => {
  verifiedBatchFixture()
  vi.spyOn(process.stdout, "write").mockReturnValue(true)
  const raw = "\x1b[8;39;123t"
  const handed: Array<[number, number]> = []
  const batch = await runProbeBatch({
    ids: ["device.decrpm"],
    ownedTerminal: geometryOwner(measured(45, 123)),
    geometryCorroboration: {
      status: "conflict-rows-only",
      rows: 39,
      cols: 123,
      query: {
        sequence: "\x1b[18t",
        outbound: "\x1b[18t\x1b[c",
        reason: "reply",
        raw,
        rawBase64: Buffer.from(raw).toString("base64"),
      },
    },
    prepareCapture: async ({ source }) => {
      handed.push([source.rows, source.cols])
      source.captureGeometry = {
        geometry: { cellWidth: 8, cellHeight: 16, textWidth: 984, textHeight: 720 },
        source: "measured by complete raster calibration" as const,
      }
    },
  })
  expect(handed, "the only candidate painted is the owned PTY grid").toEqual([[45, 123]])
  const trace = JSON.parse(batch.rawReplies["collector.captureCalibration.trace"]!) as {
    grid?: { rows: number; cols: number }
    refusal?: string
    geometryCorroboration?: { status: string; rows?: number; cols?: number }
  }
  expect(trace.grid, "the reply's 39 rows never becomes the candidate").toEqual({ rows: 45, cols: 123 })
  expect(trace.refusal, "a verified candidate is not a refusal").toBeUndefined()
  expect(trace.geometryCorroboration, "the conflict is preserved as observed").toMatchObject({
    status: "conflict-rows-only",
    rows: 39,
    cols: 123,
  })
  expect(batch.rawReplies["collector.geometry"]).toContain('"conflict-rows-only"')
  expect(batch.rawReplies["collector.geometry"]).toContain('"rows":39')
})

// Condition 3: a conflict stops blocking a row only with that same run's complete-raster proof. A failed
// proof for the owned candidate leaves the refusal set, and the row says so by name.
it("keeps a rows-only conflict blocking a row when the raster proof fails", async () => {
  verifiedBatchFixture()
  vi.spyOn(process.stdout, "write").mockReturnValue(true)
  const raw = "\x1b[8;39;123t"
  const refusal = "complete raster calibration measured 39 rows for the owned 45-row candidate"
  const batch = await runProbeBatch({
    ids: ["extensions.osc8"],
    ownedTerminal: geometryOwner(measured(45, 123)),
    geometryCorroboration: {
      status: "conflict-rows-only",
      rows: 39,
      cols: 123,
      query: {
        sequence: "\x1b[18t",
        outbound: "\x1b[18t\x1b[c",
        reason: "reply",
        raw,
        rawBase64: Buffer.from(raw).toString("base64"),
      },
    },
    prepareCapture: async ({ source }) => {
      source.captureGeometryRefusal = refusal
    },
  })
  const row = batch.results.find((result) => result.featureId === "extensions.osc8")
  expect(row?.reason, "the row names the failed proof, not a silent pass").toContain(refusal)
  expect(row?.status).not.toBe("supported")
  expect(batch.observations.find((item) => item.featureId === "extensions.osc8")?.assertionType).not.toBe("pixels")
  expect((JSON.parse(batch.rawReplies["collector.captureCalibration.trace"]!) as { refusal?: string }).refusal).toBe(
    refusal,
  )
})

// 34672 condition 3 covers every geometry-dependent row, not only the rows that capture: a query row
// reaches its verdict from the same conflicting grid, so it may not run before this run's complete-raster
// proof is installed (@cto rows-only finding, cursor.position-report).
const rowsOnlyConflictReply = () => {
  const raw = "\x1b[8;39;123t"
  return {
    status: "conflict-rows-only" as const,
    rows: 39,
    cols: 123,
    query: {
      sequence: "\x1b[18t" as const,
      outbound: "\x1b[18t\x1b[c" as const,
      reason: "reply" as const,
      raw,
      rawBase64: Buffer.from(raw).toString("base64"),
    },
  }
}

const serveCursorReplies = (writes: string[]) => {
  const replies = ["\x1b[1;4R", "\x1b[3;6R"]
  process.stdout.write = ((text: string) => {
    writes.push(text)
    if (text.includes("\x1b[6n")) {
      const reply = replies.shift()
      if (reply) queueMicrotask(() => process.stdin.emit("data", Buffer.from(reply)))
    }
    return true
  }) as typeof process.stdout.write
  return replies
}

it("blocks a geometry-dependent query row when a rows-only conflict has no installed proof", async () => {
  verifiedBatchFixture()
  const writes: string[] = []
  serveCursorReplies(writes)
  const batch = await runProbeBatch({
    ids: ["cursor.position-report"],
    subject: { kind: "term", id: "warp", os: "darwin" },
    ownedTerminal: geometryOwner(measured(45, 123)),
    geometryCorroboration: rowsOnlyConflictReply(),
  })
  const row = batch.results.find((result) => result.featureId === "cursor.position-report")
  expect(JSON.parse(batch.rawReplies["cursor.position-report"]!), "the row never sends its CPR queries").toEqual({
    writes: [],
    queries: [],
    events: [],
  })
  expect(row?.status).toBe("probe-invalid")
  expect(row?.reason).toContain("complete-raster proof")
  expect(batch.observations.find((item) => item.featureId === "cursor.position-report")).toBeUndefined()
})

it("blocks a geometry-dependent query row when the renewal refuses after RIS", async () => {
  verifiedBatchFixture()
  const writes: string[] = []
  serveCursorReplies(writes)
  let preparations = 0
  const batch = await runProbeBatch({
    ids: ["reset.ris", "cursor.position-report"],
    subject: { kind: "term", id: "warp", os: "darwin" },
    ownedTerminal: geometryOwner(measured(45, 123)),
    geometryCorroboration: rowsOnlyConflictReply(),
    prepareCapture: async ({ source }) => {
      preparations++
      if (preparations === 1) {
        source.captureGeometry = {
          geometry: { cellWidth: 8, cellHeight: 16, textWidth: 984, textHeight: 720 },
          source: "measured by complete raster calibration" as const,
        }
      } else {
        source.captureGeometryRefusal = "renewal fixture refused"
      }
    },
  })
  const reset = batch.results.find((result) => result.featureId === "reset.ris")
  const cursor = batch.results.find((result) => result.featureId === "cursor.position-report")
  expect(reset?.reason, "the first row runs on the installed proof").not.toContain("complete-raster proof")
  expect(cursor?.status).toBe("probe-invalid")
  expect(cursor?.reason).toContain("renewal fixture refused")
  expect(JSON.parse(batch.rawReplies["cursor.position-report"]!), "the row never sends its CPR queries").toEqual({
    writes: [],
    queries: [],
    events: [],
  })
})

it("runs a geometry-dependent query row when the rows-only conflict carries this run's proof", async () => {
  verifiedBatchFixture()
  const writes: string[] = []
  const replies = serveCursorReplies(writes)
  const batch = await runProbeBatch({
    ids: ["cursor.position-report"],
    subject: { kind: "term", id: "warp", os: "darwin" },
    ownedTerminal: geometryOwner(measured(45, 123)),
    geometryCorroboration: rowsOnlyConflictReply(),
    prepareCapture: async ({ source }) => {
      source.captureGeometry = {
        geometry: { cellWidth: 8, cellHeight: 16, textWidth: 984, textHeight: 720 },
        source: "measured by complete raster calibration" as const,
      }
    },
  })
  const row = batch.results.find((result) => result.featureId === "cursor.position-report")
  expect(row?.status, "an installed proof keeps the row independent").toBe("supported")
  expect(replies, "both CPR replies are consumed by the row that ran").toHaveLength(0)
})

// Condition 1: the owned grid must still be the one the grant measured. A move since the grant keeps its
// existing failure path - it never becomes a candidate.
it("refuses a rows-only conflict when the owned grid moved since the grant", async () => {
  verifiedBatchFixture()
  vi.spyOn(process.stdout, "write").mockReturnValue(true)
  const raw = "\x1b[8;39;123t"
  let painted = false
  await expect(
    runProbeBatch({
      ids: ["device.decrpm"],
      ownedTerminal: geometryOwner(measured(45, 123), async () => measured(46, 123)),
      geometryCorroboration: {
        status: "conflict-rows-only",
        rows: 39,
        cols: 123,
        query: {
          sequence: "\x1b[18t",
          outbound: "\x1b[18t\x1b[c",
          reason: "reply",
          raw,
          rawBase64: Buffer.from(raw).toString("base64"),
        },
      },
      prepareCapture: async () => {
        painted = true
      },
    }),
  ).rejects.toThrow(/grid.*changed|grid.*disagree/)
  expect(painted).toBe(false)
})

it("an 18t timeout aborts capture preparation instead of recording a terminal refusal", async () => {
  verifiedBatchFixture()
  vi.spyOn(process.stdout, "write").mockReturnValue(true)
  let painted = false
  await expect(
    runProbeBatch({
      ids: ["device.decrpm"],
      ownedTerminal: geometryOwner(measured(24, 80)),
      geometryCorroboration: {
        status: "silent",
        query: {
          sequence: "\x1b[18t",
          outbound: "\x1b[18t\x1b[c",
          reason: "timeout",
          raw: "",
          rawBase64: "",
        },
      },
      prepareCapture: async () => {
        painted = true
      },
    }),
  ).rejects.toThrow(/18t.*timed out/)
  expect(painted).toBe(false)
})

// 30035: unknown prior modes must retain the plain diagnostic outcomes through the actual
// preparation owner, without painting or promoting their replies into qualification state.
// Existing raw-outcome tests do not exercise this callback or its run-owned retained trace.
it.each([25, 7].flatMap((missing) => ["reply", "malformed", "timeout"].map((diagnostic) => ({ missing, diagnostic }))))(
  "text preparation retains $diagnostic diagnostics when prior mode $missing is unavailable",
  async ({ missing, diagnostic }) => {
    verifiedBatchFixture()
    vi.useFakeTimers()
    const da1 = "\x1b[?62;4c"
    const plain = ["\x1b[?25$p", "\x1b[?7$p"]
    const raw =
      diagnostic === "reply"
        ? ["\x1b[?25;4$y", "\x1b[?7;0$y"]
        : diagnostic === "malformed"
          ? ["\x1b[?25;5$y", "\x1b[?70;1$y"]
          : ["", ""]
    const sentAt = new Map<string, number>()
    vi.spyOn(process.stdout, "write").mockImplementation(((text: string) => {
      sentAt.set(text, Date.now())
      for (const mode of [25, 7]) {
        if (text === `\x1b[?${mode}$p\x1b[c`) {
          const prior = mode === missing ? (mode === 25 ? "" : `\x1b[?${mode};0$y`) : `\x1b[?${mode};1$y`
          process.stdin.emit("data", Buffer.from(prior + da1))
        }
      }
      const index = plain.indexOf(text)
      if (index >= 0 && raw[index]) process.stdin.emit("data", Buffer.from(raw[index]!))
      if (text === "\x1b[c") process.stdin.emit("data", Buffer.from(da1))
      answerStatus(text)
      return true
    }) as typeof process.stdout.write)
    const capture = vi.fn(async () => {
      throw new Error("unavailable prior modes must not capture")
    })
    let qualification: TextQualification | undefined
    let preparedAt: number | undefined
    try {
      const pending = runProbeBatch({
        ids: ["device.primary-da"],
        ownedTerminal: geometryOwner(measured(24, 80)),
        prepareCapture: async ({ source: probeSource }) => {
          qualification = await collectTextQualification({ ctx: probeSource, recipe: "macos-text-cells-v1", capture })
          preparedAt = Date.now()
        },
      })
      const [batch] = await Promise.all([pending, vi.runAllTimersAsync()])
      const trace = JSON.parse(batch.rawReplies["collector.captureCalibration.trace"]!)
      expect(trace).toMatchObject({
        writes: [],
        captures: [],
        queries: [
          { sequence: "\x1b[?25$p\x1b[c" },
          { sequence: "\x1b[?7$p\x1b[c" },
          ...plain.flatMap((sequence, index) => [
            // The first question got no usable answer, so the status question goes out before the second.
            ...(index === 1 && diagnostic !== "reply"
              ? [{ sequence: "\x1b[5n", raw: "\x1b[0n", reason: "reply" }]
              : []),
            {
              sequence,
              raw: raw[index],
              rawBase64: Buffer.from(raw[index]!).toString("base64"),
              reason: diagnostic === "reply" ? "reply" : "timeout",
            },
          ]),
        ],
      })
      if (diagnostic !== "reply") {
        expect(sentAt.get(plain[1]!)! - sentAt.get(plain[0]!)!).toBe(5000)
        expect(preparedAt! - sentAt.get(plain[1]!)!).toBe(5000)
      }
      expect(qualification?.shapes).toEqual(
        ["mid-line-gap", "trailing-gap", "soft-wrap", "prior-scrollback", "empty-last-row"].map((shape) => ({
          shape,
          reason: `Prior cursor visibility or autowrap state is unavailable (DECTCEM=${missing === 25 ? "null" : "set"}, DECAWM=${missing === 7 ? "unknown" : "set"})`,
        })),
      )
      expect(capture).not.toHaveBeenCalled()
      expect(batch.observations).toContainEqual(
        expect.objectContaining({ featureId: "device.primary-da", outcome: "supported", assertionType: "query_reply" }),
      )
    } finally {
      vi.useRealTimers()
    }
  },
)

// A disposable window can still show a wrapped launcher command at qualification time. Prepare its
// visible page, retain all five fixture reads even if prior modes are unavailable, and use the
// disposal ending. The restoration path still measures its original state.
it.each([
  { disposal: false, priorAvailable: true },
  { disposal: false, priorAvailable: false },
  { disposal: true, priorAvailable: true },
  { disposal: true, priorAvailable: false },
])(
  "text qualification ending disposal=$disposal priorAvailable=$priorAvailable",
  async ({ disposal, priorAvailable }) => {
    verifiedBatchFixture()
    vi.useFakeTimers()
    const writes: string[] = []
    const da1 = "\x1b[?62;4c"
    let startupTextVisible = disposal
    vi.spyOn(process.stdout, "write").mockImplementation(((text: string) => {
      writes.push(text)
      if (text.includes("\x1b[2J")) startupTextVisible = false
      for (const mode of [25, 7]) {
        if (text === `\x1b[?${mode}$p\x1b[c`) {
          process.stdin.emit("data", Buffer.from(`\x1b[?${mode};${priorAvailable ? 2 : 0}$y${da1}`))
        }
        if (text === `\x1b[?${mode}$p`) process.stdin.emit("data", Buffer.from(`\x1b[?${mode};0$y`))
      }
      if (text === "\x1b[c") process.stdin.emit("data", Buffer.from(da1))
      return true
    }) as typeof process.stdout.write)
    const blank = `sha256:${createHash("sha256")
      .update(Array.from({ length: 24 }, () => " ".repeat(80)).join("\n"))
      .digest("hex")}`
    const capture = vi.fn(
      async ({ role, label }: { role: ObservationFrame["role"]; label: string }): Promise<ObservationFrame> => {
        if (startupTextVisible) throw new Error("Terminal.app returned 28 logical lines for a 30-row startup screen")
        return {
          kind: "text-cells",
          role,
          label,
          capturedAt: 1,
          ref: blank,
          frameDigest: blank,
          cellDigest: blank,
          cellRectangle: { top: 1, left: 1, bottom: 24, right: 80 },
        }
      },
    )
    let qualification: TextQualification | undefined
    let endingWrites: string[] = []
    try {
      const pending = runProbeBatch({
        ids: ["device.primary-da"],
        ownedTerminal: geometryOwner(measured(24, 80)),
        prepareCapture: async ({ source: probeSource }) => {
          qualification = await collectTextQualification({
            ctx: probeSource,
            recipe: "macos-text-cells-v1",
            capture,
            ...(disposal && { ending: "owned-window-disposal" as const }),
          })
          endingWrites = [...writes]
        },
      })
      const [batch] = await Promise.all([pending, vi.runAllTimersAsync()])
      const trace = JSON.parse(batch.rawReplies["collector.captureCalibration.trace"]!) as {
        queries: unknown[]
        writes: string[]
      }
      expect(qualification?.shapes).toHaveLength(5)
      expect(capture).toHaveBeenCalledTimes(disposal ? 11 : priorAvailable ? 12 : 0)
      expect(trace.queries).toHaveLength(priorAvailable ? (disposal ? 2 : 4) : 4)
      if (disposal) {
        expect(endingWrites.slice(-2)).toEqual(["\x1b[?25h", "\x1b[0m\x1b[2J\x1b[H"])
        expect(capture.mock.calls.map(([checkpoint]) => checkpoint.label)).not.toContain(
          "text qualification restored blank grid",
        )
      } else if (!priorAvailable) {
        expect(trace.writes).toEqual([])
        expect(qualification?.shapes.every((shape) => "reason" in shape)).toBe(true)
      } else {
        expect(endingWrites.slice(-6)).toEqual([
          "\x1b[?7l",
          "\x1b[?25h",
          "\x1b[0m\x1b[2J\x1b[H",
          "\x1b[?25l",
          "\x1b[?25$p\x1b[c",
          "\x1b[?7$p\x1b[c",
        ])
      }
    } finally {
      vi.useRealTimers()
    }
  },
)

// The new execution contract requires the direct native batch to record status at its real
// callback attempt. Existing observation/coverage assertions cannot prove frozen-catalog TODOs.
it("records actual native callback failure and leaves an unscheduled frozen capability TODO", async () => {
  const { initializeRunDraft } = await import("@terminfo/probe-defs")
  const id = "device.decrpm"
  const definition = ALL_PROBES.find((probe) => probe.id === id)!
  const original = definition.term
  const draft = initializeRunDraft({
    source: { kind: "live" },
    runId: "native-status-attempt",
    sourceRevision,
    manifest: { ...manifest, schemaVersion: 4, catalogIds: [id, "unimplemented.capability"] },
    intendedSubject: { kind: "term", id: "kitty" },
  })
  try {
    definition.term = async () => {
      throw new Error("deterministic callback failure")
    }
    const batch = await runProbeBatch({ ids: [id], draft })
    expect(batch.results.find((result) => result.featureId === id)).toMatchObject({
      status: "probe-invalid",
      attempt: { scope: "probe" },
    })
    expect(batch.results.find((result) => result.featureId === "unimplemented.capability")).toMatchObject({
      status: "probe-todo",
      attempt: { scope: "none" },
      tests: [],
    })
  } finally {
    definition.term = original
  }
})

// Existing native tests retained framed observations but never distinguished an attempted broken
// comparison from a still-unattempted required review at the callback-to-writer handoff.
it("forwards explicit callback tests through the actual native batch attempt without inferring review from frames", async () => {
  const { sgrCaptureFrames } = await import("../../../probe-defs/src/helpers.ts")
  const { cropPositionRefusal } = await import("../../../probe-defs/src/region-readback.ts")
  const id = "device.decrpm"
  const definition = ALL_PROBES.find((probe) => probe.id === id)!
  const original = definition.term
  const frames = [
    {
      role: "control" as const,
      label: "control",
      ref: `sha256:${"a".repeat(64)}`,
      capturedAt: 1,
      regionRectangle: { x: 0, y: 0, width: 10, height: 20 },
    },
    {
      role: "target" as const,
      label: "target",
      ref: `sha256:${"b".repeat(64)}`,
      capturedAt: 2,
      regionRectangle: { x: 0, y: 26, width: 10, height: 20 },
    },
  ]
  try {
    definition.term = async () =>
      cropPositionRefusal({
        id,
        compared: frames.map((frame) => ({ role: frame.role, rectangle: frame.regionRectangle })),
        response: "unequal crop positions",
        frames,
        screenshotRef: frames[1]!.ref,
      })!
    const failed = await runProbeBatch({ ids: [id] })
    expect(failed.results.find((result) => result.featureId === id)).toMatchObject({
      status: "probe-invalid",
      criterionBranch: "same-crop-comparison",
      tests: [{ id: "comparison", status: "probe-invalid", attempt: { scope: "probe" } }],
    })
    definition.term = async () => {
      let next = 0
      return sgrCaptureFrames(
        {
          write() {},
          capture: async () => frames[next++]!,
        } as unknown as import("@terminfo/probe-defs").TermProbeSource,
        "control",
        "target",
        "visual target",
      )
    }
    const pending = await runProbeBatch({ ids: [id] })
    const recorded = pending.results.find((result) => result.featureId === id)!
    expect(recorded.status).toBe("probe-todo")
    expect(recorded.criterionBranch).toBe("visual-review")
    expect(recorded.tests.find((check) => check.id === "review")).toMatchObject({
      status: "probe-todo",
      attempt: { scope: "none" },
    })
    expect(pending.assertions.find((assertion) => assertion.featureId === id)?.expected).toContain("visual target")
  } finally {
    definition.term = original
  }
})

// AC1–AC3 (#31677): the forwarding test above replaces the callback with a valid helper.
// These actual producers previously retained frames but defaulted to FAILURE with no review.
// Frames and decisions here are explicit collector fixtures, never terminal qualification evidence.
it.each([
  ["modes.xtpushsgr", 2, /bold.*not italic/i],
  ["modes.xtpopsgr", 2, /bold.*not italic/i],
  ["modes.xtsave", 2, /row 2/],
  ["modes.xtrestore", 2, /row 2/],
  ["modes.xtpushcolors", 2, /blue/, true],
  ["modes.xtpopcolors", 2, /blue/, true],
  ["modes.alt-screen.exit", 3, /PRIMARY.*ALTONLY/],
  ["modes.altscreen-47", 3, /MAIN47.*ALT47/],
  ["modes.altscreen-1047", 3, /second entry/i],
  ["modes.left-right-margin", 2, /column 6/],
  ["modes.insert-replace", 2, /XABCD/],
  ["cursor.shape", 2, /cursor cell/i],
] as const)("retains actual %s capture through its criterion and the canonical reader", async (id, count, expected, samePalette = false) => {
  verifiedBatchFixture()
  vi.useFakeTimers()
  const ownManifest = {
    ...manifest,
    schemaVersion: 4 as const,
    catalogIds: [id],
    probes: { term: [id], lib: [], mux: [] },
  } satisfies ProbeSuiteManifest
  const draft = initializeRunDraft({
    runId: `native-visual-${id}`,
    sourceRevision,
    source: { kind: "live" },
    manifest: ownManifest,
    intendedSubject: { kind: "term", id: "kitty", version: "0.49.1" },
  })
  draft.subject = {
    kind: "term",
    id: "kitty",
    version: "0.49.1",
    os: "linux",
    osVersion: null,
    outerTerminal: null,
    mux: null,
    config: null,
    permissions: "fixture capture",
  }
  draft.identity = "verified"
  draft.measuredAt = "2026-10-29T15:00:00.000Z"
  draft.origin = { kind: "collector" }
  let captures = 0
  let witness = "blank"
  const pixelGeometry = { cellWidth: 8, cellHeight: 16, textWidth: 640, textHeight: 384 }
  const digest = (value: string) => `sha256:${createHash("sha256").update(value).digest("hex")}`
  const makeCapture =
    (unchangingPixels = false) =>
    async ({
      role,
      label,
      cells,
    }: {
      role: "control" | "target"
      label: string
      cells?: { top: number; left: number; bottom: number; right: number }
    }) => {
      const capturedAt = ++captures
      const lowerLabel = label.toLowerCase()
      // Constructed fixture planes prove that the collector maps each requested crop to pixels
      // and carries the witness through the new reader. The distinct third target stays unknown
      // to the comparison; it is never evidence of terminal qualification.
      const phase =
        id === "cursor.shape"
          ? lowerLabel.includes("stability") || lowerLabel.includes("made-up")
            ? "stable"
            : lowerLabel.replace(/ again$/, "")
          : unchangingPixels
            ? "unchanged"
            : lowerLabel.includes("stability")
              ? "stable"
              : lowerLabel.includes("paint witness") || lowerLabel.includes("baseline")
                ? witness
                : lowerLabel.includes("pre-edit seed")
                  ? "seed"
                  : lowerLabel.includes("post-sequence target")
                    ? id === "modes.alt-screen.exit"
                      ? "expected"
                      : "third"
                    : lowerLabel.includes("expected frame")
                      ? "expected"
                      : lowerLabel.includes("ignored-attribute")
                        ? (samePalette ? "expected" : "ignored")
                        : lowerLabel.includes("setup reference")
                          ? "seed"
                          : "fixture"
      const regionRectangle = cells
        ? {
            x: (cells.left - 1) * pixelGeometry.cellWidth,
            y: (cells.top - 1) * pixelGeometry.cellHeight,
            width: (cells.right - cells.left + 1) * pixelGeometry.cellWidth,
            height: (cells.bottom - cells.top + 1) * pixelGeometry.cellHeight,
          }
        : undefined
      return {
        frame: {
          role,
          label,
          capturedAt,
          ref: `sha256:${createHash("sha256").update(`fixture frame ${capturedAt}`).digest("hex")}`,
          ...(cells && regionRectangle
            ? {
                pixelsDigest: digest(`whole:${phase}`),
                regionDigest: digest(`crop:${cells.top},${cells.left},${cells.bottom},${cells.right}:${phase}`),
                regionRectangle,
              }
            : {}),
        },
        trace: {},
      }
    }
  let cursorReply = "\x1b[2;3R"
  process.stdout.write = ((chunk: string | Uint8Array) => {
    const bytes = typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8")
    if (bytes.includes("\x1b[2;3H")) cursorReply = "\x1b[2;3R"
    else if (bytes.includes("\x1b[3;2H")) cursorReply = "\x1b[3;2R"
    else if (id === "modes.alt-screen.exit" && bytes === "\x1b[?1049l") cursorReply = "\x1b[2;3R"
    if ((id === "cursor.shape" || id === "modes.alt-screen.exit") && bytes === "\x1b[6n") {
      process.stdin.emit("data", Buffer.from(cursorReply))
    }
    answerStatus(bytes)
    if (/^\x1b\[\d+;\d+H.$/.test(bytes)) witness = bytes.slice(-1)
    return true
  }) as typeof process.stdout.write
  try {
    const pending = runProbeBatch({
      ids: [id],
      draft,
      ownedTerminal: geometryOwner(measured(24, 80)),
      prepareCapture: async ({ source }) => {
        source.captureGeometry = { geometry: pixelGeometry, source: "measured by complete raster calibration" }
      },
      capture: makeCapture(),
      ...(id === "cursor.shape" && {
        input: {
          injectKey: async () => {
            process.stdin.emit("data", Buffer.from("a"))
          },
          injectClick: async () => {},
        },
      }),
    })
    const [batch] = await Promise.all([pending, vi.runAllTimersAsync()])
    expect(batch.ungradedDiagnostics).toEqual({})
    const result = batch.results.find((entry) => entry.featureId === id)!
    if (id === "modes.alt-screen.exit" || id === "cursor.shape") {
      // A real successful alternate-marker control cites the initial stability pair in its response.
      // Those cleared-canvas digests differ from every later primary/alternate/witness capture.
      if (id === "cursor.shape") {
        expect(result).toMatchObject({
          status: "supported",
          criterionBranch: "cursor-shape-same-run",
          assertionType: "screenshot",
        })
        expect(result.tests).toMatchObject([
          { id: "capture", status: "supported" },
          { id: "review", status: "supported" },
        ])
        expect(result.frames).toHaveLength(7)
      } else {
        expect(result.tests).toMatchObject([
          { id: "primary-marker-restored", status: "supported", assertionRefs: [0] },
          { id: "alternate-marker-control", status: "supported", assertionRefs: [1] },
          { id: "saved-cursor-restored", status: "supported", assertionRefs: [2] },
        ])
      }
      expect(batch.assertions).toHaveLength(id === "cursor.shape" ? 2 : 3)
      Object.assign(draft.rawReplies, batch.rawReplies)
      draft.results = batch.results
      draft.assertions = batch.assertions
      draft.screenshotRefs = batch.screenshotRefs
      const read = parseRun(
        "native-visual-stability-fixture.json",
        JSON.stringify(draft),
        [id],
        new Map([[probeHash, ownManifest]]),
      )
      expect(read.results?.[0]).toMatchObject({
        status: "supported",
        frames: result.frames,
      })
      if (id !== "cursor.shape") {
        expect(read.results?.[0]?.frames?.filter((frame) => frame.label.includes("capture stability"))).toHaveLength(2)
      }
      expect(read.assertions).toHaveLength(id === "cursor.shape" ? 2 : 3)
      return
    }
    if (batch.assertions.length === 0) {
      expect(result).toMatchObject({ status: "probe-todo" })
      if (samePalette) expect(result.tests[0]?.reason).toContain("palette references painted the same colour")
      expect(result.frames!.length).toBeGreaterThanOrEqual(8)
      expect(
        result.frames!.every((frame) => Boolean(frame.regionDigest && frame.pixelsDigest && frame.regionRectangle)),
      ).toBe(true)
      Object.assign(draft.rawReplies, batch.rawReplies)
      draft.results = batch.results
      draft.assertions = batch.assertions
      draft.screenshotRefs = batch.screenshotRefs
      if (!result.tests.some((check) => check.id === "review")) {
        expect(
          result.tests.every(
            (check) => check.status === "probe-todo" && check.reason?.includes("a third distinct frame"),
          ),
        ).toBe(true)
        const decoded = decodeCollectorDraft(
          "native-visual-collector-fixture.json",
          JSON.stringify({ ...asRun(batch), screenshotRefs: batch.screenshotRefs }),
          manifest,
          sourceRevision,
        ).run
        expect(decoded.results.find((result) => result.featureId === id)?.frames).toEqual(result.frames)
        return
      }
      const read = parseRun(
        "native-visual-fixture.json",
        JSON.stringify(draft),
        [id],
        new Map([[probeHash, ownManifest]]),
      )
      expect(read.results?.[0]).toMatchObject({ status: "probe-todo", frames: result.frames })
      expect(read.assertions).toEqual([])
      if (id === "modes.insert-replace") {
        const noFreshDraft = initializeRunDraft({
          runId: `native-visual-no-freshness-${id}`,
          sourceRevision,
          source: { kind: "live" },
          manifest: ownManifest,
          intendedSubject: { kind: "term", id: "kitty", version: "0.49.1" },
        })
        noFreshDraft.subject = structuredClone(draft.subject)
        noFreshDraft.identity = "verified"
        noFreshDraft.measuredAt = "2026-10-29T15:02:00.000Z"
        noFreshDraft.origin = { kind: "collector" }
        const unchangedPending = runProbeBatch({
          ids: [id],
          draft: noFreshDraft,
          ownedTerminal: geometryOwner(measured(24, 80)),
          prepareCapture: async ({ source }) => {
            source.captureGeometry = { geometry: pixelGeometry, source: "measured by complete raster calibration" }
          },
          capture: makeCapture(true),
        })
        const [unchanged] = await Promise.all([unchangedPending, vi.runAllTimersAsync()])
        expect(unchanged.ungradedDiagnostics).toEqual({})
        const noFreshDecoded = decodeCollectorDraft(
          "native-visual-no-freshness.json",
          JSON.stringify(asRun(unchanged, ownManifest)),
          ownManifest,
          sourceRevision,
        ).run
        expect(unchanged.observations).toEqual([])
        expect(noFreshDecoded.results.find((entry) => entry.featureId === id)).toEqual(
          unchanged.results.find((entry) => entry.featureId === id),
        )
        expect(unchanged.results.find((entry) => entry.featureId === id)).toMatchObject({
          status: "probe-todo",
          tests: [
            expect.objectContaining({
              id: "review",
              status: "probe-todo",
              reason: expect.stringContaining("no freshness witness"),
            }),
          ],
        })
      }
      return
    }
    expect(result).toMatchObject({
      status: "probe-todo",
      criterionBranch: "visual-review",
      tests: [
        { id: "capture", status: "supported", assertionRefs: [0] },
        { id: "review", status: "probe-todo", attempt: { scope: "none" } },
      ],
    })
    expect(result.frames).toHaveLength(count)
    expect(batch.observations[0]).toMatchObject({ outcome: "inconclusive", assertionType: "screenshot" })
    expect(batch.assertions).toHaveLength(1)
    expect(batch.assertions[0]).toMatchObject({
      featureId: id,
      assertionType: "screenshot",
      expected: expect.stringMatching(expected),
    })
    const retained = JSON.parse(batch.assertions[0]!.observed)
    expect(retained).toEqual(
      count === 3
        ? { control: result.frames![0], alternate: result.frames![1], restored: result.frames![2] }
        : { control: result.frames![0], target: result.frames![1] },
    )
    Object.assign(draft.rawReplies, batch.rawReplies)
    draft.assertions = batch.assertions
    draft.screenshotRefs = batch.screenshotRefs
    const before = structuredClone(result.frames)
    draft.results = batch.results
    const read = parseRun(
      "native-visual-fixture.json",
      JSON.stringify(draft),
      [id],
      new Map([[probeHash, ownManifest]]),
    )
    expect(read.results?.[0]).toMatchObject({ status: "probe-todo", frames: before })
    expect(read.assertions[0]?.expected).toMatch(expected)
  } finally {
    vi.useRealTimers()
  }
})

// @failure D160: a multiplexer subject runs the font-ligature pixel arm, or a native subject is diverted into coverage.
// @level l1
// @consumer runProbeBatch -> recordExecutedProbe coverage (the sgr-attribute precedent at unified.ts:1085-1098).
it("records mux coverage for extensions.font-ligatures and leaves a native subject on its own path", async () => {
  const id = "extensions.font-ligatures"
  const definition = ALL_PROBES.find((probe) => probe.id === id)!
  const original = {
    term: definition.term,
    termWrites: definition.termWrites,
    termNeedsDisposable: definition.termNeedsDisposable,
    termNeedsGeometry: definition.termNeedsGeometry,
  }
  const frame = { role: "control" as const, ref: `sha256:${"b".repeat(64)}`, capturedAt: 1, label: "ligature sample" }
  const response = "fixture pixel arm"
  try {
    // The grant stubs are what a real run presents. Without them runProbeBatch refuses before the
    // callback (unified.ts:578-602), and every expectation below would hold over an empty batch.
    definition.termWrites = "query"
    definition.termNeedsDisposable = undefined
    definition.termNeedsGeometry = undefined
    definition.term = async () => notTestedResult("Font ligatures need rendered pixels in this fixture", {})
    const mux = await runProbeBatch({
      ids: [id],
      subject: { kind: "mux", id: "screen", version: "5.0.2", os: "linux" },
    })
    expect(mux.notTested?.find((item) => item.featureId === id)).toMatchObject({
      reason: "no-semantic-observable",
      noObservable:
        "Untestable (no way): ligature shaping is done by the host terminal; the multiplexer only emits text cells",
      rawReplyRef: id,
    })
    expect(mux.results.find((result) => result.featureId === id)).toMatchObject({
      status: "untestable",
      criterionBranch: "headless-observable-review",
      tests: [
        expect.objectContaining({
          id: "declared-untestable",
          status: "untestable",
          reason:
            "Untestable (no way): ligature shaping is done by the host terminal; the multiplexer only emits text cells",
        }),
      ],
    })

    // A pixel-capable mux run leaves a screenshot observation and assertion behind BEFORE coverage is
    // decided; coverage is the only claim kept, so neither list may still name this feature and the
    // result may not carry the arm's frames or branch.
    definition.term = async () => ({
      pass: true,
      note: "fixture pixel arm matched",
      response,
      criterionBranch: "font-ligatures-same-cell",
      tests: [{ id: "ligatures", status: "supported" as const, assertionRefs: [0] }],
      observation: {
        outcome: "supported" as const,
        assertionType: "screenshot" as const,
        frames: [frame],
        screenshotRef: frame.ref,
        note: "fixture pixel arm matched",
      },
      assertions: [
        { assertionType: "screenshot" as const, kind: "positive" as const, expected: "same cell", observed: response },
      ],
    })
    const pixel = await runProbeBatch({
      ids: [id],
      subject: { kind: "mux", id: "screen", version: "5.0.2", os: "linux" },
    })
    expect(pixel.notTested?.find((item) => item.featureId === id)?.reason).toBe("no-semantic-observable")
    expect(pixel.observations.filter((entry) => entry.featureId === id)).toEqual([])
    expect(pixel.assertions.filter((entry) => entry.featureId === id)).toEqual([])
    const covered = pixel.results.find((result) => result.featureId === id)!
    expect(covered).toMatchObject({
      status: "untestable",
      criterionBranch: "headless-observable-review",
    })
    expect(covered.frames).toBeUndefined()
    expect(covered.screenshotRef).toBeUndefined()
    expect(covered.assertionType).toBeUndefined()

    definition.term = async () => notTestedResult("Font ligatures need rendered pixels in this fixture", {})
    const native = await runProbeBatch({
      ids: [id],
      subject: { kind: "term", id: "kitty", version: "0.49.2", os: "linux" },
    })
    // The native subject is NOT diverted: it keeps the callback's own refusal, not the mux sentence.
    expect(native.notTested?.find((item) => item.featureId === id)?.noObservable).toMatch(/rendered pixels/i)
  } finally {
    Object.assign(definition, original)
  }
})

/**
 * @failure A callback that outlives its wall keeps its TTY lease, so its late write reaches the terminal
 *   while the next probe runs; the timed-out row also loses the wall's own reason, the post-callback
 *   geometry read, and the trace of what it wrote before the hang (#33431).
 * @level l1
 * @consumer runProbeBatch wall timeout -> abandoned callback, recorded row, geometry post, retained trace
 * @testonly none
 */
it("a callback that outlives its wall cannot write while the next probe runs and keeps its wall evidence", async () => {
  verifiedBatchFixture()
  const slow = ALL_PROBES.find((probe) => probe.id === "reset.ris")!
  const next = ALL_PROBES.find((probe) => probe.id === "reset.soft")!
  const originalSlow = {
    term: slow.term,
    termWrites: slow.termWrites,
    wallMs: slow.wallMs,
    termNeedsDisposable: slow.termNeedsDisposable,
  }
  const originalNext = {
    term: next.term,
    termWrites: next.termWrites,
    wallMs: next.wallMs,
    termNeedsDisposable: next.termNeedsDisposable,
  }
  const ttyWrites: string[] = []
  const order: string[] = []
  let releaseTheWall!: () => void
  const afterTheWall = new Promise<void>((resolve) => {
    releaseTheWall = resolve
  })
  try {
    slow.termWrites = "query"
    slow.wallMs = 80
    slow.term = async (source) => {
      source.write("\x1b[c")
      source.write("\x1b[?1049h\x1b[?1000;1006h\x1b[?25l")
      source.write("\x1b[?1006l\x1b[?7h")
      order.push("slow:before-hang")
      await afterTheWall
      order.push("slow:late-write")
      source.write("\x1b[?1049h")
      return { pass: false, tests: [{ id: "criterion", status: "probe-todo", reason: "late" }] }
    }
    next.termWrites = "query"
    delete next.termNeedsDisposable
    next.wallMs = 20_000
    let beforeNext: string[] = []
    next.term = async (source) => {
      order.push("next:started")
      beforeNext = [...ttyWrites]
      source.write("\x1b[5n")
      return { pass: false, tests: [{ id: "criterion", status: "probe-todo", reason: "next ran after the wall" }] }
    }
    const batch = await runProbeBatch({
      ids: [slow.id, next.id],
      subject: { kind: "term", id: "xterm", version: "411", os: "linux" },
      out: { write: (text: string) => ttyWrites.push(text) } as unknown as NodeJS.WriteStream,
      ownedTerminal: geometryOwner(measured(30, 100)),
    })
    expect.soft(beforeNext).toContain("\x1b[?1049l\x1b[?1000l\x1b[?25h")
    const row = batch.results.find((result) => result.featureId === slow.id)!
    const nextRow = batch.results.find((result) => result.featureId === next.id)!
    expect.soft(nextRow.status).toBe("probe-todo")
    const geometryReplies = JSON.parse(batch.rawReplies["collector.geometry"] ?? "{}") as {
      checks?: Array<{ featureId: string; post?: unknown }>
    }
    const geometry = geometryReplies.checks?.find((check) => check.featureId === slow.id)
    expect.soft(row.status).toBe("probe-todo")
    expect.soft(row.reason).toBe("Probe exceeded 80ms")
    expect
      .soft(row.tests)
      .toEqual([expect.objectContaining({ id: "criterion", status: "probe-todo", reason: "Probe exceeded 80ms" })])
    expect.soft(geometry?.post).toBeDefined()
    const trace = JSON.parse(batch.rawReplies[slow.id] ?? "{}") as { writes?: string[] }
    expect.soft(trace.writes).toContain("\x1b[c")
    releaseTheWall()
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect.soft(order).toContain("next:started")
    expect.soft(ttyWrites).not.toContain("\x1b[?1049h")
  } finally {
    Object.assign(slow, originalSlow)
    Object.assign(next, originalNext)
  }
})

/**
 * @failure A row stopped by its wall reads only "Probe exceeded Nms", so nobody can tell whether it was slow
 *   from the start or ran out a few captures short without opening the draft's captures (34641 d).
 * @level l1
 * @consumer runProbeBatch wall timeout -> criterion reason, rawReplies[feature].captures
 * @testonly none
 */
it("a row stopped by its wall says how many captures it took, the last one's offset and the median gap", async () => {
  verifiedBatchFixture()
  const slow = ALL_PROBES.find((probe) => probe.id === "reset.ris")!
  const original = { term: slow.term, termWrites: slow.termWrites, wallMs: slow.wallMs }
  let releaseTheWall!: () => void
  const afterTheWall = new Promise<void>((resolve) => {
    releaseTheWall = resolve
  })
  const at = [1_000, 1_900, 2_700]
  try {
    slow.termWrites = "query"
    slow.wallMs = 80
    slow.term = async (source) => {
      await source.capture!({ role: "control", label: "first" })
      await source.capture!({ role: "control", label: "second" })
      await source.capture!({ role: "control", label: "third" })
      await afterTheWall
      return { pass: false, tests: [{ id: "criterion", status: "probe-todo", reason: "late" }] }
    }
    let taken = 0
    const batch = await runProbeBatch({
      ids: [slow.id],
      subject: { kind: "term", id: "xterm", version: "411", os: "linux" },
      out: { write: () => true } as unknown as NodeJS.WriteStream,
      ownedTerminal: geometryOwner(measured(30, 100)),
      capture: async (checkpoint) => ({
        frame: { role: "control", ref: `sha256:${"c".repeat(64)}`, capturedAt: at[taken++]!, label: checkpoint.label },
        trace: {},
      }),
    })
    const row = batch.results.find((result) => result.featureId === slow.id)!
    const reason = "Probe exceeded 80ms after 3 captures, last at +1700ms (median gap 850ms)"
    expect.soft(row.status).toBe("probe-todo")
    expect.soft(row.reason).toBe(reason)
    expect.soft(row.tests).toEqual([expect.objectContaining({ id: "criterion", status: "probe-todo", reason })])
    // The count is the row's own recorded captures, the same ones its draft keeps.
    const recorded = JSON.parse(batch.rawReplies[slow.id] ?? "{}") as { captures?: unknown[] }
    expect.soft(recorded.captures).toHaveLength(3)
  } finally {
    releaseTheWall()
    Object.assign(slow, original)
  }
})

it("the wall reason counts from the row's first capture; one capture has no gap and none keeps the bare text", () => {
  expect(wallExceededReasonOf(rowTimingOf(120_000, []))).toBe("Probe exceeded 120000ms")
  expect(wallExceededReasonOf(rowTimingOf(120_000, [5_000]))).toBe(
    "Probe exceeded 120000ms after 1 capture, last at +0ms",
  )
  // Out of order on input, and an even count of gaps (900, 1000, 1100, 2000): the median is the mean of the middle two.
  expect(wallExceededReasonOf(rowTimingOf(60_000, [4_000, 1_000, 6_000, 1_900, 2_900]))).toBe(
    "Probe exceeded 60000ms after 5 captures, last at +5000ms (median gap 1050ms)",
  )
})

/**
 * @failure On a host whose screenshots are slower than the hosted macOS baseline (~1s, e.g. an owned macOS host ~1.85s),
 *   fixed probe.wallMs budgets cut capture-bound sgr/mode/extension rows mid-capture instead of scaling with
 *   the host's measured capture time (#39689).
 * @level l1
 * @consumer runProbeBatch per-probe wall budget calculation (effectiveProbeWallMs)
 * @testonly none
 */
it("scales capture-eligible probe budgets from the named host capture measurement without shrinking fast hosts or removing hang bounds (#39689)", () => {
  expect(REFERENCE_CAPTURE_MS).toBe(1_000)
  expect(MAX_CAPTURE_BUDGET_SCALE).toBe(4)

  // Non-capture probes never scale even when pixel captures are slow.
  expect(
    effectiveProbeWallMs(45_000, {
      servedAnchoredPixelMs: [1_850, 1_900, 1_820],
      servedCaptureMs: [1_850, 1_900, 1_820],
      calibrationRawGapsMs: [900, 950],
    }),
  ).toEqual({
    wallMs: 45_000,
    baseWallMs: 45_000,
    scale: 1,
    source: "declared",
    samples: 0,
  })

  // Fast host (Linux alacritty ~486ms): keeps declared floor (never shrinks).
  expect(
    effectiveProbeWallMs(45_000, {
      captureKind: "pixels",
      servedAnchoredPixelMs: [470, 486, 510],
    }),
  ).toEqual({
    wallMs: 45_000,
    baseWallMs: 45_000,
    scale: 1,
    measuredCaptureMs: 486,
    source: "served-anchored-captures",
    samples: 3,
  })

  // Slow host (measured owned macOS run ~1850ms): scales sgr/mode/extension walls proportionally,
  // and non-anchored single-frame pixel captures (osc555-flash ~890ms) never dilute anchored pixel timing.
  const slowHostTiming = {
    captureKind: "pixels" as const,
    servedAnchoredPixelMs: [1_820, 1_850, 1_900],
    servedCaptureMs: [890, 893, 900, 885, 895],
    calibrationRawGapsMs: [700, 702],
  }
  expect(effectiveProbeWallMs(undefined, slowHostTiming)).toEqual({
    wallMs: 55_500,
    baseWallMs: 30_000,
    scale: 1.85,
    measuredCaptureMs: 1_850,
    source: "served-anchored-captures",
    samples: 3,
  })
  expect(effectiveProbeWallMs(45_000, slowHostTiming).wallMs).toBe(83_250)
  expect(effectiveProbeWallMs(60_000, slowHostTiming).wallMs).toBe(111_000)
  expect(effectiveProbeWallMs(105_000, slowHostTiming).wallMs).toBe(194_250)
  expect(effectiveProbeWallMs(120_000, slowHostTiming).wallMs).toBe(222_000)

  // Before two served captures exist (e.g. single-probe run), pixel probes fall back to calibration raw frame gaps (2x raw).
  expect(
    effectiveProbeWallMs(45_000, {
      captureKind: "pixels",
      servedAnchoredPixelMs: [1_850],
      servedCaptureMs: [1_850],
      calibrationRawGapsMs: [700, 701, 705],
    }),
  ).toEqual({
    wallMs: 63_090,
    baseWallMs: 45_000,
    scale: 1.402,
    measuredCaptureMs: 1_402,
    source: "collector.captureCalibration",
    samples: 3,
  })

  // Text-cells probes use only text-cells served captures and never inherit pixel anchored or calibration timing.
  expect(
    effectiveProbeWallMs(45_000, {
      captureKind: "text-cells",
      servedAnchoredPixelMs: [1_850, 1_900],
      servedCaptureMs: [120, 140],
      calibrationRawGapsMs: [700, 710],
    }),
  ).toEqual({
    wallMs: 45_000,
    baseWallMs: 45_000,
    scale: 1,
    measuredCaptureMs: 130,
    source: "served-captures",
    samples: 2,
  })

  // Stalled captures clamp at MAX_CAPTURE_BUDGET_SCALE so hang detection stays bounded.
  expect(
    effectiveProbeWallMs(30_000, {
      captureKind: "pixels",
      servedAnchoredPixelMs: [20_000, 22_000],
    }),
  ).toEqual({
    wallMs: 120_000,
    baseWallMs: 30_000,
    scale: 4,
    measuredCaptureMs: 21_000,
    source: "served-anchored-captures",
    samples: 2,
  })
})

/**
 * @failure Single-probe or first-pixel-probe runs on a slow host have no prior served captures yet; without
 *   falling back to collector.captureCalibration gaps, the first slow capture-bound probe still hits its
 *   unscaled wall (#39689).
 * @level l1
 * @consumer runProbeBatch calibration capture gap -> effectiveProbeWallMs -> wall timer & row trace
 * @testonly none
 */
it("scales the first pixel probe from collector.captureCalibration before served captures exist (#39689)", async () => {
  verifiedBatchFixture()
  const probe = ALL_PROBES.find((entry) => entry.id === "sgr.bold")!
  const original = {
    term: probe.term,
    termWrites: probe.termWrites,
    wallMs: probe.wallMs,
    termNeedsDisposable: probe.termNeedsDisposable,
  }
  try {
    probe.termWrites = "query"
    delete probe.termNeedsDisposable
    probe.wallMs = 100
    probe.term = async (source) => {
      await source.capture!({ role: "control", label: "cal-scaled" })
      if (source.kind === "live") {
        // Exceeds the declared 100ms wall, fits comfortably inside the 2x calibration-scaled 200ms wall.
        await new Promise((resolve) => setTimeout(resolve, 140))
      }
      return {
        pass: false,
        tests: [{ id: "criterion", status: "probe-todo", reason: "completed inside calibration-scaled wall" }],
      }
    }
    const batch = await runProbeBatch({
      ids: [probe.id],
      subject: { kind: "term", id: "terminal-app", version: "2.15", os: "macos" },
      out: { write: () => true } as unknown as NodeJS.WriteStream,
      ownedTerminal: geometryOwner(measured(30, 100)),
      prepareCapture: async ({ source, recordCapture }) => {
        for (const [index, at] of [1_000, 2_000, 3_000].entries()) {
          recordCapture({
            frame: {
              role: "control",
              ref: `sha256:${String(index + 1).repeat(64)}`,
              capturedAt: at,
              label: `cal-${index}`,
            },
            trace: { captureCommand: "fixture-cal" },
          })
        }
        source.captureGeometry = {
          geometry: { cellWidth: 7, cellHeight: 15, textWidth: 700, textHeight: 450 },
          source: "measured by complete raster calibration" as const,
        }
      },
      capture: async (checkpoint) => ({
        frame: { role: checkpoint.role, ref: `sha256:${"a".repeat(64)}`, capturedAt: 4_000, label: checkpoint.label },
        trace: {},
      }),
    })
    const row = batch.results.find((result) => result.featureId === probe.id)!
    expect.soft(row.harnessOutcome).toBeUndefined()
    expect.soft(row.tests).toEqual([
      expect.objectContaining({
        id: "criterion",
        status: "probe-todo",
        reason: "completed inside calibration-scaled wall",
      }),
    ])
    const trace = JSON.parse(batch.rawReplies[probe.id] ?? "{}") as { wallBudget?: ProbeWallBudget }
    expect(trace.wallBudget).toEqual({
      wallMs: 200,
      baseWallMs: 100,
      scale: 2,
      measuredCaptureMs: 2_000,
      source: "collector.captureCalibration",
      samples: 2,
    })
  } finally {
    Object.assign(probe, original)
  }
})

/**
 * @failure Once earlier probes establish the host's anchored pixel capture duration, later capture-bound probes
 *   must scale from served-anchored-captures (not be diluted by non-anchored captures), while query-only probes
 *   keep their declared wall and truly hung capture probes still fail at their scaled wall (#39689).
 * @level l1
 * @consumer runProbeBatch servedCapture caller.totalMs -> effectiveProbeWallMs -> wall timer, collector.rowTiming
 * @testonly none
 */
it("scales later capture probes from served-anchored-captures while keeping non-capture walls unscaled and hangs bounded (#39689)", async () => {
  verifiedBatchFixture()
  const seed = ALL_PROBES.find((entry) => entry.id === "sgr.bold")!
  const scaled = ALL_PROBES.find((entry) => entry.id === "sgr.italic")!
  const hung = ALL_PROBES.find((entry) => entry.id === "sgr.faint")!
  const queryOnly = ALL_PROBES.find((entry) => entry.id === "device.primary-da")!
  const originals = [seed, scaled, hung, queryOnly].map((probe) => ({
    probe,
    term: probe.term,
    termWrites: probe.termWrites,
    wallMs: probe.wallMs,
    termNeedsDisposable: probe.termNeedsDisposable,
  }))
  let releaseHang!: () => void
  const hang = new Promise<void>((resolve) => {
    releaseHang = resolve
  })
  let fakeNow = 10_000
  const nowSpy = vi.spyOn(performance, "now").mockImplementation(() => fakeNow)
  try {
    for (const probe of [seed, scaled, hung, queryOnly]) {
      probe.termWrites = "query"
      delete probe.termNeedsDisposable
    }
    seed.wallMs = 5_000
    seed.term = async (source) => {
      await source.capture!({ role: "control", label: "anchored-1" })
      await source.capture!({ role: "control", label: "anchored-2" })
      // Single-frame non-anchored capture (no prePaint) must not dilute anchored pixel timing.
      await source.capture!({ role: "control", label: "plain-fast" })
      await source.capture!({ role: "control", label: "plain-fast-2" })
      return { pass: false, tests: [{ id: "criterion", status: "probe-todo", reason: "seeded" }] }
    }
    scaled.wallMs = 100
    scaled.term = async (source) => {
      await source.capture!({ role: "control", label: "scaled-pass" })
      if (source.kind === "live") {
        // Exceeds declared 100ms, finishes inside 1.85x scaled 185ms wall.
        await new Promise((resolve) => setTimeout(resolve, 135))
      }
      return { pass: false, tests: [{ id: "criterion", status: "probe-todo", reason: "decided under scaled wall" }] }
    }
    queryOnly.wallMs = 60
    queryOnly.term = async (source) => {
      if (source.kind === "live") {
        // Exceeds unscaled 60ms wall; proves slow screenshots do not loosen query-only walls.
        await hang
      }
      return { pass: false, tests: [{ id: "criterion", status: "probe-todo", reason: "late" }] }
    }
    hung.wallMs = 60
    hung.term = async (source) => {
      await source.capture!({ role: "control", label: "before-hang" })
      if (source.kind === "live") await hang
      return { pass: false, tests: [{ id: "criterion", status: "probe-todo", reason: "late" }] }
    }

    let captureIndex = 0
    const batch = await runProbeBatch({
      ids: [seed.id, scaled.id, queryOnly.id, hung.id],
      subject: { kind: "term", id: "terminal-app", version: "2.15", os: "macos" },
      out: { write: () => true } as unknown as NodeJS.WriteStream,
      ownedTerminal: geometryOwner(measured(30, 100)),
      capture: async (checkpoint) => {
        const isPlain = checkpoint.label.startsWith("plain-")
        // Simulate 1,850ms anchored pixel captures vs 890ms non-anchored pixel captures.
        fakeNow += isPlain ? 890 : 1_850
        return {
          frame: {
            role: checkpoint.role,
            ref: `sha256:${"b".repeat(64)}`,
            capturedAt: 10_000 + ++captureIndex * 1_850,
            label: checkpoint.label,
          },
          trace: isPlain ? {} : { prePaint: { calls: 1, elapsedMs: 700 } },
        }
      },
    })

    const scaledRow = batch.results.find((result) => result.featureId === scaled.id)!
    expect.soft(scaledRow.harnessOutcome).toBeUndefined()
    expect
      .soft(scaledRow.tests)
      .toEqual([
        expect.objectContaining({ id: "criterion", status: "probe-todo", reason: "decided under scaled wall" }),
      ])
    const scaledTrace = JSON.parse(batch.rawReplies[scaled.id] ?? "{}") as { wallBudget?: ProbeWallBudget }
    expect(scaledTrace.wallBudget).toEqual({
      wallMs: 185,
      baseWallMs: 100,
      scale: 1.85,
      measuredCaptureMs: 1_850,
      source: "served-anchored-captures",
      samples: 2,
    })

    const queryRow = batch.results.find((result) => result.featureId === queryOnly.id)!
    expect.soft(queryRow.harnessOutcome).toBe("probe-exceeded")
    expect.soft(queryRow.reason).toBe("Probe exceeded 60ms")

    const hungRow = batch.results.find((result) => result.featureId === hung.id)!
    expect.soft(hungRow.harnessOutcome).toBe("probe-exceeded")
    expect.soft(hungRow.reason).toBe("Probe exceeded 111ms after 1 capture, last at +0ms")
    const hungTrace = JSON.parse(batch.rawReplies[hung.id] ?? "{}") as { wallBudget?: ProbeWallBudget }
    expect(hungTrace.wallBudget).toEqual({
      wallMs: 111,
      baseWallMs: 60,
      scale: 1.85,
      measuredCaptureMs: 1_850,
      source: "served-anchored-captures",
      samples: 3,
    })
  } finally {
    nowSpy.mockRestore()
    releaseHang()
    for (const { probe, term, termWrites, wallMs, termNeedsDisposable } of originals) {
      probe.term = term
      probe.termWrites = termWrites
      probe.wallMs = wallMs
      probe.termNeedsDisposable = termNeedsDisposable
    }
  }
})

/**
 * @failure A callback that hangs inside its own query at the wall leaves the trace snapshot
 *   unreadable, so the wall branch throws before it releases the TTY queue and the probe loses the
 *   writes it settled before the hang (#33431).
 * @level l1
 * @consumer runProbeBatch wall timeout -> traceScope.abandon -> snapshot with a pending host call
 * @testonly none
 */
it("keeps the wall's trace when the callback hangs inside its own pending query", async () => {
  verifiedBatchFixture()
  const slow = ALL_PROBES.find((probe) => probe.id === "reset.ris")!
  const next = ALL_PROBES.find((probe) => probe.id === "reset.soft")!
  const originalSlow = {
    term: slow.term,
    termWrites: slow.termWrites,
    wallMs: slow.wallMs,
    termNeedsDisposable: slow.termNeedsDisposable,
  }
  const originalNext = {
    term: next.term,
    termWrites: next.termWrites,
    wallMs: next.wallMs,
    termNeedsDisposable: next.termNeedsDisposable,
  }
  try {
    slow.termWrites = "query"
    slow.wallMs = 80
    slow.term = async (source) => {
      source.write("\x1b[c")
      // The host records matchResponse, then the write its own callback makes, and only then hangs.
      await source.query("\x1b[5n", /\x1b\[0n/, 400)
      return { pass: false, tests: [{ id: "criterion", status: "probe-todo", reason: "query answered late" }] }
    }
    next.termWrites = "query"
    delete next.termNeedsDisposable
    next.wallMs = 20_000
    next.term = async () => ({
      pass: false,
      tests: [{ id: "criterion", status: "probe-todo", reason: "next ran after the wall" }],
    })
    const batch = await runProbeBatch({
      ids: [slow.id, next.id],
      subject: { kind: "term", id: "xterm", version: "411", os: "linux" },
      out: { write: () => {} } as unknown as NodeJS.WriteStream,
      ownedTerminal: geometryOwner(measured(30, 100)),
    })
    const row = batch.results.find((result) => result.featureId === slow.id)!
    const nextRow = batch.results.find((result) => result.featureId === next.id)!
    expect.soft(nextRow.status).toBe("probe-todo")
    expect.soft(row.status).toBe("probe-todo")
    expect.soft(row.reason).toBe("Probe exceeded 80ms")
    // An abandon that threw would leave this row with a collector error and the queue behind the hang.
    expect.soft(batch.ungradedDiagnostics[slow.id]).toBeUndefined()
    const trace = JSON.parse(batch.rawReplies[slow.id] ?? "{}") as { writes?: string[] }
    // A query's own write is projected as its query event, and an unsettled query has no event; the
    // command write before the hang is what the trace can still measure.
    expect.soft(trace.writes).toContain("\x1b[c")
  } finally {
    Object.assign(slow, originalSlow)
    Object.assign(next, originalNext)
  }
})

// @failure One frame moving under a pixel read ended the whole collection. The refusal was a plain
// Error, so this boundary graded it as a collector error and the run lost every cell with it, the
// text-read ones included — the harness was telling the terminal it was wrong about a frame nobody
// could vouch for (@cto 2be9f946, from @dev/brain's peer read).
// @level l1
// @consumer runProbeBatch -> the one capture boundary every pixel probe passes through.
it("records a moved frame as an ungraded cell and keeps the batch going (33981)", async () => {
  verifiedBatchFixture()
  const movedId = "sgr.underline.dashed"
  const textId = "device.primary-da"
  const moved = ALL_PROBES.find((probe) => probe.id === movedId)!
  const text = ALL_PROBES.find((probe) => probe.id === textId)!
  const originals = { moved: { term: moved.term }, text: { term: text.term } }
  const movedReason =
    "cells 2,2 and 3,3: the frame moved after the cells were chosen at 16,32 — the pair landed 0,16 px from it — so this read cannot show those cells were blank in the frame it painted, and it will not re-anchor from a pair that may have covered ink"
  try {
    // A pixel probe's own capture is exercised by sentinel-read.test.ts; what this boundary owns is what
    // happens to the ERROR it raises. A verified owned terminal gets the row past the grant gate, so the
    // stub is the callback that runs and the assertion is about the grade catch (@dev/11, red before the fix).
    moved.term = async (source) => {
      // One frame is captured before the refusal, so the boundary is in its production state: the
      // error arrives where a frame WOULD have been graded, and the only thing deciding its fate is
      // the name it carries (red before the fix: graded as a screenshot collector error).
      const capture = source.capture
      if (!capture) throw new Error("the moved-frame row needs this run's capture adapter")
      await capture({ role: "control", label: "the moved frame" })
      const refusal = new Error(movedReason)
      refusal.name = "SentinelFrameMoved"
      throw refusal
    }
    text.term = async () => ({
      pass: true,
      observation: { outcome: "supported", assertionType: "query_reply", note: "the text read is unaffected" },
      tests: [{ id: "criterion", status: "supported", reason: "controlled actual reply" }],
    })
    const batch = await runProbeBatch({
      ids: [movedId, textId],
      subject: { kind: "term", id: "kitty", os: "linux" },
      ownedTerminal: geometryOwner(measured(24, 80)),
      capture: async ({ role, label }) => ({
        frame: { role, label, capturedAt: 1, ref: `sha256:${"a".repeat(64)}`, pixelsDigest: "moved-frame" },
        trace: {},
      }),
    })
    // Ungraded WITH the reason, never a pass and never a fail: the cell claims nothing about pixels.
    expect(batch.ungradedDiagnostics[movedId]).toMatchObject({
      kind: "collector-error",
      name: "SentinelFrameMoved",
      message: expect.stringContaining("will not re-anchor from a pair that may have covered ink"),
    })
    expect(batch.observations.filter((entry) => entry.featureId === movedId)).toEqual([])
    // The collection finished: the text-read cell in the same batch is recorded as it always was.
    expect(batch.results.find((entry) => entry.featureId === textId)).toMatchObject({ status: "supported" })
    expect(batch.ungradedDiagnostics[textId]).toBeUndefined()
  } finally {
    moved.term = originals.moved.term
    text.term = originals.text.term
  }
})

// @cto 2026-11-14 (osc104 after-merge review): the disagreement branch withdrew the colour result from the
// observation only, while the writer grades from the explicit tests. A refused attempt vector therefore left an
// unsupported criterion authoritative and the terminal kept a negative on evidence this row had refused. These
// drive that composition through the collector, which the helper-only tests cannot reach.
describe("a colour-attempt disagreement reaches the recorded grade (osc104)", () => {
  type Round = "qualifies" | "does-not-qualify"
  const framesOf = (round: Round) => [
    { label: "pre-edit seed", role: "control" as const, ink: "#616161" },
    { label: "post-sequence target", role: "target" as const, ink: "#123456" },
    // A round qualifies when its expected ink differs from the target's; the second round below repaints the
    // target's own colour there, so colourOnlyMismatch refuses that attempt and the vector disagrees.
    { label: "expected frame", role: "control" as const, ink: round === "qualifies" ? "#c1e3fe" : "#123456" },
  ]
  const axes = (inkColour: string) => ({
    background: "#050505",
    inkColour,
    inkCount: 58,
    contrast: 200,
    coverage: Uint8Array.from([0, 1, 2, 3]),
  })
  const drive = async (
    probeId: string,
    rounds: readonly Round[],
    tests: { id: string; status: string }[],
    outcome: "supported" | "unsupported" | "inconclusive",
  ) => {
    const probe = ALL_PROBES.find((entry) => entry.id === probeId)!
    const original = probe.term
    const asked: string[] = []
    try {
      probe.term = async (source) => {
        const frames = []
        for (const round of rounds) {
          for (const frame of framesOf(round)) {
            asked.push(frame.label)
            frames.push(await source.capture!({ role: frame.role, label: frame.label }))
          }
        }
        return {
          pass: false as const,
          criterionBranch: "colour-only-mismatch",
          tests: tests as never,
          ...(outcome === "unsupported"
            ? {
                assertions: [
                  {
                    kind: "negative" as const,
                    assertionType: "screenshot" as const,
                    expected: "fixture",
                    observed: "none",
                  },
                ],
              }
            : {}),
          observation: {
            featureId: probe.id,
            outcome,
            assertionType: "screenshot" as const,
            frames,
          },
        }
      }
      let next = 0
      const batch = await runProbeBatch({
        ids: [probe.id],
        ownedTerminal: geometryOwner(measured(24, 80)),
        capture: async (checkpoint) => {
          const frame = framesOf(rounds[Math.floor(next / 3)] ?? "qualifies")[next % 3]!
          next += 1
          return {
            frame: {
              role: checkpoint.role,
              label: checkpoint.label,
              ref: `sha256:${"c".repeat(64)}`,
              capturedAt: Date.now(),
              rendering: axes(frame.ink),
            },
            trace: {},
          }
        },
      })
      const result = batch.results.find((entry) => entry.featureId === probe.id)
      if (result === undefined) throw new Error(`${probe.id} left the batch`)
      return { result, asked }
    } finally {
      probe.term = original
    }
  }

  it("leaves the recorded grade attempted-inconclusive with the named cause instead of a negative", async () => {
    const { result, asked } = await drive(
      "device.decrpm",
      ["qualifies", "does-not-qualify"],
      [{ id: "criterion", status: "unsupported" }],
      "unsupported",
    )
    expect(asked, "both attempts reached the capture list (recorded + replayed)").toHaveLength(12)
    // @cto 96a8d82c: the established attempted-inconclusive result is a probe-invalid criterion, not a
    // probe-todo one - the row ran and could not decide, it was not never-attempted.
    expect(result.status).toBe("probe-invalid")
    expect(result.tests?.[0]).toMatchObject({ id: "criterion", status: "probe-invalid" })
    expect(result.tests?.[0]?.reason ?? "").toContain("attempts disagree")
    expect(result.reason ?? "").toContain("attempts disagree")
  })

  it("keeps the negative when every attempt qualifies (agreement control)", async () => {
    const { result } = await drive(
      "device.decrpm",
      ["qualifies", "qualifies"],
      [{ id: "criterion", status: "unsupported" }],
      "unsupported",
    )
    expect(result.status).toBe("unsupported")
    expect(result.tests?.[0]).toMatchObject({ id: "criterion", status: "unsupported" })
  })

  it("keeps an exact positive positive (positive control)", async () => {
    const { result } = await drive(
      "device.decrpm",
      ["qualifies"],
      [{ id: "criterion", status: "supported" }],
      "supported",
    )
    expect(result.status).toBe("supported")
  })
})

describe("the served capture path records its own caller intervals (34261)", () => {
  const fixtureFrame = (label: string): ObservationFrame => ({
    role: "control",
    ref: `sha256:${"b".repeat(64)}`,
    capturedAt: 1,
    label,
  })

  // The recorded reply is a string here and JSON.parse is `unknown` under this config, so the shape the
  // assertions read is declared once instead of cast at every line.
  type CallerTrace = {
    basis: string
    adapterCallbackContains: string
    entryToAdapterCallbackMs: number
    adapterCallbackMs: number
    adapterReturnToRecordedMs: number
    totalMs: number
  }
  type RecordedCapture = { trace: Record<string, unknown> & { caller: CallerTrace } }
  const CALLER_INTERVALS = [
    "entryToAdapterCallbackMs",
    "adapterCallbackMs",
    "adapterReturnToRecordedMs",
    "totalMs",
  ] as const satisfies ReadonlyArray<keyof CallerTrace>
  const readCaptures = (raw: string | undefined): RecordedCapture[] => {
    if (raw === undefined) throw new Error("the probe recorded no reply at all")
    return (JSON.parse(raw) as { captures: RecordedCapture[] }).captures
  }

  it("records the caller intervals beside the existing buckets without replacing them", async () => {
    // A controlled clock, not host speed: each fixture step advances it by a known amount, so every
    // interval is an exact number instead of a threshold a loaded host can miss (34261 post-merge
    // review). The recorded frame's ref is a getter, so recordCapture's own read of it is visible to
    // the completion mark.
    const probe = ALL_PROBES.find(({ id }) => id === "device.decrpm")!
    const original = probe.term
    let clock = 1_000
    let recordWorkRuns = 0
    const nowSpy = vi.spyOn(performance, "now").mockImplementation(() => clock)
    try {
      probe.term = async (source) => {
        await source.capture!({ role: "control", label: "caller interval" })
        return {
          pass: false as const,
          tests: [
            { id: "criterion", status: "probe-todo" as const, reason: "lifecycle fixture does not measure support" },
          ],
        }
      }
      const batch = await runProbeBatch({
        ids: [probe.id],
        ownedTerminal: geometryOwner(measured(24, 80)),
        capture: async (checkpoint) => {
          clock += 7
          const frame = fixtureFrame(checkpoint.label)
          Object.defineProperty(frame, "ref", {
            enumerable: true,
            get: () => {
              recordWorkRuns += 1
              clock += 123
              return `sha256:${"b".repeat(64)}`
            },
          })
          return {
            frame,
            trace: { acquisition: { totalMs: 2 }, finish: { totalMs: 1 } },
          }
        },
      })
      const recorded = readCaptures(batch.rawReplies[probe.id])
      expect(recorded).toHaveLength(1)
      const trace = recorded[0]!.trace
      // The existing buckets are untouched: the caller block is added beside them, not instead of them.
      expect(trace.acquisition).toEqual({ totalMs: 2 })
      expect(trace.finish).toEqual({ totalMs: 1 })
      const caller = trace.caller
      expect(String(caller.basis)).toContain("caller monotonic")
      expect(String(caller.adapterCallbackContains)).toContain("acquisition")
      for (const key of CALLER_INTERVALS) {
        expect(Number.isFinite(caller[key])).toBe(true)
        expect(Number(caller[key])).toBeGreaterThanOrEqual(0)
      }
      // Exact, not threshold: ownership verification did not advance the clock, so the pre-adapter
      // interval is zero and the adapter interval is the 7 ms only the adapter added.
      expect(Number(caller.entryToAdapterCallbackMs)).toBe(0)
      expect(Number(caller.adapterCallbackMs)).toBe(7)
      // recordCapture reads the frame's ref, and each read advances the same clock. The completion mark
      // must come after that read or this interval stays 0 - which is exactly the boundary the
      // post-merge review found missing (34261).
      expect(recordWorkRuns).toBeGreaterThan(0)
      expect(Number(caller.adapterReturnToRecordedMs)).toBeGreaterThanOrEqual(123)
      expect(Number(caller.totalMs)).toBe(7 + Number(caller.adapterReturnToRecordedMs))
    } finally {
      nowSpy.mockRestore()
      probe.term = original
    }
  })

  it("propagates a capture failure without recording a caller block", async () => {
    const probe = ALL_PROBES.find(({ id }) => id === "device.decrpm")!
    const original = probe.term
    try {
      probe.term = async (source) => {
        await source.capture!({ role: "control", label: "fails" })
        throw new Error("unreachable: the capture adapter must fail")
      }
      const batch = await runProbeBatch({
        ids: [probe.id],
        ownedTerminal: geometryOwner(measured(24, 80)),
        capture: async () => {
          throw new Error("adapter exploded")
        },
      })
      const row = batch.results.find((result) => result.featureId === probe.id)
      expect(JSON.stringify(row)).toContain("adapter exploded")
      const recorded = readCaptures(batch.rawReplies[probe.id])
      expect(recorded).toEqual([])
    } finally {
      probe.term = original
    }
  })

  it("charges ownership verification to the pre-adapter interval, not to the adapter", async () => {
    // The interval that used to fall outside every bucket is the one BEFORE the adapter: the TTY queue
    // wait and lease.verify(). A verification that costs time must show up there, and must not be
    // counted as adapter time, or the two numbers would be indistinguishable in a real run (34261
    // review). The cost is a controlled clock advance, so a loaded host changes nothing.
    verifiedBatchFixture()
    const probe = ALL_PROBES.find(({ id }) => id === "device.decrpm")!
    const original = probe.term
    let clock = 1_000
    const nowSpy = vi.spyOn(performance, "now").mockImplementation(() => clock)
    try {
      probe.term = async (source) => {
        await source.capture!({ role: "control", label: "slow verify" })
        return {
          pass: false as const,
          tests: [
            { id: "criterion", status: "probe-todo" as const, reason: "lifecycle fixture does not measure support" },
          ],
        }
      }
      const batch = await runProbeBatch({
        ids: [probe.id],
        ownedTerminal: {
          ...geometryOwner(measured(24, 80)),
          clipboard: {
            profile: "allow",
            config: "fixture",
            permissions: "fixture",
            summary: "{}",
            assertOwned: async () => {
              clock += 11
            },
            // Only ownership verification is under test here; a probe that reached the clipboard
            // transaction would be outside this fixture's scope, so it says so instead of passing.
            withClipboardFixture: async () => {
              throw new Error("this fixture provides ownership verification only")
            },
            readTitle: async () => {
              throw new Error("This clipboard fixture has no title reader")
            },
            dispose: async () => {},
          },
        },
        capture: async (checkpoint) => ({
          frame: fixtureFrame(checkpoint.label),
          trace: { acquisition: { totalMs: 2 }, finish: { totalMs: 1 } },
        }),
      })
      const recorded = readCaptures(batch.rawReplies[probe.id])
      expect(recorded).toHaveLength(1)
      const caller = recorded[0]!.trace.caller
      expect(Number(caller.entryToAdapterCallbackMs)).toBe(11)
      expect(Number(caller.adapterCallbackMs)).toBe(0)
      expect(Number(caller.totalMs)).toBe(11)
    } finally {
      nowSpy.mockRestore()
      probe.term = original
    }
  })

  it("stops the run when ownership verification fails, so no capture grade is invented", async () => {
    // Verified at the reviewed heads: a failed ownership verification is custody-classified, and the
    // probe catch rethrows a custody failure instead of grading the row. So the attempted stamp can
    // never change this path's outcome - what diverged on main was the source ordering, not an
    // observed error shape (34261 post-merge review). Both halves are pinned here so a later change to
    // either the custody classification or the stamp placement is visible.
    verifiedBatchFixture()
    const probe = ALL_PROBES.find(({ id }) => id === "device.decrpm")!
    const original = probe.term
    try {
      probe.term = async (source) => {
        await source.capture!({ role: "control", label: "verify fails" })
        throw new Error("unreachable: the owning terminal must refuse verification")
      }
      const batch = runProbeBatch({
        ids: [probe.id],
        ownedTerminal: {
          ...geometryOwner(measured(24, 80)),
          clipboard: {
            profile: "allow",
            config: "fixture",
            permissions: "fixture",
            summary: "{}",
            assertOwned: async () => {
              throw new Error("ownership verification failed")
            },
            // Only ownership verification is under test here; a probe that reached the clipboard
            // transaction would be outside this fixture's scope, so it says so instead of passing.
            withClipboardFixture: async () => {
              throw new Error("this fixture provides ownership verification only")
            },
            readTitle: async () => {
              throw new Error("This clipboard fixture has no title reader")
            },
            dispose: async () => {},
          },
        },
        capture: async (checkpoint) => ({
          frame: fixtureFrame(checkpoint.label),
          trace: { acquisition: { totalMs: 2 } },
        }),
      })
      await expect(batch).rejects.toThrow("ownership verification failed")
    } finally {
      probe.term = original
    }
  })
  it("records the caller intervals on the text-cells kind, which shares the same wrapper", async () => {
    // One wrapper serves both call sites, so the second one is proved rather than assumed: a cells
    // capture keeps its own trace fields and gains the same measured intervals beside them.
    verifiedBatchFixture()
    let reads = 0
    process.stdout.write = (() => true) as typeof process.stdout.write
    const batch = await runProbeBatch({
      ids: ["erase.el-with-attrs"],
      captureKind: "text-cells",
      captureGeometryRefusal: "the app answers no cell geometry",
      capture: async ({ role, label }) => {
        reads += 1
        const ref = `sha256:${String(reads).padStart(64, "0")}`
        return {
          frame: {
            kind: "text-cells" as const,
            role,
            label,
            capturedAt: reads,
            ref,
            cellDigest: ref,
            frameDigest: ref,
            cellRectangle: { top: 1, left: 1, bottom: 24, right: 80 },
          },
          trace: { kind: "text-cells", retained: "snapshot.txt", source: "the terminal's own text snapshot" },
        }
      },
      ownedTerminal: geometryOwner(measured(24, 80)),
    })
    const recorded = readCaptures(batch.rawReplies["erase.el-with-attrs"])
    expect(recorded.length).toBeGreaterThan(0)
    for (const capture of recorded) {
      expect(capture.trace.kind).toBe("text-cells")
      expect(capture.trace.retained).toBe("snapshot.txt")
      const caller = capture.trace.caller
      expect(String(caller.basis)).toContain("caller monotonic")
      expect(Number.isFinite(caller.entryToAdapterCallbackMs)).toBe(true)
      expect(Number.isFinite(caller.adapterCallbackMs)).toBe(true)
      expect(Number(caller.totalMs)).toBeGreaterThanOrEqual(Number(caller.adapterCallbackMs))
    }
  })
})

/**
 * @failure A history row that holds the viewport and outlives its wall leaves the window scrolled, or its
 *   in-flight hold lands during the next row, so that row reads a held window as its own (34645, @cto e1cfff79
 *   items 2-3). The #33431 wall test above covers TTY writes only, never a dispatched input step.
 * @level l1
 * @consumer runProbeBatch wall -> viewport route returnToBottom -> next row
 * @testonly none
 */
describe("the row wall returns a held viewport to the bottom before the next row", () => {
  const ids = ["scrollback.accumulate", "scrollback.total-lines"] as const
  function heldRows(slowTerm: ProbeDefinition["term"], nextTerm: ProbeDefinition["term"]) {
    const find = (id: string) => {
      const probe = ALL_PROBES.find((entry) => entry.id === id)
      if (!probe) throw new Error(`no probe ${id} in ALL_PROBES`)
      return probe
    }
    const slow = find(ids[0])
    const next = find(ids[1])
    const saved = [slow, next].map((probe) => ({ probe, term: probe.term, wallMs: probe.wallMs }))
    slow.term = slowTerm
    slow.wallMs = 80
    next.term = nextTerm
    next.wallMs = 20_000
    return () => {
      for (const { probe, term, wallMs } of saved) {
        probe.term = term
        probe.wallMs = wallMs
      }
    }
  }

  it("settles the dispatched hold, posts the bottom once, then runs the next row", async () => {
    verifiedBatchFixture()
    const order: string[] = []
    let releaseTheWall!: () => void
    const afterTheWall = new Promise<void>((resolve) => (releaseTheWall = resolve))
    let held = false
    const restore = heldRows(
      async (source) => {
        await source.viewportScroll?.press("pageUp")
        await afterTheWall
        await source.viewportScroll?.press("pageDown").catch((error: Error) => order.push(`late:${error.message}`))
        return { pass: false, tests: [{ id: "criterion", status: "probe-todo", reason: "late" }] }
      },
      async () => {
        order.push(`next:held=${held}`)
        return { pass: false, tests: [{ id: "criterion", status: "probe-todo", reason: "next ran" }] }
      },
    )
    try {
      const batch = await runProbeBatch({
        ids: [...ids],
        subject: { kind: "term", id: "alacritty", os: "darwin" },
        ownedTerminal: geometryOwner(measured(24, 80)),
        viewportScroll: {
          route: "fixture route",
          press: async (step) => {
            order.push(`press:${step}`)
            held = step !== "bottom"
          },
          async returnToBottom() {
            order.push("back")
            if (!held) return "not-held"
            held = false
            return "bottom-pressed"
          },
        },
      })
      expect(batch.results.find((row) => row.featureId === ids[0])?.reason).toBe("Probe exceeded 80ms")
      expect(batch.rawReplies[`${ids[0]}.viewportAfterWall`]).toBe("bottom-pressed")
      expect(order.slice(0, 3)).toEqual(["press:pageUp", "back", "next:held=false"])
    } finally {
      releaseTheWall()
      restore()
    }
  })

  it("stops the run when the dispatched input cannot be shown settled within the row's wall", async () => {
    verifiedBatchFixture()
    const order: string[] = []
    const restore = heldRows(
      async (source) => {
        await source.viewportScroll?.press("pageUp")
        await new Promise(() => {})
        return { pass: false, tests: [{ id: "criterion", status: "probe-todo", reason: "never" }] }
      },
      async () => {
        order.push("next:started")
        return { pass: false, tests: [{ id: "criterion", status: "probe-todo", reason: "next ran" }] }
      },
    )
    try {
      await expect(
        runProbeBatch({
          ids: [...ids],
          subject: { kind: "term", id: "alacritty", os: "darwin" },
          ownedTerminal: geometryOwner(measured(24, 80)),
          viewportScroll: {
            route: "fixture route",
            press: async () => {},
            // The helper never settles: the dispatched hold may still land.
            returnToBottom: () => new Promise(() => {}),
          },
        }),
      ).rejects.toThrow(/did not settle within another 80ms; the window may still be held/)
      expect(order).toEqual([])
    } finally {
      restore()
    }
  })
})

// 33628 (@cto 1957), 34961 (@cto cc2dac5d), @cto GO 146524d0, 34568: only audited WezTerm Linux/macOS and GNU Screen
// Linux builds are handed the rendered hold; every other context keeps the reply criterion, so a change here cannot
// alter an unapproved row.
it("only audited WezTerm Linux/macOS and GNU Screen Linux builds are graded by the rendered hold", () => {
  const wezterm = { kind: "term", id: "wezterm", os: "linux", version: "0-unstable-2026-10-10" } as const
  const weztermMac = { kind: "term", id: "wezterm", os: "macos", version: "20240203-110809-5046fc22" } as const
  const screen = { kind: "mux", id: "screen", os: "linux", version: "5.0.3" } as const
  expect(syncOutputRenderedSubject(wezterm)).toBe(true)
  // 34961: the hourly runs since 2026-11-16 measure 0-unstable-2026-11-08 and fell back to the withheld in-mode reply.
  expect(syncOutputRenderedSubject({ ...wezterm, version: "0-unstable-2026-11-08" })).toBe(true)
  expect(syncOutputRenderedSubject({ ...wezterm, version: "0-unstable-2026-11-20" })).toBe(true)
  expect(syncOutputRenderedSubject({ ...wezterm, version: "0-unstable-2026-12-10" })).toBe(true)
  // 34568: WezTerm macOS 20240203-110809-5046fc22 and GNU Screen Linux 5.0.2/5.0.3 join the rendered-hold route.
  expect(syncOutputRenderedSubject(weztermMac)).toBe(true)
  expect(syncOutputRenderedSubject(screen)).toBe(true)
  expect(syncOutputRenderedSubject({ ...screen, version: "5.0.2" })).toBe(true)
  for (const other of [
    { ...wezterm, version: "20240203" },
    { ...wezterm, version: "20240203-110809-5046fc22" },
    { ...wezterm, version: "0-unstable-2026-11-09" },
    { ...wezterm, version: "0-unstable-2026-11-21" },
    { ...wezterm, version: "0-unstable-2026" },
    { ...wezterm, version: undefined },
    { ...wezterm, os: "macos" },
    { ...weztermMac, version: "20240203-110809-other" },
    { ...weztermMac, os: "windows" },
    { ...screen, version: "5.0.4" },
    { ...screen, os: "macos" },
    { ...screen, kind: "term" },
    { ...screen, id: "tmux", version: "3.8" },
    { ...wezterm, id: "alacritty" },
    { ...wezterm, kind: "lib" },
    undefined,
  ] as const) {
    expect(syncOutputRenderedSubject(other)).toBe(false)
  }
})

/**
 * @failure The 05:06 PST 2026-11-19 WezTerm Linux run reached the rendered hold for the first time (snapshot Ps 2) and
 *   graded probe-invalid "accessed undeclared or unavailable terminal geometry": the hold painted at `ctx.cols`, which
 *   the collector's source refuses because this definition declares no terminal geometry. The modes-observations hold
 *   fixtures hand a plain-number `cols`, so they never met the guard (#34961, @cto 34961-hold-geometry-go-0603).
 * @level l1
 * @consumer modes.synchronized-output App callback through the collector's own createTermProbeSource.
 * @testonly none
 */
describe("34961: the rendered hold runs on the collector's own probe source", () => {
  const definition = () => ALL_PROBES.find((item) => item.id === "modes.synchronized-output")!
  const box = { box: { x: 790, y: 0, width: 10, height: 20 }, pixels: 200 }

  /** The real source (no declared geometry), with its terminal I/O replaced by a WezTerm-shaped hold. */
  function holdSource(raster: { cellWidth: number; cellHeight: number; textWidth: number; textHeight: number }, snapshot = 2) {
    const source = createTermProbeSource({
      probe: definition(),
      utf8Decoding: async () => {
        throw new Error("not read by this row")
      },
    })
    const writes: string[] = []
    let held = false
    let shown = false
    let pending: boolean | undefined
    let decrpm = 0
    let shot = 0
    let clock = 0
    source.syncOutputRenderedHold = true
    source.captureKind = "pixels"
    source.captureGeometry = {
      geometry: raster,
      source: "measured by complete raster calibration",
      sentinel: { form: "basic", rgb: [181, 0, 181] },
    }
    source.now = () => (clock += 5)
    source.write = (bytes) => {
      writes.push(bytes)
      if (bytes.includes("\x1b[?2026h")) held = true
      const painted = bytes.includes("\x1b[45m ") ? true : bytes.includes("\x1b[0m \x1b8") ? false : undefined
      if (painted !== undefined) {
        if (held) pending = painted
        else shown = painted
      }
      if (bytes.includes("\x1b[?2026l")) {
        held = false
        if (pending !== undefined) shown = pending
        pending = undefined
        if (bytes.includes("\x1b[0m \x1b8")) shown = false
      }
    }
    source.queryWithSentinel = async (_sequence, pattern) => {
      if (held) return null
      decrpm++
      return pattern.exec(`\x1b[?2026;${snapshot}$y`)
    }
    source.capture = async (request: CaptureRequest) => {
      shot++
      return {
        role: request.role,
        label: request.label,
        capturedAt: shot,
        ref: `sha256:${shot.toString(16).padStart(64, "0")}`,
        kind: "pixels",
        pixelsDigest: shown ? "sha256:painted" : "sha256:blank",
        located: shown ? box : null,
      } satisfies ObservationFrame
    }
    return { source, writes, decrpmReads: () => decrpm }
  }

  it.each([0, 2])("keeps the geometry guard and measures paint with initial reply %s", async (snapshot) => {
    const { source, writes } = holdSource({ cellWidth: 10, cellHeight: 22, textWidth: 800, textHeight: 528 }, snapshot)
    expect(definition().termNeedsGeometry).toBeUndefined()
    expect(() => source.cols).toThrow(/accessed undeclared or unavailable terminal geometry/)
    const result = await definition().term!(source)
    expect(result.observation).toMatchObject({ outcome: "supported", assertionType: "screenshot" })
    expect(JSON.parse(result.response!)).toMatchObject({ snapshot, cell: { row: 1, col: 80 } })
    expect(writes.some((bytes) => bytes.includes("\x1b[1;80H"))).toBe(true)
  })

  it.each([
    ["a fractional quotient", { cellWidth: 10, cellHeight: 22, textWidth: 805, textHeight: 528 }],
    ["a zero cell width", { cellWidth: 0, cellHeight: 22, textWidth: 800, textHeight: 528 }],
    ["a negative text width", { cellWidth: 10, cellHeight: 22, textWidth: -800, textHeight: 528 }],
    ["a non-finite text width", { cellWidth: 10, cellHeight: 22, textWidth: Number.NaN, textHeight: 528 }],
    [
      "an infinite cell width",
      { cellWidth: Number.POSITIVE_INFINITY, cellHeight: 22, textWidth: 800, textHeight: 528 },
    ],
  ])("%s is a named probe-todo before any hold paint", async (_name, raster) => {
    const { source, writes } = holdSource(raster)
    const result = await definition().term!(source)
    expect(result.observation).toBeUndefined()
    expect(result.tests).toEqual([
      {
        id: "criterion",
        status: "probe-todo",
        reason: expect.stringMatching(/rendered hold unmeasured: .*no measured width/),
      },
    ])
    expect(writes).toEqual([])
  })

  // 44173: Kitty's cursor blinks. It was in the cleared frame but not in the held one, so an unchanged screen read as
  // changed (run 25db1cdde63591f3491bda044e9dc42b). This cursor shows in every other frame until a write hides it.
  it.each([
    ["rendered hold", "runs through"],
    ["rendered hold", "breaks off"],
    ["held window", "runs through"],
    ["held window", "breaks off"],
  ])("a blinking cursor doesn't decide the %s, and it is back when the test %s", async (route, end) => {
    const { source } = holdSource({ cellWidth: 10, cellHeight: 22, textWidth: 800, textHeight: 528 })
    if (route === "held window") source.syncOutputFlushMs = 10_000
    const { write, capture } = source
    let cursor = true
    let shots = 0
    source.write = (bytes) => {
      write(bytes)
      if (/\x1b\[\?25[hl]/.test(bytes)) cursor = bytes.includes("\x1b[?25h")
    }
    source.capture = async (request) => {
      if (++shots === 5 && end === "breaks off") throw new Error("the capture broke off")
      const frame = await capture!(request)
      const against = request.windowComparison?.against
      return {
        ...frame,
        pixelsDigest: `${frame.pixelsDigest}${cursor && shots % 2 ? " and cursor" : ""}`,
        ...(against && { windowComparison: { against, changedPixels: frame.located ? 0 : 200, totalPixels: 422_400 } }),
      } as ObservationFrame
    }
    const result = definition().term!(source)
    if (end === "breaks off") await expect(result).rejects.toThrow("the capture broke off")
    else expect(await result).toMatchObject({ observation: { outcome: "supported" } })
    expect(cursor).toBe(true)
  })

  it.each([
    [0, 100, "normal", "unsupported"],
    [4, 100, "normal", "unsupported"],
    [4, 320, "normal", "unsupported"],
    [4, 100, "changed reply", "probe-todo"],
    [0, 100, "silent", "unsupported"],
    [2, 100, "normal", "probe-todo"],
    [0, 101, "normal", "probe-todo"],
    [0, 100, "late control", "probe-todo"],
    [0, 100, "changed reply", "probe-todo"],
    [0, 100, "changed baseline", "probe-todo"],
  ] as const)(
    "only three timely visible paints qualify a missing hold (Ps %s, last picture %s ms, %s)",
    async (ps, last, behavior, expected) => {
      const { source, writes } = holdSource({ cellWidth: 10, cellHeight: 22, textWidth: 800, textHeight: 528 }, ps)
      const write = source.write
      const capture = source.capture!
      let clock = 0
      let targets = 0
      source.now = () => clock
      source.captureDuringSettle = true
      if (behavior === "silent") source.queryWithSentinel = async () => null
      if (behavior === "changed reply") {
        source.queryWithSentinel = async (_, pattern) => pattern.exec(`\x1b[?2026;${targets === 0 ? ps : 2}$y`)
      }
      source.write = (text) => write(text.replace("\x1b[?2026h", ""))
      source.capture = async (request) => {
        const frame = await capture(request)
        if (frame.kind === "text-cells") throw new Error("The held paint is compared in pixel frames")
        const slow = behavior === "late control" && request.label.endsWith(" control") && targets === 2
        const delay = request.role === "target" && ++targets === (ps === 4 ? 1 : 3) ? last : slow ? 101 : 70
        const capturedAt = clock + (request.settleMs ?? 150) + delay
        clock = capturedAt + 130
        if (behavior === "changed baseline" && targets === 2 && request.label.endsWith(" cleared")) {
          return { ...frame, capturedAt, pixelsDigest: "sha256:other" }
        }
        return { ...frame, capturedAt }
      }
      const result = await definition().term!(source)
      expect(result.observation?.outcome ?? result.tests?.[0]?.status).toBe(expected)
      if (ps === 4 && expected === "unsupported") expect(result.observation?.assertionType).toBe("query_reply")
      if (ps === 0) expect(targets).toBe(3)
      expect(writes.at(-1)).toContain("\x1b[?2026l")
    },
  )

  it("keeps a visible hold open when the terminal reports mode 2026 permanently reset", async () => {
    const { source } = holdSource({ cellWidth: 10, cellHeight: 22, textWidth: 800, textHeight: 528 }, 4)
    const result = await definition().term!(source)
    expect(result.observation).toBeUndefined()
    expect(result.tests?.[0]?.status).toBe("probe-todo")
    expect(result.note).toContain("permanently reset")
  })

  it("leaves early paint open when the terminal reports mode 2026 available with a flush timeout", async () => {
    const { source } = holdSource({ cellWidth: 10, cellHeight: 22, textWidth: 800, textHeight: 528 }, 2)
    source.syncOutputFlushMs = 10_000
    const write = source.write
    source.write = (text) => write(text.replace("\x1b[?2026h", ""))
    const result = await definition().term!(source)
    expect(result.observation).toBeUndefined()
    expect(result.tests?.[0]?.status).toBe("probe-todo")
    expect(result.note).toContain("reports mode 2026 available")
  })

  it("a subject without the hold flag only records the DECRPM reply", async () => {
    const { source } = holdSource({ cellWidth: 10, cellHeight: 22, textWidth: 800, textHeight: 528 })
    delete source.syncOutputRenderedHold
    delete source.captureGeometry
    const result = await definition().term!(source)
    expect(JSON.parse(result.response!)).toEqual({ snapshot: 2 })
    expect(result.notTested?.noObservable).toContain("rendered hold and release remain unmeasured")
    expect(result.observation).toBeUndefined()
  })

  it.each(["holds", "ignores-hold"] as const)(
    "34568: no-DECRPM rendered hold replays through viprobe call-log and finalizes cleanly (%s)",
    async (mode) => {
      const { source } = holdSource({ cellWidth: 10, cellHeight: 22, textWidth: 800, textHeight: 528 })
      source.mux = "tmux"
      source.queryWithSentinel = async () => null
      if (mode === "ignores-hold") {
        let shown = false
        source.write = (bytes) => {
          if (bytes.includes("\x1b[45m ")) shown = true
          if (bytes.includes("\x1b[0m \x1b8")) shown = false
        }
        let shot = 0
        source.capture = async (request: CaptureRequest) => {
          shot++
          return {
            role: request.role,
            label: request.label,
            capturedAt: shot,
            ref: `sha256:${shot.toString(16).padStart(64, "0")}`,
            kind: "pixels",
            pixelsDigest: shown ? "sha256:painted" : "sha256:blank",
            located: shown ? box : null,
          } satisfies ObservationFrame
        }
      }
      const log = createCallLog()
      const recorded = withCallLog(source, { mode: "record", log })
      await definition().term!(recorded.context)
      recorded.finish()
      const serialized = JSON.stringify(log)
      const replayed = withCallLog<TermProbeSource>(null, {
        mode: "replay",
        log: readCallLog(JSON.parse(serialized)),
      })
      const result = await definition().term!(replayed.context)
      replayed.finish()
      const attempt = { scope: "probe", startedAt: "2026-11-28T18:00:00.000Z" } as const
      const domain = recordExecutedProbe({
        featureId: "modes.synchronized-output",
        attempt,
        ...(result.observation
          ? { observation: { featureId: "modes.synchronized-output", ...result.observation } }
          : {}),
        ...(result.notTested
          ? {
              coverage: {
                featureId: "modes.synchronized-output",
                rawReplyRef: "modes.synchronized-output",
                ...result.notTested,
              },
            }
          : {}),
        assertions: (result.assertions ?? []).map((entry) => ({ featureId: "modes.synchronized-output", ...entry })),
        ...(result.tests ? { tests: result.tests } : {}),
        ...(result.criterionBranch ? { criterionBranch: result.criterionBranch } : {}),
      })
      const finalized = finalizeVisualResult(
        domain,
        { kind: "mux", outerTerminal: "kitty" },
        result.observation?.frames ?? [],
      )
      if (mode === "holds") {
        expect(finalized.status).toBe("supported")
        expect(finalized.assertionType).toBe("screenshot")
        expect(finalized.reason).toContain("no DECRPM 2026 reply; decided by same-run paint pair")
      } else {
        expect(finalized.status).toBe("probe-todo")
        expect(finalized.reason).toContain("are required to rule out a hold")
      }
    },
  )
})

describe("iTerm2 Allow Terminal-Initiated Display modal prompt reason (#37678)", () => {
  it("names the default-config iTerm2 3.7.9 prompt and evidence when modal background dims on extensions.iterm2-images", async () => {
    verifiedBatchFixture()
    const probe = ALL_PROBES.find((entry) => entry.id === "extensions.iterm2-images")
    if (!probe) throw new Error("missing extensions.iterm2-images probe")
    const original = probe.term
    try {
      probe.term = async () => {
        throw new Error(
          "extensions.iterm2-images: post-sequence target — baseline: projected frame modal background (202,202,202) differs from calibrated background anchor (249,249,249); refusing to select or verify blank sentinel cells against an unobserved dominant colour",
        )
      }
      const batch = await runProbeBatch({
        ids: [probe.id],
        ownedTerminal: geometryOwner(measured(25, 80)),
        subject: { kind: "term", id: "iterm2", version: "3.7.9", os: "macos" },
      })
      const row = batch.results.find((entry) => entry.featureId === probe.id)
      expect(row?.status).toBe("probe-invalid")
      expect(row?.reason).toContain('Default-config iTerm2 3.7.9 asks "Allow Terminal-Initiated Display?"')
      expect(row?.reason).toContain("diag/last.png")
      expect(row?.reason).toContain("projected frame modal background (202,202,202)")
    } finally {
      probe.term = original
    }
  })

  it("keeps the plain modal background symptom for non-iTerm2 subjects", async () => {
    verifiedBatchFixture()
    const probe = ALL_PROBES.find((entry) => entry.id === "extensions.iterm2-images")
    if (!probe) throw new Error("missing extensions.iterm2-images probe")
    const original = probe.term
    try {
      probe.term = async () => {
        throw new Error(
          "extensions.iterm2-images: post-sequence target — baseline: projected frame modal background (202,202,202) differs from calibrated background anchor (249,249,249)",
        )
      }
      const batch = await runProbeBatch({
        ids: [probe.id],
        ownedTerminal: geometryOwner(measured(25, 80)),
        subject: { kind: "term", id: "ghostty", version: "1.4.0", os: "macos" },
      })
      const row = batch.results.find((entry) => entry.featureId === probe.id)
      expect(row?.status).toBe("probe-invalid")
      expect(row?.reason).not.toContain("Allow Terminal-Initiated Display?")
      expect(row?.reason).toContain("projected frame modal background (202,202,202)")
    } finally {
      probe.term = original
    }
  })
})

describe("#30932 AC3 + #30933: runProbeBatch derives domain status strictly from offline replay (live grading deleted)", () => {
  it("discards the live return value and grades from the strict offline replay verdict", async () => {
    verifiedBatchFixture()
    const probe = ALL_PROBES.find((entry) => entry.id === "device.primary-da")!
    const original = probe.term
    let invocations = 0
    try {
      probe.term = async (ctx) => {
        invocations += 1
        ctx.write("\x1b[c")
        if (invocations === 1) {
          return {
            pass: true,
            response: "live-return-must-be-discarded",
            observation: { outcome: "supported", assertionType: "query_reply", note: "live" },
            assertions: [{ assertionType: "query_reply", kind: "positive", expected: "reply", observed: "live" }],
          }
        }
        return {
          pass: false,
          response: "replayed-verdict",
          observation: { outcome: "unsupported", assertionType: "query_reply", note: "replayed" },
          assertions: [{ assertionType: "query_reply", kind: "negative", expected: "reply", observed: "replayed" }],
        }
      }
      const batch = await runProbeBatch({ ids: [probe.id] })
      expect(invocations).toBe(2)
      expect(batch.ungradedDiagnostics).toEqual({})
      expect(batch.results.find((entry) => entry.featureId === probe.id)?.status).toBe("unsupported")
      expect(batch.rawReplies[`${probe.id}.callbackResponse`]).toBe("replayed-verdict")
    } finally {
      probe.term = original
    }
  })

  it("refuses as collector-error (IncompleteReplay) on replay divergence instead of falling back to live grading", async () => {
    verifiedBatchFixture()
    const probe = ALL_PROBES.find((entry) => entry.id === "device.primary-da")!
    const original = probe.term
    let invocations = 0
    try {
      probe.term = async (ctx) => {
        invocations += 1
        ctx.write(invocations === 1 ? "\x1b[c" : "\x1b[>c")
        return {
          pass: true,
          response: "live-pass",
          observation: { outcome: "supported", assertionType: "query_reply", note: "live" },
          assertions: [{ assertionType: "query_reply", kind: "positive", expected: "reply", observed: "live" }],
        }
      }
      const batch = await runProbeBatch({ ids: [probe.id] })
      expect(invocations).toBe(2)
      expect(batch.ungradedDiagnostics[probe.id]).toMatchObject({
        kind: "collector-error",
        name: "IncompleteReplay",
      })
      expect(batch.results.find((entry) => entry.featureId === probe.id)?.status).toBe("probe-invalid")
    } finally {
      probe.term = original
    }
  })
})

describe("OSC 8 app link read", () => {
  const uri = "https://example.com/osc8-proof"
  const line = (style: ITermLineContents["style"]): ITermLineContents => ({ text: "ALINKZ", code_points_per_cell: [{ repeats: 6 }], style })
  const arm = ALL_PROBES.find((probe) => probe.id === "extensions.osc8")?.term
  if (!arm) throw new Error("extensions.osc8 has no term arm")
  const source = (links?: (string | null)[]) =>
    ({
      kind: "live",
      rows: 24,
      cols: 80,
      write: () => undefined,
      queryCursorPosition: async () => ({ row: 1, col: 6 }),
      ...(links && { getHyperlinkAt: async (_row: number, col: number) => links[col] ?? null }),
    }) as unknown as TermProbeSource

  it("maps a style run's URL over its repeats and refuses a read that misses the grid", () => {
    expect(mapITermBufferLinks([line([{ repeats: 1 }, { repeats: 4, url: { url: uri } }, { repeats: 1 }])], 6, 1)).toEqual([[null, uri, uri, uri, uri, null]])
    expect(mapITermBufferLinks([line([{ repeats: 6 }])], 6, 1)).toEqual([[null, null, null, null, null, null]])
    expect(mapITermBufferLinks([line([{ repeats: 5 }])], 6, 1)).toBe("iTerm2 row 1 style coverage is 5 cells, but its cell map has 6")
    expect(mapITermBufferLinks([line([{ repeats: 6 }])], 6, 2)).toBe("iTerm2 returned 1 rows where the measured screen has 2")
  })

  it("an app store's exact link table decides the row", async () => {
    const outcome = async (table: (string | null)[]) => (await arm(source(table))).observation?.outcome
    const exact = await arm(source([null, uri, uri, uri, uri, null]))
    expect(exact.observation?.outcome).toBe("supported")
    expect(JSON.parse(exact.assertions?.[0]?.observed ?? "null")).toEqual({
      links: [null, uri, uri, uri, uri, null].map((link) => ({ reported: true, uri: link })),
    })
    expect(await outcome([null, uri, uri, uri, uri, "https://example.com/other"])).toBe("unsupported")
    expect(await outcome([null, uri, uri, uri, uri, uri])).toBe("unsupported")
  })

  it("no links is No result, and no reader keeps the cursor fallback", async () => {
    const none = await arm(source([null, null, null, null, null, null]))
    expect(none.notTested?.noObservable).toBe(NO_SAME_PATH_CONTROL)
    expect((await arm(source())).tests?.[0]?.status).toBe("probe-todo")
  })
})

// @failure A question that ran out of time left its answer owed, and the next row read that late answer as its own:
//   unicode.tab-stops read Unsupported because the wide-character row before it had stalled (#34529).
// @level l1
// @consumer runProbeBatch -> the owed answer in tty.ts -> the next row's grade
describe("a row after an answer that came too late", () => {
  const WIDE = "unicode.wrap-boundary"
  const TABS = "unicode.tab-stops"
  /** What the two rows ask in turn: the edge, the wrapped letters, the wide character; the letter, the tab. */
  const POSITIONS = ["\x1b[1;80R", "\x1b[2;2R", "\x1b[2;3R", "\x1b[1;2R", "\x1b[1;10R"]

  /** Keeps quiet from question `stall` on: for good, or until something else is asked, and then answers in order. */
  function stallingTerminal(positions: readonly string[], stall: number, wakes: boolean) {
    const asked: string[] = []
    const left = [...positions]
    const waiting: string[] = []
    process.stdout.write = ((chunk: string | Uint8Array) => {
      const sent = Buffer.from(chunk).toString("utf8")
      const answer =
        sent === "\x1b[6n" ? left.shift() : { "\x1b[5n": "\x1b[0n", "\x1b[c": "\x1b[?62;4c" }[sent as "\x1b[c"]
      if (answer === undefined) return true
      asked.push(sent)
      waiting.push(answer)
      const quiet = asked.length === stall + 1 || (asked.length > stall && !wakes)
      if (!quiet) for (const late of waiting.splice(0)) process.stdin.emit("data", Buffer.from(late))
      return true
    }) as typeof process.stdout.write
    return asked
  }

  async function run(ids: string[]) {
    verifiedBatchFixture()
    vi.mocked(measureUtf8Decoding).mockResolvedValue("utf8")
    vi.useFakeTimers()
    try {
      const [batch] = await Promise.all([
        runProbeBatch({
          ids,
          subject: { kind: "term", id: "xterm", version: "414", os: "linux" },
          ownedTerminal: geometryOwner(measured(24, 80)),
        }),
        vi.runAllTimersAsync(),
      ])
      return { batch, row: (id: string) => batch.results.find(({ featureId }) => featureId === id)! }
    } finally {
      vi.useRealTimers()
      vi.mocked(measureUtf8Decoding).mockRestore()
    }
  }

  it("is graded from its own answer once the late one has come", async () => {
    const asked = stallingTerminal(POSITIONS, 2, true)
    const { batch, row } = await run([WIDE, TABS])
    expect(["supported", "unsupported"]).not.toContain(row(WIDE).status)
    expect(row(TABS).status).toBe("supported")
    expect(asked).toEqual(["\x1b[6n", "\x1b[6n", "\x1b[6n", "\x1b[5n", "\x1b[6n", "\x1b[6n"])
    const trace = JSON.parse(batch.rawReplies[TABS]!) as { queries: { sequence: string; raw: string }[] }
    expect(trace.queries[0]).toMatchObject({ sequence: "\x1b[5n", raw: "\x1b[2;3R\x1b[0n" })
  })

  it("stays open while the late one has not come", async () => {
    const asked = stallingTerminal(POSITIONS, 2, false)
    const { batch, row } = await run([WIDE, TABS])
    expect(row(TABS)).toMatchObject({ status: "probe-todo", reason: ANSWER_STILL_OWED })
    expect(batch.assertions.filter(({ featureId }) => featureId === TABS)).toEqual([])
    expect(asked).toEqual(["\x1b[6n", "\x1b[6n", "\x1b[6n", "\x1b[5n"])
  })

  it("is graded from its own answer after a row that ran out of its whole time", async () => {
    const wide = ALL_PROBES.find((probe) => probe.id === WIDE)!
    const { wallMs } = wide
    try {
      wide.wallMs = 80
      stallingTerminal(POSITIONS, 2, true)
      const { row } = await run([WIDE, TABS])
      expect(row(WIDE)).toMatchObject({ status: "probe-todo", reason: "Probe exceeded 80ms" })
      expect(row(TABS).status).toBe("supported")
    } finally {
      if (wallMs === undefined) delete wide.wallMs
      else wide.wallMs = wallMs
    }
  })

  it("keeps the late answer out of the text the identity check reads", async () => {
    stallingTerminal(["\x1b[5;10R"], 0, true)
    const { batch, row } = await run(["cursor.move.back", "device.primary-da"])
    expect(row("device.primary-da").status).toBe("supported")
    expect(batch.rawReplies["device.primary-da"]).toBe("\x1b[?62;4c")
  })
})

describe("#34529 Piece 23: answer-only colour rows, iTerm2 order, and legacy startup key", () => {
  const agree25x80 = {
    status: "agree" as const,
    rows: 25,
    cols: 80,
    query: {
      sequence: "\x1b[18t" as const,
      outbound: "\x1b[18t\x1b[c" as const,
      reason: "reply" as const,
      raw: "\x1b[8;25;80t\x1b[?64;1;2;4c",
      rawBase64: Buffer.from("\x1b[8;25;80t\x1b[?64;1;2;4c").toString("base64"),
    },
  }

  function installDisposableReceipt(hostedMac = false) {
    const directory = mkdtempSync(join(tmpdir(), "terminfo-piece23-"))
    receiptDirectories.push(directory)
    const path = join(directory, "host-measured.json")
    writeFileSync(path, JSON.stringify(hostedMac ? hostedLaunchReceipt() : validContainerReceipt()))
    process.env.TERMINFO_DISPOSABLE_RECEIPT = path
  }

  function colourAnsweringTerminal(options: { onFirstOsc10Set?: () => void } = {}) {
    let fg = "rgb:1010/1010/1010"
    let bg = "rgb:0000/0000/0000"
    let cursor = "rgb:2020/2020/2020"
    let palette0 = "rgb:3030/3030/3030"
    let sawFirstOsc10Set = false
    const to16 = (rgb: string) =>
      rgb.replace(/^rgb:([0-9a-f]{2})\/([0-9a-f]{2})\/([0-9a-f]{2})$/i, (_, r, g, b) => `rgb:${r}${r}/${g}${g}/${b}${b}`)
    process.stdout.write = ((chunk: string | Uint8Array) => {
      const text = Buffer.from(chunk).toString("utf8")
      const set10 = /^\x1b\]10;(rgb:[^\x07\x1b]+)\x07$/.exec(text)
      if (set10) {
        fg = to16(set10[1]!)
        if (!sawFirstOsc10Set) {
          sawFirstOsc10Set = true
          options.onFirstOsc10Set?.()
        }
        return true
      }
      if (text === "\x1b]110\x07") {
        fg = "rgb:1010/1010/1010"
        return true
      }
      const set11 = /^\x1b\]11;(rgb:[^\x07\x1b]+)\x07$/.exec(text)
      if (set11) {
        bg = to16(set11[1]!)
        return true
      }
      if (text === "\x1b]111\x07") {
        bg = "rgb:0000/0000/0000"
        return true
      }
      const set12 = /^\x1b\]12;(rgb:[^\x07\x1b]+)\x07$/.exec(text)
      if (set12) {
        cursor = to16(set12[1]!)
        return true
      }
      if (text === "\x1b]112\x07") {
        cursor = "rgb:2020/2020/2020"
        return true
      }
      const set4 = /^\x1b\]4;0;(rgb:[^\x07\x1b]+)\x07$/.exec(text)
      if (set4) {
        palette0 = to16(set4[1]!)
        return true
      }
      if (text === "\x1b]104;0\x07") {
        palette0 = "rgb:3030/3030/3030"
        return true
      }
      if (text === "\x1b]10;?\x07\x1b[c") {
        process.stdin.emit("data", Buffer.from(`\x1b]10;${fg}\x1b\\\x1b[?64;1;2;4c`))
      } else if (text === "\x1b]11;?\x07\x1b[c") {
        process.stdin.emit("data", Buffer.from(`\x1b]11;${bg}\x1b\\\x1b[?64;1;2;4c`))
      } else if (text === "\x1b]12;?\x07\x1b[c") {
        process.stdin.emit("data", Buffer.from(`\x1b]12;${cursor}\x1b\\\x1b[?64;1;2;4c`))
      } else if (text === "\x1b]4;0;?\x07\x1b[c") {
        process.stdin.emit("data", Buffer.from(`\x1b]4;0;${palette0}\x1b\\\x1b[?64;1;2;4c`))
      } else if (text === "\x1b]5;0;?\x07\x1b[c") {
        process.stdin.emit("data", Buffer.from(`\x1b]5;0;rgb:4040/4040/4040\x1b\\\x1b[?64;1;2;4c`))
      }
      return true
    }) as typeof process.stdout.write
  }

  it("grades all eight colour rows by answers after a 25x80 -> 25x81 width change and records both widths", async () => {
    verifiedBatchFixture()
    installDisposableReceipt()
    let currentCols = 80
    colourAnsweringTerminal({
      onFirstOsc10Set: () => {
        currentCols = 81
      },
    })
    const capture = vi.fn()
    const eightIds = [
      "extensions.osc110-reset-fg",
      "extensions.osc30001-color-stack-push",
      "extensions.osc30101-color-stack-pop",
      "extensions.osc104-reset-palette",
      "extensions.osc111-reset-bg",
      "extensions.osc112-reset-cursor",
      "extensions.osc12-cursor-color",
      "extensions.osc5-special-color",
    ]
    const batch = await runProbeBatch({
      ids: eightIds,
      subject: { kind: "term", id: "kitty", os: "linux" },
      ownedTerminal: geometryOwner(measured(25, 80, darwinGeometrySource), async () =>
        measured(25, currentCols, darwinGeometrySource),
      ),
      geometryCorroboration: agree25x80,
      capture,
    })
    expect(capture).not.toHaveBeenCalled()
    const statusOf = (id: string) => batch.results.find((r) => r.featureId === id)?.status
    expect(statusOf("extensions.osc110-reset-fg")).toBe("supported")
    expect(statusOf("extensions.osc30001-color-stack-push")).toBe("unsupported")
    expect(statusOf("extensions.osc30101-color-stack-pop")).toBe("unsupported")
    expect(statusOf("extensions.osc104-reset-palette")).toBe("supported")
    expect(statusOf("extensions.osc111-reset-bg")).toBe("supported")
    expect(statusOf("extensions.osc112-reset-cursor")).toBe("supported")
    expect(statusOf("extensions.osc12-cursor-color")).toBe("supported")
    expect(statusOf("extensions.osc5-special-color")).toBe("supported")

    const geom = JSON.parse(batch.rawReplies["collector.geometry"]!) as {
      checks: Array<{
        featureId: string
        pre?: { rows: number; cols: number }
        post?: { rows: number; cols: number }
        widthChange?: {
          atStart: { rows: number; cols: number }
          beforeRow: { rows: number; cols: number }
          afterRow?: { rows: number; cols: number }
          decidedByAnswersOnly: boolean
        }
      }>
    }
    // osc110 started at 25x80 and finished at 25x81 during its own OSC 10 write.
    const osc110Check = geom.checks.find((c) => c.featureId === "extensions.osc110-reset-fg")
    expect(osc110Check?.widthChange).toEqual({
      atStart: { rows: 25, cols: 80 },
      beforeRow: { rows: 25, cols: 80 },
      afterRow: { rows: 25, cols: 81 },
      decidedByAnswersOnly: true,
    })
    // osc30001 started after the jump (at 25x81) and names both startup 25x80 and pre-row 25x81.
    const osc30001Check = geom.checks.find((c) => c.featureId === "extensions.osc30001-color-stack-push")
    expect(osc30001Check?.widthChange).toEqual({
      atStart: { rows: 25, cols: 80 },
      beforeRow: { rows: 25, cols: 81 },
      afterRow: { rows: 25, cols: 81 },
      decidedByAnswersOnly: true,
    })
    const osc30001Trace = JSON.parse(batch.rawReplies["extensions.osc30001-color-stack-push"]!) as {
      widthChange?: unknown
    }
    expect(osc30001Trace.widthChange).toEqual(osc30001Check?.widthChange)
    const osc30001Obs = batch.observations.find((o) => o.featureId === "extensions.osc30001-color-stack-push")
    expect(osc30001Obs?.note).toContain("25x80")
    expect(osc30001Obs?.note).toContain("25x81")

    const decoded = decodeCollectorDraft("piece23-answers.json", JSON.stringify(asRun(batch)), manifest, sourceRevision)
    expect(decoded.run.results.find((r) => r.featureId === "extensions.osc110-reset-fg")?.status).toBe("supported")
    expect(decoded.run.results.find((r) => r.featureId === "extensions.osc30001-color-stack-push")?.status).toBe(
      "unsupported",
    )
  })

  it("refuses any of the eight rows when width changed AND no colour answer comes (picture fallback), never Yes or No", async () => {
    verifiedBatchFixture()
    installDisposableReceipt()
    // Terminal answers only DA1 sentinel (silent on every OSC colour query), forcing picture fallback.
    process.stdout.write = ((chunk: string | Uint8Array) => {
      const text = Buffer.from(chunk).toString("utf8")
      if (text.endsWith("\x1b[c")) {
        process.stdin.emit("data", Buffer.from("\x1b[?64;1;2;4c"))
      }
      return true
    }) as typeof process.stdout.write
    const capture = vi.fn()
    const ids = [
      "extensions.osc5-special-color",
      "extensions.osc104-reset-palette",
      "extensions.osc110-reset-fg",
      "extensions.osc111-reset-bg",
      "extensions.osc112-reset-cursor",
      "extensions.osc30001-color-stack-push",
      "extensions.osc30101-color-stack-pop",
      "extensions.iterm2-images",
    ]
    const batch = await runProbeBatch({
      ids,
      subject: { kind: "term", id: "kitty", os: "linux" },
      ownedTerminal: geometryOwner(measured(25, 80, darwinGeometrySource), async () =>
        measured(25, 81, darwinGeometrySource),
      ),
      geometryCorroboration: agree25x80,
      capture,
    })
    expect(capture).not.toHaveBeenCalled()
    for (const id of ids) {
      const row = batch.results.find((r) => r.featureId === id)!
      expect(row.status, id).toBe("probe-invalid")
      expect(row.harnessOutcome, id).toBe("geometry-refused")
      expect(row.reason, id).toContain("25x81")
      expect(row.reason, id).toContain("25x80")
      expect(["supported", "unsupported"]).not.toContain(row.status)
    }
    const geom = JSON.parse(batch.rawReplies["collector.geometry"]!) as {
      checks: Array<{ featureId: string; diagnostic?: string; widthChange?: { decidedByAnswersOnly: boolean } }>
    }
    for (const id of ids.slice(0, 7)) {
      const check = geom.checks.find((c) => c.featureId === id)
      expect(check?.diagnostic, id).toContain("25x81")
      expect(check?.widthChange?.decidedByAnswersOnly, id).toBe(false)
    }
  })

  it("leaves osc110, osc30001, and osc30101 open (never No) when a modal dialog blocks all answers", async () => {
    verifiedBatchFixture()
    installDisposableReceipt(true)
    // Complete silence (no OSC reply, no DA1) as when iTerm2's modal sheet blocks PTY replies.
    process.stdout.write = (() => true) as typeof process.stdout.write
    vi.useFakeTimers()
    try {
      const promise = runProbeBatch({
        ids: ["extensions.osc110-reset-fg", "extensions.osc30001-color-stack-push", "extensions.osc30101-color-stack-pop"],
        subject: { kind: "term", id: "iterm2", os: "macos" },
        ownedTerminal: geometryOwner(measured(25, 80, darwinGeometrySource), async () =>
          measured(25, 80, darwinGeometrySource),
        ),
        geometryCorroboration: agree25x80,
      })
      await vi.runAllTimersAsync()
      const batch = await promise
      for (const id of [
        "extensions.osc110-reset-fg",
        "extensions.osc30001-color-stack-push",
        "extensions.osc30101-color-stack-pop",
      ]) {
        const row = batch.results.find((r) => r.featureId === id)!
        expect(["probe-todo", "probe-invalid"], id).toContain(row.status)
        expect(["supported", "unsupported"], id).not.toContain(row.status)
      }
      expect(batch.observations.filter((o) => o.outcome === "supported" || o.outcome === "unsupported")).toEqual([])
    } finally {
      vi.useRealTimers()
    }
  })

  it("keeps older stored runs carrying collector.iterm2Osc10Startup readable", async () => {
    verifiedBatchFixture()
    process.stdout.write = ((chunk: string | Uint8Array) => {
      if (Buffer.from(chunk).toString("utf8").endsWith("\x1b[c")) {
        process.stdin.emit("data", Buffer.from("\x1b[?64;1;2;4c"))
      }
      return true
    }) as typeof process.stdout.write
    const batch = await runProbeBatch({ ids: ["device.primary-da"] })
    const stored = asRun(batch)
    stored.rawReplies["collector.iterm2Osc10Startup"] = JSON.stringify({
      status: "settled",
      wrote: true,
      sizeBefore: { rows: 25, cols: 80 },
      sizeAfter: { rows: 25, cols: 80 },
    })
    const decoded = decodeCollectorDraft("legacy-iterm2-startup.json", JSON.stringify(stored), manifest, sourceRevision)
    expect(decoded.run.rawReplies["collector.iterm2Osc10Startup"]).toContain('"settled"')
  })

  it("runs OSC 10, 11 and 12 read-only in somebody else's terminal and seeds only in our disposable terminal", async () => {
    const colorRows = [
      ["extensions.osc10-fg-color", 10, 110],
      ["extensions.osc11-bg-color", 11, 111],
      ["extensions.osc12-cursor-color", 12, 112],
    ] as const
    const ids = colorRows.map(([id]) => id)
    const writesOf = (batch: Awaited<ReturnType<typeof runProbeBatch>>, id: string) =>
      (JSON.parse(batch.rawReplies[id]!) as { writes: string[] }).writes

    // 1. Somebody else's terminal (no ownedTerminal, no disposable receipt) that answers -> Supported & 0 writes
    process.stdout.write = ((chunk: string | Uint8Array) => {
      const text = Buffer.from(chunk).toString("utf8")
      const query = /^\x1b\](10|11|12);\?\x07\x1b\[c$/.exec(text)
      if (query) {
        process.stdin.emit("data", Buffer.from(`\x1b]${query[1]};rgb:1010/2020/3030\x1b\\\x1b[?64;1;2;4c`))
      }
      return true
    }) as typeof process.stdout.write
    const unownedAnswered = await runProbeBatch({ ids })
    for (const [id] of colorRows) {
      expect(unownedAnswered.results.find((r) => r.featureId === id)?.status, id).toBe("supported")
      expect(writesOf(unownedAnswered, id), id).toEqual([])
    }

    // 2. Somebody else's terminal that stays silent -> open (probe-todo, never unsupported) & 0 writes
    process.stdout.write = ((chunk: string | Uint8Array) => {
      const text = Buffer.from(chunk).toString("utf8")
      if (/^\x1b\](10|11|12);\?\x07\x1b\[c$/.test(text)) {
        process.stdin.emit("data", Buffer.from("\x1b[?64;1;2;4c"))
      }
      return true
    }) as typeof process.stdout.write
    const unownedSilent = await runProbeBatch({ ids })
    for (const [id] of colorRows) {
      const row = unownedSilent.results.find((r) => r.featureId === id)!
      expect(row.status, id).toBe("probe-todo")
      expect(row.reason, id).toContain("we don't change your colors to find out")
      expect(writesOf(unownedSilent, id), id).toEqual([])
    }

    // 3a. Our disposable terminal silent initially, answers after seed -> Supported & seed + single reset
    verifiedBatchFixture()
    installDisposableReceipt()
    const seeded = new Map<string, string>()
    process.stdout.write = ((chunk: string | Uint8Array) => {
      const text = Buffer.from(chunk).toString("utf8")
      const set = /^\x1b\](10|11|12);(rgb:[^\x07\x1b]+)\x07$/.exec(text)
      if (set) {
        seeded.set(set[1]!, set[2]!.replace(/^rgb:([0-9a-f]{2})\/([0-9a-f]{2})\/([0-9a-f]{2})$/i, "rgb:$1$1/$2$2/$3$3"))
        return true
      }
      const reset = /^\x1b\]1(10|11|12)\x07$/.exec(text)
      if (reset) {
        seeded.delete(reset[1]!)
        return true
      }
      const query = /^\x1b\](10|11|12);\?\x07\x1b\[c$/.exec(text)
      if (query) {
        const value = seeded.get(query[1]!)
        process.stdin.emit(
          "data",
          Buffer.from(value ? `\x1b]${query[1]};${value}\x1b\\\x1b[?64;1;2;4c` : "\x1b[?64;1;2;4c"),
        )
      }
      return true
    }) as typeof process.stdout.write
    const ownedSeeded = await runProbeBatch({ ids, subject: { kind: "term", id: "kitty", os: "linux" } })
    for (const [id, code, resetCode] of colorRows) {
      expect(ownedSeeded.results.find((r) => r.featureId === id)?.status, id).toBe("supported")
      const writes = writesOf(ownedSeeded, id)
      expect(writes, id).toContain(`\x1b]${code};rgb:12/34/56\x07`)
      expect(writes.filter((w) => w === `\x1b]${resetCode}\x07`), id).toHaveLength(1)
    }

    // 3b. Our disposable terminal silent before and after seed -> Unsupported & seed + single reset
    process.stdout.write = ((chunk: string | Uint8Array) => {
      const text = Buffer.from(chunk).toString("utf8")
      if (/^\x1b\](10|11|12);\?\x07\x1b\[c$/.test(text)) {
        process.stdin.emit("data", Buffer.from("\x1b[?64;1;2;4c"))
      }
      return true
    }) as typeof process.stdout.write
    const ownedSilent = await runProbeBatch({ ids, subject: { kind: "term", id: "kitty", os: "linux" } })
    for (const [id, code, resetCode] of colorRows) {
      expect(ownedSilent.results.find((r) => r.featureId === id)?.status, id).toBe("unsupported")
      const writes = writesOf(ownedSilent, id)
      expect(writes, id).toContain(`\x1b]${code};rgb:12/34/56\x07`)
      expect(writes.filter((w) => w === `\x1b]${resetCode}\x07`), id).toHaveLength(1)
    }
  })
})
