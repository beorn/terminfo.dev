// @failure VS Code or Cursor OSC 9 notification picture probe grades No without both OSC 99 controls,
// without opening OSC 99 auto-closing on its own, without 3x/3s silent wait on both BEL and ST, without
// CPR after each send, or after a new macOS window appears (#34529 Piece 80 point 4).
// @consumer serve.ts -> runProbeBatch -> extensions.ts -> editorOsc9NotificationResult.
import { createHash } from "node:crypto"
import { fileURLToPath } from "node:url"
import { afterEach, describe, expect, test, vi } from "vitest"
import {
  EDITOR_OSC9_NOTIFICATION_APPS,
  OTHER_WINDOW_OPENED,
  type CaptureRequest,
  type EditorOsc9NotificationDriver,
  type EditorVisibleWindow,
  type ObservationFrame,
} from "@terminfo/probe-defs"
import { parseObservation, validateCurrentAssertions } from "../../run-parser/src/observations.ts"
import { parseRun } from "@terminfo/run-parser"
import { derivedSuiteManifest, probeSuiteSnapshot } from "../../admin/versions.ts"
import * as terminalOwnership from "./owned-terminal.ts"
import { runProbeBatch } from "./probes/unified.ts"

const ROOT = fileURLToPath(new URL("../../..", import.meta.url))

const digest = (seed: string) => `sha256:${createHash("sha256").update(seed).digest("hex")}`

const OWNED_TERMINAL = {
  geometrySource: "stty size on test PTY",
  geometryAtGrant: { status: "measured" as const, rows: 30, cols: 100, source: "stty size on test PTY" },
  summary: "{}",
  readGeometry: async () => ({ status: "measured" as const, rows: 30, cols: 100, source: "stty size on test PTY" }),
  dispose: async () => {},
}

const spies: Array<{ mockRestore(): void }> = []
afterEach(() => {
  while (spies.length) spies.pop()!.mockRestore()
})

const BASELINE_WINDOWS: readonly EditorVisibleWindow[] = [
  { owner: "Window Server", ownerPid: 1, windowNumber: 1, width: 1440, height: 900 },
  { owner: "Code", ownerPid: 54321, windowNumber: 42, width: 1000, height: 700 },
]

const small = (windowNumber: number, over: Partial<EditorVisibleWindow> = {}): EditorVisibleWindow => ({
  owner: "Window Server",
  ownerPid: 158,
  windowNumber,
  width: 28,
  height: 28,
  ...over,
})
const TWO = [small(43), small(42)]
const PICTURE_WINDOW_CASES: Record<
  string,
  {
    before: EditorVisibleWindow[]
    during9: EditorVisibleWindow[]
    /** Left out, and the row says No. */ numbers?: number[]
  }
> = {
  "the same two all along": { before: TWO, during9: TWO, numbers: [43, 42] },
  "gone for a while": { before: TWO, during9: [], numbers: [43, 42] },
  "back under new numbers": { before: TWO, during9: [small(61), small(60)], numbers: [43, 42, 61, 60] },
  "a third one after a message": { before: TWO, during9: [small(61), ...TWO] },
  "only after a message": { before: [], during9: [small(61)] },
  "another process after a message": { before: TWO, during9: [small(61, { ownerPid: 159 })] },
  "another size after a message": { before: TWO, during9: [small(61, { height: 29 })] },
  "another size before it": { before: [small(43, { width: 27 })], during9: [] },
  "another owner": { before: [small(43, { owner: "Finder" })], during9: [] },
  "no height": { before: [small(43, { height: undefined })], during9: [] },
  "a height of 0": { before: [small(43, { height: 0 })], during9: [] },
  "no size at all": { before: [small(43, { width: undefined, height: undefined })], during9: [] },
  "no process": { before: [small(43, { ownerPid: null })], during9: [] },
}

