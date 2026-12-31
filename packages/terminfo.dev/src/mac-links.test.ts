/**
 * @failure Hosted macOS OSC 8 Cmd-click misgrades a click beside the word as Yes/No, counts a late
 *   request from an earlier step, clicks while Safari stays in front, misses an "asks first" dialog,
 *   uses the wrong per-app gesture, or hits DeclaredUntestableCollision against appSemanticDeclarations (#34529 Piece 13).
 * @level l1
 * @consumer runProbeBatch -> extensions.osc8 -> readMacLinks -> createLoopbackLinkServer (hosted macOS only)
 * @testonly none
 */
import { setTimeout as sleep } from "node:timers/promises"
import { describe, expect, test, vi } from "vitest"
import { ALL_PROBES } from "@terminfo/probe-defs"
import type { InputFixture, TermProbeSource } from "@terminfo/probe-defs"
import * as ownedTerminalModule from "./owned-terminal.ts"
import { appSemanticDeclarations } from "./app-semantic-state.ts"
import {
  MAC_LINK_GESTURES,
  readMacLinks,
  type LoopbackLinkHit,
  type LoopbackLinkServer,
  type MacLinkAppId,
  type MacLinkClickDriver,
  type MacLinkDialogCheck,
} from "./mac-links.ts"
import { runProbeBatch, selectAppProbes } from "./probes/unified.ts"

const FIVE_MAC_APPS: readonly [MacLinkAppId, string, 1 | 2][] = [
  ["cmux", "0.65.2", 1],
  ["terminal-app", "2.15", 2],
  ["com.microsoft.VSCode", "1.151.0", 1],
  ["cursor", "3.35.4", 1],
  ["warp", "v0.2026.12.09.08.19.stable_01", 1],
]