interface EditorSimOptions {
  /** Which slow look, late window or message that stays the run has; the names stand where they are used. */
  gap?: string
  appId?: "com.microsoft.VSCode" | "cursor" | "iterm2"
  unstableBaseline?: boolean
  openControlShows?: boolean
  openControlAppearDelayMs?: number
  openControlFadeInMs?: number
  openControlAutoCloses?: boolean
  openControlCloseAfterMs?: number
  openControlRestVisual?: string
  openControlTransientOnly?: boolean
  osc9ShowsOn?: "none" | "first" | "second"
  closeControlShows?: boolean
  dropCprOnStep?: number // 1-indexed CPR drop (1=open99, 2=osc9-bel, 3=osc9-st, 4=close99)
  macWindowAppearsOn?: "initial-prompt" | "open99" | "osc9-bel" | "osc9-st" | "close99" | "app-other-window"
  appOtherWindowOnOsc9?: boolean
  /** The two small windows both runs of Dec 31 listed from the first picture on, and where a wrong one turns up. */
  pictureWindows?: keyof typeof PICTURE_WINDOW_CASES
}

async function runEditorOsc9(opts: EditorSimOptions = {}) {
  spies.push(vi.spyOn(terminalOwnership, "ownedTerminalVerifiedFor").mockReturnValue(true))
  const appId = opts.appId ?? "com.microsoft.VSCode"
  const openControlShows = opts.openControlShows ?? true
  const openControlAppearDelayMs = opts.openControlAppearDelayMs ?? 250
  const openControlAutoCloses = opts.openControlAutoCloses ?? true
  let openControlCloseAfterMs = opts.openControlCloseAfterMs ?? 0
  const osc9ShowsOn = opts.osc9ShowsOn ?? "none"
  const closeControlShows = opts.closeControlShows ?? true

  let fakeClockMs = 1_000_000
  const origDateNow = Date.now
  Date.now = () => fakeClockMs

  const writes: string[] = []
  let activePhase: "baseline" | "open99" | "osc9-bel" | "osc9-st" | "close99" = "baseline"
  let phaseSentAt = fakeClockMs
  let cprCount = 0
  let captureCount = 0
  let baselineUnstableTicks = 0
  let closeFlickerTicks = 0
  let closeShots = 0
  let openShots = 0
  const refBytes = new Map<string, Uint8Array>()

  const origWrite = process.stdout.write.bind(process.stdout)
  process.stdout.write = ((chunk: string | Uint8Array) => {
    const text = typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8")
    writes.push(text)
    // The editor keeps a message for as long as it asks for; on a slow Mac that time runs while it is still being drawn.
    const asked = /\]99;[^;]*:w=(\d+);/.exec(text)?.[1]
    if (asked && opts.openControlCloseAfterMs === undefined) {
      openControlCloseAfterMs = Number(asked) - (opts.gap === "slow Mac" ? openControlAppearDelayMs : 0)
    }
    if (text.includes("\x1b]99;i=ti-open-")) {
      activePhase = "open99"
      phaseSentAt = fakeClockMs
    } else if (text.includes("\x1b]99;i=ti-close-")) {
      activePhase = "close99"
      phaseSentAt = fakeClockMs
    } else if (text.includes("\x1b]9;terminfo-osc9-") && text.endsWith("\x07")) {
      activePhase = "osc9-bel"
      phaseSentAt = fakeClockMs
    } else if (text.includes("\x1b]9;terminfo-osc9-") && text.endsWith("\x1b\\")) {
      activePhase = "osc9-st"
      phaseSentAt = fakeClockMs
    }
    if (text.includes("\x1b[6n")) {
      cprCount += 1
      if (opts.dropCprOnStep !== cprCount) {
        queueMicrotask(() => {
          process.stdin.emit("data", Buffer.from("\x1b[1;1R"))
        })
      }
    }
    return true
  }) as typeof process.stdout.write

  const currentWindowVisual = (): string => {
    if (activePhase === "baseline") {
      if (opts.unstableBaseline) {
        baselineUnstableTicks += 1
        return `baseline-unstable-${baselineUnstableTicks}`
      }
      return "clean-editor-window"
    }
    const elapsed = fakeClockMs - phaseSentAt
    if (activePhase === "open99" && opts.gap === "flicker") {
      // Shown, gone, shown, gone: never two equal pictures of the message in a row.
      return openShots++ % 2 === 0 ? "osc99-open-toast-visible" : "clean-editor-window"
    }
    if (activePhase === "open99") {
      if (!openControlShows) return "clean-editor-window"
      if (elapsed < openControlAppearDelayMs) return "clean-editor-window"
      if (openControlAutoCloses && elapsed >= openControlAppearDelayMs + openControlCloseAfterMs) {
        if (opts.openControlTransientOnly) {
          closeFlickerTicks += 1
          return `open99-flicker-${closeFlickerTicks}`
        }
        return opts.openControlRestVisual ?? "clean-editor-window"
      }
      const shownFor = elapsed - openControlAppearDelayMs
      if (shownFor < (opts.openControlFadeInMs ?? 0)) return `osc99-open-toast-fading-${shownFor}`
      return "osc99-open-toast-visible"
    }
    const restVisual = opts.openControlRestVisual ?? "clean-editor-window"
    if (activePhase === "osc9-bel") {
      return osc9ShowsOn === "first" && elapsed >= 100 ? "osc9-toast-visible" : restVisual
    }
    if (activePhase === "osc9-st") {
      return osc9ShowsOn === "second" && elapsed >= 100 ? "osc9-toast-visible" : restVisual
    }
    if (activePhase === "close99") {
      if (!closeControlShows) return restVisual
      if (elapsed < openControlAppearDelayMs) return restVisual
      if (opts.gap !== "message stays at the end" && elapsed >= openControlAppearDelayMs + openControlCloseAfterMs) {
        return restVisual
      }
      return "osc99-close-toast-visible"
    }
    return restVisual
  }

  const driver: EditorOsc9NotificationDriver = {
    sleepMs: async (ms: number) => {
      fakeClockMs += ms
    },
    listVisibleWindows: async () => {
      if (opts.pictureWindows && captureCount > 0) {
        const { before, during9 } = PICTURE_WINDOW_CASES[opts.pictureWindows]
        return [...(activePhase === "osc9-bel" ? during9 : before), ...BASELINE_WINDOWS]
      }
      if (opts.macWindowAppearsOn === "initial-prompt") {
        return [
          ...BASELINE_WINDOWS,
          { owner: "UserNotificationCenter", ownerPid: 999, windowNumber: 888, width: 320, height: 140 },
        ]
      }
      if (
        (opts.macWindowAppearsOn === "open99" && activePhase === "open99") ||
        (opts.macWindowAppearsOn === "osc9-bel" && activePhase === "osc9-bel") ||
        (opts.macWindowAppearsOn === "osc9-st" && activePhase === "osc9-st") ||
        (opts.macWindowAppearsOn === "close99" && activePhase === "close99")
      ) {
        return [
          ...BASELINE_WINDOWS,
          { owner: "NotificationCenter", ownerPid: 808, windowNumber: 777, width: 360, height: 96 },
        ]
      }
      if (opts.gap === "window at the very end" && closeShots > 0 && fakeClockMs - phaseSentAt > 2_900) {
        return [...BASELINE_WINDOWS, { owner: "Finder", ownerPid: 12, windowNumber: 901, width: 300, height: 200 }]
      }
      return BASELINE_WINDOWS
    },
  }

  const capture = async (request: { role: ObservationFrame["role"]; label: string; noOtherWindow?: true }) => {
    if (opts.appOtherWindowOnOsc9 && activePhase === "osc9-bel" && request.noOtherWindow) {
      throw new Error(`${OTHER_WINDOW_OPENED} (260x224, title null, picture other-window-44.png)`)
    }
    if (activePhase === "close99") closeShots += 1
    if (opts.gap === "popup while closing" && activePhase === "close99" && fakeClockMs - phaseSentAt > 2_000) {
      throw new Error(`${OTHER_WINDOW_OPENED} (260x224, title null, picture other-window-45.png)`)
    }
    // Only the picture that closes the series takes long: its own time is part of the gap.
    if (opts.gap === "slow last picture" && activePhase === "osc9-st" && fakeClockMs - phaseSentAt >= 2_900) {
      fakeClockMs += 3_000
    }
    captureCount += 1
    // Small simulated capture latency so openControlAppearMs is realistic when delay is 0.
    fakeClockMs += 50
    const visual = currentWindowVisual()
    const d = digest(visual)
    const ref = digest(`${request.label}#${captureCount}`)
    refBytes.set(ref, new TextEncoder().encode(visual))
    const capturedAt = fakeClockMs
    if (opts.gap === "slow looks" && activePhase.startsWith("osc9")) fakeClockMs += 3_090
    // 935 ms for each look, as on GitHub's Mac in run 53072366789.
    if (opts.gap === "slow Mac") fakeClockMs += 885
    return {
      frame: {
        role: request.role,
        label: request.label,
        capturedAt,
        ref,
        pixelsDigest: d,
        regionDigest: d,
      },
      trace: { adapter: "darwin-test", role: request.role, label: request.label },
    }
  }

  try {
    const batch = await runProbeBatch({
      ids: ["extensions.notifications"],
      subject: {
        kind: "term",
        id: appId,
        version: appId === "com.microsoft.VSCode" ? "1.151.0" : appId === "cursor" ? "3.35.4" : "3.7.10",
        os: "macos",
      },
      ownedTerminal: OWNED_TERMINAL,
      capture,
      editorOsc9Notification: driver,
    })
    return {
      batch,
      row: batch.results.find((r) => r.featureId === "extensions.notifications")!,
      writes,
      refBytes,
    }
  } finally {
    process.stdout.write = origWrite
    Date.now = origDateNow
  }
}

describe("VS Code and Cursor OSC 9 whole-window picture probe (#34529 Piece 80 point 4)", () => {
  const decodeReply = (rawReplies: Record<string, string>) => {
    const callbackRaw = rawReplies["extensions.notifications.callbackResponse"]
    if (callbackRaw) return JSON.parse(callbackRaw)
    const outer = JSON.parse(rawReplies["extensions.notifications"]!)
    return outer.evidence ?? outer
  }

  test.each(Object.keys(PICTURE_WINDOW_CASES) as (keyof typeof PICTURE_WINDOW_CASES)[])(
    "small macOS windows, %s",
    async (pictureWindows) => {
      const { batch, row } = await runEditorOsc9({ pictureWindows })
      const reading = decodeReply(batch.rawReplies)
      const { numbers } = PICTURE_WINDOW_CASES[pictureWindows]
      expect(row.status).toBe(numbers ? "unsupported" : "probe-todo")
      if (numbers) {
        expect(reading.pictureWindows).toEqual({ atMost: 2, ownerPid: 158, numbers })
        expect(row.tests![0]!.reason).toContain(
          "apart from windows of 28x28 that belong to macOS' Window Server: up to 2 at a time were there before the first message",
        )
      } else expect(reading.unexpectedWindow).toBeTruthy()
    },
  )

  test.each(["com.microsoft.VSCode", "cursor"] as const)(
    "%s: grades Unsupported (No) when both OSC 99 controls appear (first auto-closes), both OSC 9s stay silent >= max(3s, 3*appearMs), all 4 CPRs answer, and no macOS window appears; passes parseObservation, validateCurrentAssertions, and parseRun",
    async (appId) => {
      expect(EDITOR_OSC9_NOTIFICATION_APPS.has(appId)).toBe(true)
      const { batch, row, writes } = await runEditorOsc9({ appId, openControlAppearDelayMs: 250 })
      expect(row.status).toBe("unsupported")
      const obs = batch.observations.find((o) => o.featureId === "extensions.notifications")!
      expect(obs.outcome).toBe("unsupported")
      expect(obs.assertionType).toBe("screenshot")
      expect(obs.frames?.length).toBeGreaterThanOrEqual(5)
      expect(obs.screenshotRef).toBeTruthy()
      const joined = writes.join("")
      expect(joined).toContain("\x1b[?25l")
      expect(joined).toContain("\x1b[?25h")
      expect(joined).toMatch(/\x1b\]99;i=ti-open-[^;]+:w=6000;terminfo-osc99-open-/)
      expect(joined).toMatch(/\x1b\]9;terminfo-osc9-[^\x07]+\x07/)
      expect(joined).toMatch(/\x1b\]9;terminfo-osc9-[^\x1b]+\x1b\\/)
      expect(joined).toMatch(/\x1b\]99;i=ti-close-[^;]+:w=6000;terminfo-osc99-close-/)
      // Never sends an OSC 99 p=close command.
      expect(joined).not.toContain("p=close")

      const reading = decodeReply(batch.rawReplies)
      expect(reading.osc9WaitMs).toBe(3000)
      expect(reading.restMatchedInitialBaseline).toBe(true)
      expect(reading.restDigest).toBe(reading.baselineDigest)
      expect(reading.steps.map((s: { kind: string }) => s.kind)).toEqual([
        "osc99-open",
        "osc9-bel",
        "osc9-st",
        "osc99-close",
      ])
      expect(reading.steps.every((s: { cprAnswered: boolean }) => s.cprAnswered)).toBe(true)
      expect(reading.steps[0].closedOnItsOwn).toBe(true)
      expect(reading.steps[1].elapsedMs).toBeGreaterThanOrEqual(3000)
      expect(reading.steps[2].elapsedMs).toBeGreaterThanOrEqual(3000)

      const parsedObs = parseObservation(
        JSON.parse(JSON.stringify(obs)),
        "run.json",
        new Set(["extensions.notifications"]),
        batch.rawReplies,
        JSON.parse(JSON.stringify(batch.assertions.filter((a) => a.featureId === "extensions.notifications"))),
        batch.screenshotRefs,
      )
      expect(parsedObs.outcome).toBe("unsupported")
      const assertions = batch.assertions.filter((a) => a.featureId === "extensions.notifications")
      expect(() =>
        validateCurrentAssertions(
          JSON.parse(JSON.stringify(assertions)),
          batch.rawReplies,
          JSON.parse(JSON.stringify([row])),
          "term",
          "run.json",
        ),
      ).not.toThrow()
      const snapshot = probeSuiteSnapshot(ROOT)
      const suite = await derivedSuiteManifest(snapshot, ROOT)
      const subject = {
        kind: "term" as const,
        id: appId,
        version: appId === "cursor" ? "3.35.4" : "1.151.0",
        os: "macos" as const,
        osVersion: "26.6.2",
        outerTerminal: null,
        mux: null,
        config: null,
        permissions: null,
      }
      const resultsById = new Map(batch.results.map((entry) => [entry.featureId, entry]))
      const parsedRun = parseRun(
        "run.json",
        JSON.stringify({
          schemaVersion: 4,
          source: { kind: "live" },
          runId: "a".repeat(32),
          suiteId: suite.probeHash,
          probeHash: suite.probeHash,
          sourceRevision: "0".repeat(40),
          intendedSubject: subject,
          subject,
          identity: "verified",
          measuredAt: "2026-12-31T23:55:00.000Z",
          origin: { kind: "collector" },
          results: suite.catalogIds.map(
            (id) =>
              resultsById.get(id) ?? {
                featureId: id,
                status: "probe-todo" as const,
                attempt: { scope: "none" as const },
                tests: [],
                reason: "Not selected",
              },
          ),
          assertions: batch.assertions,
          rawReplies: {
            ...batch.rawReplies,
            "collector.traceManifest": JSON.stringify({ blobs: [] }),
          },
          screenshotRefs: batch.screenshotRefs,
        }),
        suite.catalogIds,
        new Map([[suite.probeHash, suite]]),
      )
      expect(parsedRun.results?.find((r) => r.featureId === "extensions.notifications")?.status).toBe("unsupported")
    },
  )

  test("waits 3x the opening OSC 99 appear time when that exceeds 3 s", async () => {
    const { batch, row } = await runEditorOsc9({ openControlAppearDelayMs: 1400 })
    expect(row.status).toBe("unsupported")
    const reading = decodeReply(batch.rawReplies)
    expect(reading.openControlAppearMs).toBeGreaterThanOrEqual(1400)
    expect(reading.osc9WaitMs).toBe(reading.openControlAppearMs * 3)
    expect(reading.osc9WaitMs).toBeGreaterThan(3000)
    expect(reading.steps[1].elapsedMs).toBeGreaterThanOrEqual(reading.osc9WaitMs)
    expect(reading.steps[2].elapsedMs).toBeGreaterThanOrEqual(reading.osc9WaitMs)
  })

  test("repair (a): window changing after OSC 9 stays Open with the picture stored, never auto-grades Yes", async () => {
    for (const which of ["first", "second"] as const) {
      const { batch, row } = await runEditorOsc9({ osc9ShowsOn: which })
      expect(row.status).toBe("probe-todo")
      expect(row.tests[0]?.reason).toBe("The window changed after OSC 9. Look at the picture.")
      const obs = batch.observations.find((o) => o.featureId === "extensions.notifications")!
      expect(obs.outcome).toBe("inconclusive")
      expect(obs.assertionType).toBe("screenshot")
      expect(obs.note).toBe("The window changed after OSC 9. Look at the picture.")
      expect(obs.screenshotRef).toBeTruthy()
      expect(obs.frames?.some((frame) => frame.ref === obs.screenshotRef && frame.role === "target")).toBe(true)
      const parsedObs = parseObservation(
        JSON.parse(JSON.stringify(obs)),
        "run.json",
        new Set(["extensions.notifications"]),
        batch.rawReplies,
        JSON.parse(JSON.stringify(batch.assertions.filter((a) => a.featureId === "extensions.notifications"))),
        batch.screenshotRefs,
      )
      expect(parsedObs.outcome).toBe("inconclusive")
      expect(parsedObs.screenshotRef).toBe(obs.screenshotRef)
    }
  })

  test("repair (b): opening OSC 99 gone = two equal frames differing from the message picture (keeps bell-dot rest picture and records restMatchedInitialBaseline)", async () => {
    const { batch, row } = await runEditorOsc9({
      openControlRestVisual: "clean-editor-window-with-bell-dot",
    })
    expect(row.status).toBe("unsupported")
    const reading = decodeReply(batch.rawReplies)
    expect(reading.restMatchedInitialBaseline).toBe(false)
    expect(reading.restDigest).toBeTruthy()
    expect(reading.restDigest).not.toBe(reading.baselineDigest)
    expect(reading.steps.map((s: { kind: string }) => s.kind)).toEqual([
      "osc99-open",
      "osc9-bel",
      "osc9-st",
      "osc99-close",
    ])
    // A changing stream that never produces two equal frames in a row is NOT considered gone.
    const transient = await runEditorOsc9({ openControlTransientOnly: true })
    expect(transient.row.status).toBe("probe-todo")
    expect(transient.row.tests[0]?.reason).toContain("did not close on its own")
  })

  test("a message that fades in is waited for: the fully shown message is never taken for 'gone'", async () => {
    const { batch, row } = await runEditorOsc9({ openControlFadeInMs: 200 })
    expect(row.status).toBe("unsupported")
    const reading = decodeReply(batch.rawReplies)
    expect(reading.restMatchedInitialBaseline).toBe(true)
    const neverAtRest = await runEditorOsc9({ openControlFadeInMs: 60_000, openControlAutoCloses: false })
    expect(neverAtRest.row.status).toBe("probe-todo")
    expect(neverAtRest.row.tests[0]?.reason).toContain("did not come to rest")
  })

  test("stays Open (probe-todo) when any control or safeguard fails", async () => {
    // 1. Unstable baseline
    expect((await runEditorOsc9({ unstableBaseline: true })).row.status).toBe("probe-todo")
    // 2. Opening OSC 99 never appears
    expect((await runEditorOsc9({ openControlShows: false })).row.status).toBe("probe-todo")
    // 3. Opening OSC 99 never closes on its own (nothing clicked)
    expect((await runEditorOsc9({ openControlAutoCloses: false })).row.status).toBe("probe-todo")
    // 4. Closing OSC 99 never appears
    expect((await runEditorOsc9({ closeControlShows: false })).row.status).toBe("probe-todo")
    // 5. Missing CPR on any of the 4 steps
    for (const step of [1, 2, 3, 4]) {
      expect((await runEditorOsc9({ dropCprOnStep: step })).row.status, `drop CPR ${step}`).toBe("probe-todo")
    }
    // 6. macOS window appears (initial prompt, NotificationCenter during any step, or OTHER_WINDOW_OPENED)
    for (const where of ["initial-prompt", "open99", "osc9-bel", "osc9-st", "close99"] as const) {
      const res = await runEditorOsc9({ macWindowAppearsOn: where })
      expect(res.row.status, `mac window on ${where}`).toBe("probe-todo")
    }
    const otherWin = await runEditorOsc9({ appOtherWindowOnOsc9: true })
    expect(otherWin.row.status).toBe("probe-todo")
    expect(otherWin.row.tests[0]?.reason).toContain("other-window-44.png")
  })

  test.each([
    ["popup while closing", "other-window-45.png"],
    ["window at the very end", "Finder#901"],
    ["flicker", "did not come to rest"],
    ["slow looks", "long enough to miss a message"],
    ["slow last picture", "long enough to miss a message"],
    ["message stays at the end", "did not go away again"],
  ] as const)("%s is Open, never a No", async (gap, says) => {
    const { row } = await runEditorOsc9({ gap })
    expect(row.status).toBe("probe-todo")
    expect(row.tests[0]?.reason).toContain(says)
  })

  // @failure Our own pause between two looks pushed a slow Mac over the gap limit (#34529, run 53072366789: 2,621 ms),
  //   and our comparison message was gone after one picture (run 53074343504).
  test("a Mac that needs 935 ms for each look still looks often enough", async () => {
    const { batch, row } = await runEditorOsc9({ gap: "slow Mac", openControlAppearDelayMs: 1_300 })
    expect(row.status).toBe("unsupported")
    for (const step of decodeReply(batch.rawReplies).steps.slice(1, 3)) {
      expect(step.longestGapMs).toBeGreaterThan(1_870)
      expect(step.longestGapMs).toBeLessThanOrEqual(2_500)
    }
  })

  test("the last picture after each OSC 9 starts at or after the whole wait", async () => {
    const { batch } = await runEditorOsc9()
    const reading = decodeReply(batch.rawReplies)
    for (const step of reading.steps.slice(1, 3)) {
      expect(step.polls).toBeGreaterThanOrEqual(4)
      expect(step.longestGapMs).toBeLessThanOrEqual(2_500)
    }
    expect(reading.closingControlWentAway).toBe(true)
  })

  test("non-editor macOS app does not attach editorOsc9Notification and keeps default hostGap", async () => {
    const { row } = await runEditorOsc9({ appId: "iterm2" })
    expect(row.status).toBe("probe-todo")
    expect(row.tests[0]?.reason).toContain("No owned desktop notification observer")
  })
})