/** Parse the last rendered line from terminal writes and determine what sits at clicked column `clickCol`. */
function parseRenderedRow(writes: readonly string[], clickCol: number): { osc8Url?: string; visibleUrl?: string } {
  // Find the most recent CUP + line content write (`\x1b[<row>;<startCol>H<content>`).
  for (let i = writes.length - 1; i >= 0; i--) {
    const chunk = writes[i]!
    const m = /\x1b\[\d+;1H\x1b\[2K\x1b\[\d+;(\d+)H([\s\S]*)$/.exec(chunk)
    if (!m) continue
    let col = Number(m[1])
    const body = m[2]!
    const cells: Array<{ ch: string; osc8?: string }> = []
    let activeOsc8: string | undefined
    let p = 0
    while (p < body.length) {
      if (body[p] === "\x1b" && body[p + 1] === "]") {
        const bel = body.indexOf("\x07", p + 2)
        if (bel === -1) break
        const osc = body.slice(p + 2, bel)
        if (osc.startsWith("8;;")) {
          const uri = osc.slice(3)
          activeOsc8 = uri === "" ? undefined : uri
        }
        p = bel + 1
        continue
      }
      cells.push({ ch: body[p]!, ...(activeOsc8 ? { osc8: activeOsc8 } : {}) })
      p += 1
    }
    const offset = clickCol - col
    const atCell = offset >= 0 && offset < cells.length ? cells[offset] : undefined
    const plain = cells.map((c) => c.ch).join("")
    const urlMatch = /http:\/\/127\.0\.0\.1:\d+\/\S+/.exec(plain)
    const visibleUrl =
      urlMatch && offset >= urlMatch.index && offset < urlMatch.index + urlMatch[0].length ? urlMatch[0] : undefined
    return {
      ...(atCell?.osc8 ? { osc8Url: atCell.osc8 } : {}),
      ...(visibleUrl ? { visibleUrl } : {}),
    }
  }
  return {}
}

interface HarnessOptions {
  readonly appId: MacLinkAppId
  readonly supportsOsc8?: boolean
  readonly supportsPlainUrl?: boolean
  readonly clickCol?: number
  readonly pointerMissesWord?: boolean
  readonly besideAlsoOpens?: boolean
  readonly lateTargetDuringBeside?: boolean
  readonly safariStaysInFrontOnStep?: number
  readonly refrontFailsOnCall?: number
  readonly asksFirstQuestion?: string
  readonly preExistingWindows?: readonly Record<string, unknown>[]
  readonly browserRequestsFavicon?: boolean
  readonly dialogLookFails?: boolean
  readonly selftestStalls?: boolean
  readonly selftestDelayMs?: number
  readonly warmupTimeoutMs?: number
  readonly warmupDelayMs?: number
  readonly lateWarmupDuringBeside?: "timed-out" | "duplicate" | false
}

async function runOsc8ProbeThroughRealCaller(options: HarnessOptions) {
  const {
    appId,
    supportsOsc8 = true,
    supportsPlainUrl = true,
    clickCol = 25,
    pointerMissesWord = false,
    besideAlsoOpens = false,
    lateTargetDuringBeside = false,
    safariStaysInFrontOnStep,
    refrontFailsOnCall,
    asksFirstQuestion,
    preExistingWindows = [],
    browserRequestsFavicon = false,
    dialogLookFails = false,
    selftestStalls = false,
    selftestDelayMs = 20,
    warmupTimeoutMs = 250,
    warmupDelayMs = 15,
    lateWarmupDuringBeside = false,
  } = options

  const probe = ALL_PROBES.find((entry) => entry.id === "extensions.osc8")
  if (!probe?.term) throw new Error("extensions.osc8 probe missing")

  const writes: string[] = []
  const clickCountsSeen: (1 | 2)[] = []
  const openedUrls: string[] = []
  let refrontCalls = 0
  let stepIndex = 0
  let lastTargetUrl: string | undefined
  let warmupUrlSeen: string | undefined
  let dialogOpen = false
  let dialogScreenshots = 0

  const hitLoopback = async (url: string) => {
    await fetch(url)
    if (browserRequestsFavicon) {
      const origin = new URL(url).origin
      await fetch(`${origin}/favicon.ico`)
      await fetch(`${origin}/apple-touch-icon.png`)
    }
  }

  const input: InputFixture = {
    mechanism: "CGEvent",
    injectKey: async () => {},
    injectClick: async () => {},
  }

  const driver: MacLinkClickDriver = {
    appId,
    settleAfterWriteMs: 0,
    pollMs: 10,
    warmupTimeoutMs,
    selfTestTimeoutMs: 250,
    minWaitAfterClickMs: 60,
    refront: async () => {
      refrontCalls++
      if (refrontFailsOnCall !== undefined && refrontCalls === refrontFailsOnCall) {
        throw new Error("Safari is still frontmost")
      }
      // First two refront calls are after warm-up and after self-test; step N is call N + 2.
      if (safariStaysInFrontOnStep !== undefined && refrontCalls === safariStaysInFrontOnStep + 2) {
        throw new Error("Safari is still frontmost")
      }
    },
    openUrl: async (url) => {
      openedUrls.push(url)
      if (url.endsWith("-warmup")) {
        warmupUrlSeen = url
        if (selftestStalls || lateWarmupDuringBeside === "timed-out") return
        if (warmupDelayMs > 0) await sleep(warmupDelayMs)
        await hitLoopback(url)
        return
      }
      if (selftestStalls) return
      if (selftestDelayMs > 0) await sleep(selftestDelayMs)
      await hitLoopback(url)
    },
    cmdClick: async (clickCount) => {
      clickCountsSeen.push(clickCount)
      stepIndex++
      // Optionally fire a late warm-up request during step 4 (`beside`): must land in otherRequests, never as a step.
      if (lateWarmupDuringBeside && stepIndex === 4 && warmupUrlSeen) {
        await hitLoopback(warmupUrlSeen)
      }
      // Step 4 is `beside` — optionally fire a late hit from step 3 (`target`)!
      if (lateTargetDuringBeside && stepIndex === 4 && lastTargetUrl) {
        await hitLoopback(lastTargetUrl)
        return
      }
      if (pointerMissesWord) return
      const rendered = parseRenderedRow(writes, clickCol)
      if (rendered.osc8Url) lastTargetUrl = rendered.osc8Url
      if (asksFirstQuestion && (rendered.osc8Url || rendered.visibleUrl)) {
        dialogOpen = true
        return
      }
      if (besideAlsoOpens && stepIndex === 4) {
        // Simulate a broken negative control where clicking beside the link still opens a URL.
        const lastWrite = writes.at(-1) ?? ""
        const m = /http:\/\/127\.0\.0\.1:\d+\/[^\x07]+/.exec(lastWrite)
        if (m) await hitLoopback(m[0])
        return
      }
      // Step 3 (`target`): if lateTargetDuringBeside, delay sending target until step 4.
      if (lateTargetDuringBeside && stepIndex === 3) {
        return
      }
      if (rendered.osc8Url && supportsOsc8) {
        await hitLoopback(rendered.osc8Url)
      } else if (rendered.visibleUrl && supportsPlainUrl) {
        await hitLoopback(rendered.visibleUrl)
      }
    },
    inspectDialogs: async (): Promise<MacLinkDialogCheck> => {
      if (dialogLookFails) throw new Error("no Accessibility answer")
      return dialogOpen
        ? {
            frontmostPid: 4242,
            otherWindows: [...preExistingWindows, { id: 901, x: 100, y: 100, width: 320, height: 140 }],
            sheets: 1,
            question: asksFirstQuestion ?? null,
          }
        : {
            frontmostPid: 4242,
            otherWindows: [...preExistingWindows],
            sheets: 0,
            question: preExistingWindows.length > 0 ? "Pre-existing helper window" : null,
          }
    },
    captureDialog: async () => {
      dialogScreenshots++
      return "artifacts/dialog-asks-first.png"
    },
  }

  const runId = "0123456789abcdef0123456789abcdef"
  const source: TermProbeSource = {
    kind: "live",
    now: () => Date.now(),
    randomUUID: () => "00000000-0000-4000-8000-000000000000",
    rows: 24,
    cols: 80,
    write: (text) => void writes.push(text),
    queryCursorPosition: async () => ({ row: 5, col: clickCol }),
    measureRenderedWidth: async () => null,
    query: async () => null,
    queryOutcome: async () => ({ raw: "", rawBase64: "", match: null, reason: "timeout" }),
    queryWithSentinel: async () => null,
    queryWithSentinelOutcome: async () => ({ raw: "", rawBase64: "", match: null, reason: "timeout" }),
    queryMode: async () => null,
    readInput: async () => null,
    readInjected: async (_pattern, _timeoutMs, inject) => {
      await inject()
      const raw = `\x1b[<0;${clickCol};5M\x1b[<0;${clickCol};5m`
      return {
        raw,
        rawBase64: Buffer.from(raw).toString("base64"),
        match: /^\x1b\[<0;\d+;\d+M\x1b\[<0;\d+;\d+m$/.exec(raw),
        reason: "reply",
      }
    },
    utf8Decoding: async () => ({ status: "single-cell", width: 1, queries: [] }),
    locale: () => "en_US.UTF-8",
    input,
    readAppSemanticState: (featureId, write) => readMacLinks(featureId, runId, source, write, driver),
  }

  const result = await probe.term(source)
  return { result, clickCountsSeen, openedUrls, refrontCalls, dialogScreenshots, writes }
}

describe("hosted macOS OSC 8 Cmd-click reader (Piece 13)", () => {
  test.each(FIVE_MAC_APPS)(
    "%s (%s) uses documented gesture (clickCount=%i), passes Yes/No through extensions.osc8, and omits Untestable only when reader is installed",
    async (appId, version, expectedClicks) => {
      // With a reviewed Untestable declaration for this app/version: kept when no click reader is installed,
      // omitted ONLY when hasOsc8ClickReader is true (so unified.ts never fires DeclaredUntestableCollision).
      const reviewedRows = [
        {
          kind: "term" as const,
          id: appId,
          version,
          os: "macos" as const,
          featureId: "extensions.osc8",
          reason: "Untestable (no way): fixture reviewed declaration",
          reviewed: { on: "2026-12-30", build: `${appId} ${version}` },
        },
      ]
      expect(
        appSemanticDeclarations({ kind: "term", id: appId, version, os: "macos" }, undefined, reviewedRows)[
          "extensions.osc8"
        ],
      ).toMatch(/Untestable \(no way\)/)
      expect(
        appSemanticDeclarations({ kind: "term", id: appId, version, os: "macos" }, undefined, reviewedRows, {
          hasOsc8ClickReader: true,
        })["extensions.osc8"],
      ).toBeUndefined()

      // Yes: linked word opens exact address, plain word beside it opens nothing (even if plain URLs don't auto-link).
      const yes = await runOsc8ProbeThroughRealCaller({ appId, supportsOsc8: true, supportsPlainUrl: false })
      expect(yes.result.pass).toBe(true)
      expect(yes.result.observation?.outcome).toBe("supported")
      expect(yes.clickCountsSeen).toEqual([
        expectedClicks,
        expectedClicks,
        expectedClicks,
        expectedClicks,
        expectedClicks,
      ])
      expect(yes.refrontCalls).toBe(7)
      const yesReading = JSON.parse(yes.result.response!) as {
        detail: {
          gesture: { clickCount: number; documentation: string }
          warmup: { url: string; arrived: boolean; warmupMs: number }
          timing: { selfTestMs: number; waitAfterClickMs: number }
        }
      }
      expect(yesReading.detail.gesture).toEqual(MAC_LINK_GESTURES[appId])
      expect(yesReading.detail.warmup.url).toMatch(/-warmup$/)
      expect(yesReading.detail.warmup.arrived).toBe(true)
      expect(yesReading.detail.timing.waitAfterClickMs).toBeGreaterThanOrEqual(yesReading.detail.timing.selfTestMs * 3)

      // No: plain full address opens in the same run, OSC 8 linked word does not.
      const no = await runOsc8ProbeThroughRealCaller({ appId, supportsOsc8: false, supportsPlainUrl: true })
      expect(no.result.pass).toBe(false)
      expect(no.result.observation?.outcome).toBe("unsupported")
      expect(no.clickCountsSeen).toEqual([
        expectedClicks,
        expectedClicks,
        expectedClicks,
        expectedClicks,
        expectedClicks,
      ])
    },
  )

  test("a click beside the word gives open: miss -> probe-todo (never No), beside-opens -> probe-invalid (never Yes)", async () => {
    // 1. Click misses the word (lands beside it on blank space) -> neither linked word nor plain URL opens -> open (probe-todo).
    const missed = await runOsc8ProbeThroughRealCaller({ appId: "cmux", pointerMissesWord: true })
    expect(missed.result.observation).toBeUndefined()
    expect(missed.result.tests?.[0]?.status).toBe("probe-todo")
    expect(missed.result.tests?.[0]?.reason).toMatch(/Neither the OSC 8 link nor the plain address opened/)

    // 2. Plain word beside the linked word ALSO opens an address -> open (probe-invalid), never Yes.
    const besideOpened = await runOsc8ProbeThroughRealCaller({ appId: "warp", besideAlsoOpens: true })
    expect(besideOpened.result.observation).toBeUndefined()
    expect(besideOpened.result.tests?.[0]?.status).toBe("probe-invalid")
    expect(besideOpened.result.tests?.[0]?.reason).toMatch(/plain word beside the link opened an address/)

    // 3. Even near the left edge (col=4), the beside step puts plain-word under the pointer and link-word to its right -> Yes stays clean.
    const leftEdge = await runOsc8ProbeThroughRealCaller({ appId: "terminal-app", clickCol: 4 })
    expect(leftEdge.result.observation?.outcome).toBe("supported")
  })

  test("a late request from an earlier step makes the run open (never counted for the current step)", async () => {
    const late = await runOsc8ProbeThroughRealCaller({ appId: "warp", lateTargetDuringBeside: true })
    expect(late.result.observation).toBeUndefined()
    expect(late.result.tests?.[0]?.status).toBe("probe-invalid")
    expect(late.result.tests?.[0]?.reason).toMatch(/Late request for earlier step target/)
  })

  test("browser /favicon.ico and /apple-touch-icon.png requests go into detail.otherRequests without breaking Yes or No", async () => {
    const yes = await runOsc8ProbeThroughRealCaller({
      appId: "cmux",
      supportsOsc8: true,
      supportsPlainUrl: false,
      browserRequestsFavicon: true,
    })
    expect(yes.result.observation?.outcome).toBe("supported")
    const yesReading = JSON.parse(yes.result.response!) as {
      target: { opened: string; expected: string }
      detail: { otherRequests: Array<{ pathname: string }> }
    }
    expect(yesReading.target.opened).toBe(yesReading.target.expected)
    expect(yesReading.detail.otherRequests.map((r) => r.pathname)).toContain("/favicon.ico")
    expect(yesReading.detail.otherRequests.map((r) => r.pathname)).toContain("/apple-touch-icon.png")

    const no = await runOsc8ProbeThroughRealCaller({
      appId: "terminal-app",
      supportsOsc8: false,
      supportsPlainUrl: true,
      browserRequestsFavicon: true,
    })
    expect(no.result.observation?.outcome).toBe("unsupported")
    const noReading = JSON.parse(no.result.response!) as {
      visible: { opened: string; expected: string }
      detail: { otherRequests: Array<{ pathname: string }> }
    }
    expect(noReading.visible.opened).toBe(noReading.visible.expected)
    expect(noReading.detail.otherRequests.map((r) => r.pathname)).toContain("/favicon.ico")
  })

  test("pre-existing other windows do not trigger asks-first; only a new window or sheet after the click does", async () => {
    const preexisting = [{ id: 77, x: 0, y: 0, width: 200, height: 200 }]
    const yes = await runOsc8ProbeThroughRealCaller({
      appId: "warp",
      supportsOsc8: true,
      supportsPlainUrl: false,
      preExistingWindows: preexisting,
    })
    expect(yes.result.observation?.outcome).toBe("supported")
    expect(yes.dialogScreenshots).toBe(0)

    const asks = await runOsc8ProbeThroughRealCaller({
      appId: "com.microsoft.VSCode",
      preExistingWindows: preexisting,
      asksFirstQuestion: "Do you want Code to open the external website?",
    })
    expect(asks.result.observation).toBeUndefined()
    expect(asks.result.tests?.[0]?.status).toBe("probe-todo")
    expect(asks.result.tests?.[0]?.reason).toContain("Asks first")
    expect(asks.dialogScreenshots).toBe(1)
  })

  test("an unavailable reading with detail from another app (not reader='link-click') still falls through to the ordinary OSC 8 probe", async () => {
    const probe = ALL_PROBES.find((entry) => entry.id === "extensions.osc8")
    if (!probe?.term) throw new Error("extensions.osc8 probe missing")
    const writes: string[] = []
    const source: TermProbeSource = {
      kind: "live",
      now: () => Date.now(),
      randomUUID: () => "00000000-0000-4000-8000-000000000000",
      rows: 24,
      cols: 80,
      write: (text) => void writes.push(text),
      queryCursorPosition: async () => ({ row: 1, col: 5 }),
      measureRenderedWidth: async () => null,
      query: async () => null,
      queryOutcome: async () => ({ raw: "", rawBase64: "", match: null, reason: "timeout" }),
      queryWithSentinel: async () => null,
      queryWithSentinelOutcome: async () => ({ raw: "", rawBase64: "", match: null, reason: "timeout" }),
      queryMode: async () => null,
      readInput: async () => null,
      utf8Decoding: async () => ({ status: "single-cell", width: 1, queries: [] }),
      locale: () => "en_US.UTF-8",
      readAppSemanticState: async () => ({
        status: "unavailable",
        reason: "No semantic reader for this App",
        detail: { commands: [], phases: [] },
      }),
    }
    const result = await probe.term(source)
    // Ordinary OSC 8 term probe ran (wrote OSC 8 link) instead of returning the semantic reader's unavailable reason.
    expect(writes.some((chunk) => chunk.includes("\x1b]8;;"))).toBe(true)
    expect(result.tests?.[0]?.reason).not.toBe("No semantic reader for this App")
  })

  test("asks first: a confirmation dialog opens nothing, presses nothing, captures a picture, and records the question as open", async () => {
    const question = "Do you want Code to open the external website?"
    const asks = await runOsc8ProbeThroughRealCaller({
      appId: "com.microsoft.VSCode",
      asksFirstQuestion: question,
    })
    expect(asks.result.observation).toBeUndefined()
    expect(asks.result.tests?.[0]?.status).toBe("probe-todo")
    expect(asks.result.tests?.[0]?.reason).toContain("Asks first")
    expect(asks.result.tests?.[0]?.reason).toContain(question)
    expect(asks.dialogScreenshots).toBe(1)
  })

  test("the links run after every other row, because the browser then stays in front", () => {
    const asked = ["extensions.osc8", "modes.deccolm", "extensions.osc52-clipboard", "modes.auto-wrap"]
    const order = (opensBrowser: boolean) =>
      selectAppProbes(asked, "cmux", opensBrowser).selected.map((probe) => probe.id)
    expect(order(true).at(-1)).toBe("extensions.osc8")
    expect(order(false)[0]).toBe("extensions.osc8")
  })

  test("a look for a question that fails leaves the row open, never a No", async () => {
    const blind = await runOsc8ProbeThroughRealCaller({ appId: "cmux", supportsOsc8: false, dialogLookFails: true })
    expect(blind.result.observation).toBeUndefined()
    expect(blind.result.tests?.[0]?.reason).toContain("couldn't check whether the app asks first")
  })

  test("if Safari stays in front after warm-up, after self-test, before a click, or self-test stalls, the row stays open without clicking Safari", async () => {
    const afterWarmup = await runOsc8ProbeThroughRealCaller({ appId: "cmux", refrontFailsOnCall: 1 })
    expect(afterWarmup.result.observation).toBeUndefined()
    expect(afterWarmup.result.tests?.[0]?.status).toBe("probe-todo")
    expect(afterWarmup.result.tests?.[0]?.reason).toMatch(/after warm-up/)
    expect(afterWarmup.clickCountsSeen).toHaveLength(0)
    expect(afterWarmup.openedUrls).toHaveLength(1)

    const afterSelftest = await runOsc8ProbeThroughRealCaller({ appId: "cmux", refrontFailsOnCall: 2 })
    expect(afterSelftest.result.observation).toBeUndefined()
    expect(afterSelftest.result.tests?.[0]?.status).toBe("probe-todo")
    expect(afterSelftest.result.tests?.[0]?.reason).toMatch(/after self-test/)
    expect(afterSelftest.clickCountsSeen).toHaveLength(0)
    expect(afterSelftest.openedUrls).toHaveLength(2)

    const safariFront = await runOsc8ProbeThroughRealCaller({ appId: "cmux", safariStaysInFrontOnStep: 2 })
    expect(safariFront.result.observation).toBeUndefined()
    expect(safariFront.result.tests?.[0]?.status).toBe("probe-todo")
    expect(safariFront.result.tests?.[0]?.reason).toMatch(/Safari or another window stayed in front/)
    expect(safariFront.clickCountsSeen).toHaveLength(1)

    const stalled = await runOsc8ProbeThroughRealCaller({ appId: "cursor", selftestStalls: true, warmupTimeoutMs: 40 })
    expect(stalled.result.observation).toBeUndefined()
    expect(stalled.result.tests?.[0]?.status).toBe("probe-todo")
    expect(stalled.result.tests?.[0]?.reason).toMatch(/self-test did not request/)
    expect(stalled.clickCountsSeen).toHaveLength(0)
  })

  test("a late warm-up request counts as otherRequests, never as a step or late-step error", async () => {
    const timedOutWarmup = await runOsc8ProbeThroughRealCaller({
      appId: "cmux",
      supportsOsc8: true,
      supportsPlainUrl: false,
      warmupTimeoutMs: 30,
      lateWarmupDuringBeside: "timed-out",
    })
    expect(timedOutWarmup.result.observation?.outcome).toBe("supported")
    const readingA = JSON.parse(timedOutWarmup.result.response!) as {
      beside: string
      detail: {
        warmup: { url: string; arrived: boolean }
        otherRequests: Array<{ url: string; pathname: string }>
      }
    }
    expect(readingA.beside).toBe("")
    expect(readingA.detail.warmup.arrived).toBe(false)
    expect(readingA.detail.otherRequests.map((r) => r.url)).toContain(readingA.detail.warmup.url)

    const duplicateWarmup = await runOsc8ProbeThroughRealCaller({
      appId: "cmux",
      supportsOsc8: true,
      supportsPlainUrl: false,
      lateWarmupDuringBeside: "duplicate",
    })
    expect(duplicateWarmup.result.observation?.outcome).toBe("supported")
    const readingB = JSON.parse(duplicateWarmup.result.response!) as {
      beside: string
      detail: {
        warmup: { url: string; arrived: boolean }
        otherRequests: Array<{ url: string; pathname: string }>
      }
    }
    expect(readingB.beside).toBe("")
    expect(readingB.detail.warmup.arrived).toBe(true)
    expect(readingB.detail.otherRequests.map((r) => r.url)).toContain(readingB.detail.warmup.url)
  })

  test("Safari cold start taking 25 s on warm-up and 0.4 s afterwards completes with a result under the row's real wallMs", async () => {
    const osc8Probe = ALL_PROBES.find((entry) => entry.id === "extensions.osc8")
    expect(osc8Probe?.wallMs).toBe(180_000)

    vi.useFakeTimers()
    const writes: string[] = []
    const clickCol = 25
    const origWrite = process.stdout.write.bind(process.stdout)
    const origStdinEmit = process.stdin.emit.bind(process.stdin)
    let mouseOn = false
    process.stdout.write = ((chunk: unknown, ...rest: unknown[]) => {
      const text = typeof chunk === "string" ? chunk : Buffer.isBuffer(chunk) ? chunk.toString("utf8") : ""
      writes.push(text)
      if (text.includes("\x1b[?1000h")) mouseOn = true
      if (text.includes("\x1b[?1000l")) mouseOn = false
      if (text.includes("\x1b[6n")) {
        queueMicrotask(() => origStdinEmit("data", Buffer.from(`\x1b[5;${clickCol}R`)))
      }
      return (origWrite as (...args: unknown[]) => boolean)(chunk, ...rest)
    }) as typeof process.stdout.write

    const verifiedSpy = vi.spyOn(ownedTerminalModule, "ownedTerminalVerifiedFor").mockReturnValue(true)
    const measuredGeometry = {
      status: "measured" as const,
      at: "2026-12-31T05:40:00.000Z",
      source: "stty size on a /dev/fd reopen of the verified output device" as const,
      rows: 24,
      cols: 80,
      stdout: "24 80\n",
      stderr: "",
    }
    const events: string[] = []
    const hits: LoopbackLinkHit[] = []
    const fakeServer: LoopbackLinkServer = {
      baseUrl: "http://127.0.0.1:49999",
      hits: () => [...hits],
      close: () => {},
    }
    let safariStarted = false
    const scheduleSafariFetch = (url: string) => {
      const delayMs = safariStarted ? 400 : 25_000
      safariStarted = true
      setTimeout(() => {
        const parsed = new URL(url)
        hits.push({ url, pathname: parsed.pathname, atMs: Date.now() })
      }, delayMs)
    }

    try {
      const startedAt = Date.now()
      const batchPromise = runProbeBatch({
        ids: ["extensions.osc8"],
        captureRunId: "0123456789abcdef0123456789abcdef",
        subject: { kind: "term", id: "cmux", version: "0.65.2", os: "macos" },
        ownedTerminal: {
          geometrySource: measuredGeometry.source,
          geometryAtGrant: measuredGeometry,
          summary: "{}",
          readGeometry: async () => measuredGeometry,
          dispose: async () => {},
        },
        appDeclarations: appSemanticDeclarations(
          { kind: "term", id: "cmux", version: "0.65.2", os: "macos" },
          undefined,
          undefined,
          { hasOsc8ClickReader: true },
        ),
        input: {
          mechanism: "CGEvent",
          injectKey: async () => {},
          injectClick: async () => {
            if (mouseOn) {
              queueMicrotask(() => origStdinEmit("data", Buffer.from(`\x1b[<0;${clickCol};5M\x1b[<0;${clickCol};5m`)))
            }
          },
        },
        // Use all production timing defaults: 60 s warm-up, 10 s self-test, 2 s min wait, 600 ms settle, 180 s wall.
        macLinkClick: {
          appId: "cmux",
          createServer: () => fakeServer,
          refront: async () => {
            events.push("refront")
          },
          openUrl: async (url) => {
            events.push(`open:${new URL(url).pathname}`)
            scheduleSafariFetch(url)
          },
          cmdClick: async () => {
            events.push("cmdClick")
            const rendered = parseRenderedRow(writes, clickCol)
            if (rendered.osc8Url) scheduleSafariFetch(rendered.osc8Url)
          },
          inspectDialogs: async () => ({ frontmostPid: 4242, otherWindows: [], sheets: 0, question: null }),
        },
      })

      // Advance simulated time across the 25 s warm-up + 0.4 s self-test + 5 click steps (~35 s total, > old 30 s wall).
      let finishedAt: number | undefined
      const tracked = batchPromise.then((res) => {
        finishedAt = Date.now()
        return res
      })
      await vi.advanceTimersByTimeAsync(45_000)
      const batch = await tracked
      const elapsedMs = (finishedAt ?? Date.now()) - startedAt
      expect(elapsedMs).toBeGreaterThan(30_000)
      expect(elapsedMs).toBeLessThan(40_000)

      const row = batch.results.find((entry) => entry.featureId === "extensions.osc8")
      expect(row?.status, row?.reason).toBe("supported")
      expect(batch.ungradedDiagnostics["extensions.osc8"]).toBeUndefined()

      // Warm-up took 25 s, self-test took 0.4 s, and warm-up never entered selfTestMs or waitAfterClickMs.
      const assertion = batch.assertions.find((entry) => entry.featureId === "extensions.osc8")
      const observed = JSON.parse(assertion?.observed ?? "{}") as {
        detail?: {
          warmup?: { url: string; arrived: boolean; warmupMs: number; timeoutMs: number }
          timing?: { selfTestMs: number; waitAfterClickMs: number }
        }
      }
      expect(observed.detail?.warmup?.url).toBe("http://127.0.0.1:49999/0123456789-warmup")
      expect(observed.detail?.warmup?.arrived).toBe(true)
      expect(observed.detail?.warmup?.warmupMs).toBe(25_000)
      expect(observed.detail?.warmup?.timeoutMs).toBe(60_000)
      expect(observed.detail?.timing?.selfTestMs).toBe(400)
      expect(observed.detail?.timing?.waitAfterClickMs).toBe(2_000)

      // Order proves re-front ran after warm-up AND after self-test before the first click.
      expect(events.slice(0, 6)).toEqual([
        "open:/0123456789-warmup",
        "refront",
        "open:/0123456789-selftest",
        "refront",
        "refront",
        "cmdClick",
      ])
    } finally {
      verifiedSpy.mockRestore()
      process.stdout.write = origWrite
      vi.useRealTimers()
    }
  })

  test("runProbeBatch wires macLinkClick through real offline replay with zero DeclaredUntestableCollision", async () => {
    const writes: string[] = []
    const clickCol = 25
    const origWrite = process.stdout.write.bind(process.stdout)
    const origStdinEmit = process.stdin.emit.bind(process.stdin)
    let mouseOn = false
    process.stdout.write = ((chunk: unknown, ...rest: unknown[]) => {
      const text = typeof chunk === "string" ? chunk : Buffer.isBuffer(chunk) ? chunk.toString("utf8") : ""
      writes.push(text)
      if (text.includes("\x1b[?1000h")) mouseOn = true
      if (text.includes("\x1b[?1000l")) mouseOn = false
      if (text.includes("\x1b[6n")) {
        queueMicrotask(() => origStdinEmit("data", Buffer.from(`\x1b[5;${clickCol}R`)))
      }
      return (origWrite as (...args: unknown[]) => boolean)(chunk, ...rest)
    }) as typeof process.stdout.write

    const verifiedSpy = vi.spyOn(ownedTerminalModule, "ownedTerminalVerifiedFor").mockReturnValue(true)
    const measuredGeometry = {
      status: "measured" as const,
      at: "2026-12-31T05:40:00.000Z",
      source: "stty size on a /dev/fd reopen of the verified output device" as const,
      rows: 24,
      cols: 80,
      stdout: "24 80\n",
      stderr: "",
    }
    try {
      const batch = await runProbeBatch({
        ids: ["extensions.osc8"],
        captureRunId: "0123456789abcdef0123456789abcdef",
        subject: { kind: "term", id: "cmux", version: "0.65.2", os: "macos" },
        ownedTerminal: {
          geometrySource: measuredGeometry.source,
          geometryAtGrant: measuredGeometry,
          summary: "{}",
          readGeometry: async () => measuredGeometry,
          dispose: async () => {},
        },
        appDeclarations: appSemanticDeclarations(
          { kind: "term", id: "cmux", version: "0.65.2", os: "macos" },
          undefined,
          undefined,
          { hasOsc8ClickReader: true },
        ),
        input: {
          mechanism: "CGEvent",
          injectKey: async () => {},
          injectClick: async () => {
            if (mouseOn) {
              queueMicrotask(() => origStdinEmit("data", Buffer.from(`\x1b[<0;${clickCol};5M\x1b[<0;${clickCol};5m`)))
            }
          },
        },
        macLinkClick: {
          appId: "cmux",
          settleAfterWriteMs: 0,
          pollMs: 10,
          selfTestTimeoutMs: 250,
          minWaitAfterClickMs: 60,
          refront: async () => {},
          openUrl: async (url) => {
            await fetch(url)
          },
          cmdClick: async () => {
            const rendered = parseRenderedRow(writes, clickCol)
            if (rendered.osc8Url) await fetch(rendered.osc8Url)
          },
          inspectDialogs: async () => ({ frontmostPid: 4242, otherWindows: [], sheets: 0, question: null }),
        },
      })
      const row = batch.results.find((entry) => entry.featureId === "extensions.osc8")
      expect(row?.status, row?.reason).toBe("supported")
      expect(batch.ungradedDiagnostics["extensions.osc8"]).toBeUndefined()
    } finally {
      verifiedSpy.mockRestore()
      process.stdout.write = origWrite
    }
  })
})
