/**
 * @failure Hosted macOS mode 2031 switching decides No from window-frame recoloring alone, skips switching on
 *   apps that omit DECRPM or answer Ps 0, runs on a kept Mac, or leaves the machine in the wrong
 *   appearance after an error (#34529).
 * @level l1
 * @consumer Real `runProbeBatch` caller -> `modes.color-scheme-reporting` -> `createDarwinColorSchemeSwitcher`.
 * @testonly none
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { PassThrough } from "node:stream"
import { afterEach, describe, expect, test, vi } from "vitest"
import { finishCapture, type Checkpoint } from "./capture-core.ts"
import { createDarwinColorSchemeSwitcher, type DarwinColorScheme } from "./darwin-input.ts"
import * as terminalOwnership from "./owned-terminal.ts"
import { runProbeBatch, scheduleAppProbes } from "./probes/unified.ts"

// Stored Mac frame background colors from runs 52898376046 (cmux light) and 52887884103 (VS Code dark).
const MAC_LIGHT_BG = "#feffff"
const MAC_DARK_BG = "#191a1b"
const PIXEL_GEOMETRY = { cellWidth: 8, cellHeight: 17, textWidth: 80, textHeight: 68 } as const
const FRAME_WIDTH = 100
const FRAME_HEIGHT = 100
const TEXT_ORIGIN = {
  origin: { x: 10, y: 20 },
  basis: "calibrated-fixture",
  basisKind: "calibrated-fixture",
  pixelGeometry: PIXEL_GEOMETRY,
}

function hexRgb(hex: string): readonly [number, number, number] {
  return [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)]
}

/** Synthesize a depth-8 RGBA window image: chrome bar (rows 0..9) in chromeHex, text area in textBgHex. */
function makeWindowRgba(textBgHex: string, chromeHex: string): Uint8Array {
  const rgba = new Uint8Array(FRAME_WIDTH * FRAME_HEIGHT * 4)
  const [tr, tg, tb] = hexRgb(textBgHex)
  const [cr, cg, cb] = hexRgb(chromeHex)
  for (let y = 0; y < FRAME_HEIGHT; y++) {
    const isChrome = y < 10
    const [r, g, b] = isChrome ? [cr, cg, cb] : [tr, tg, tb]
    for (let x = 0; x < FRAME_WIDTH; x++) {
      const i = (y * FRAME_WIDTH + x) * 4
      rgba[i] = r
      rgba[i + 1] = g
      rgba[i + 2] = b
      rgba[i + 3] = 255
    }
  }
  return rgba
}

afterEach(() => {
  vi.restoreAllMocks()
})

interface RealBatchScenario {
  readonly appId: string
  readonly ids?: string[]
  readonly initialScheme?: DarwinColorScheme
  readonly decrpm: "normal" | 0 | null
  readonly reportsWhenOn?: boolean
  readonly answers996?: boolean
  readonly textBackgrounds?: readonly [string, string, string, string]
  readonly chromeColors?: readonly [string, string, string, string]
  readonly uncalibrated?: boolean
  readonly failOnSwitchNumber?: number
  readonly failFromSwitchNumber?: number
}

function hostedMacReceipt(runId: string) {
  return {
    schemaVersion: 1,
    kind: "github-hosted-runner",
    runId,
    collectedAt: "2026-12-31T04:11:46.009Z",
    job: {
      repository: "beorn/terminfo.dev",
      workflow: "macos-measurement",
      workflowRef: "beorn/terminfo.dev/.github/workflows/macos-measurement.yml@refs/heads/task/34529-mac-2nd-cmux",
      githubRunId: "52898376046",
      githubRunAttempt: "1",
      job: "measure-macos",
      jobId: "163766901663",
    },
    runner: {
      environment: "github-hosted",
      name: "GitHub Actions 1000059964",
      os: "macOS",
      arch: "ARM64",
      imageOS: "macos26",
      imageVersion: "20261215.0569.1",
      trackingId: "github_c3ef4d4b-d06d-43c1-8e95-13ef6324568f",
    },
    vm: {
      identityAtJobStart: {
        machineIdSha256: "b4917c29a0948cbf6d9d318567e09914a95806f1f5dc714f71708ee3f645a658",
        productUuidSha256: "e03d1f8b7f8abf6a641fe7820e7ee0b3ae9f39fe15c7b4cfe233b639dc0adb26",
        bootIdSha256: "25b6d0b020b6c707db99f542733e0d2e93024bb8af7df13278744f33cf407f94",
      },
      identityAtCollection: {
        machineIdSha256: "b4917c29a0948cbf6d9d318567e09914a95806f1f5dc714f71708ee3f645a658",
        productUuidSha256: "e03d1f8b7f8abf6a641fe7820e7ee0b3ae9f39fe15c7b4cfe233b639dc0adb26",
        bootIdSha256: "25b6d0b020b6c707db99f542733e0d2e93024bb8af7df13278744f33cf407f94",
      },
    },
  }
}

async function runThroughBatch(scenario: RealBatchScenario) {
  vi.spyOn(terminalOwnership, "ownedTerminalVerifiedFor").mockReturnValue(true)
  const receiptDir = mkdtempSync(join(tmpdir(), "terminfo-darwin-scheme-"))
  const receiptPath = join(receiptDir, "host-measured.json")
  const captureRunId = "6d82767142c572f825eee47ccad3892b"
  writeFileSync(receiptPath, JSON.stringify(hostedMacReceipt(captureRunId)), "utf8")
  const previousReceipt = process.env.TERMINFO_DISPOSABLE_RECEIPT
  process.env.TERMINFO_DISPOSABLE_RECEIPT = receiptPath
  let currentScheme: DarwinColorScheme = scenario.initialScheme ?? "light"
  let mode2031 = false
  let switchCalls = 0
  const helperLog: string[] = []
  let captureIndex = 0

  const switcherResult = createDarwinColorSchemeSwitcher({
    helperPath: "/fixture/darwin-input-helper",
    platform: "darwin",
    env: { GITHUB_ACTIONS: "true", RUNNER_ENVIRONMENT: "github-hosted" },
    run: async (_file, args) => {
      helperLog.push(args.join(" "))
      if (args[0] === "color-scheme" && args[1] === "get") {
        return { stdout: `scheme=${currentScheme}\n`, stderr: "" }
      }
      if (args[0] === "color-scheme" && args[1] === "set") {
        const next = args[2] as DarwinColorScheme
        switchCalls += 1
        if (
          scenario.failOnSwitchNumber === switchCalls ||
          (scenario.failFromSwitchNumber !== undefined && switchCalls >= scenario.failFromSwitchNumber)
        ) {
          throw new Error("simulated SkyLight switch error")
        }
        currentScheme = next
        if (scenario.reportsWhenOn && mode2031) {
          const code = next === "dark" ? 1 : 2
          queueMicrotask(() => {
            process.stdin.emit("data", Buffer.from(`\x1b[?997;${code}n`))
          })
        }
        return { stdout: `scheme=${currentScheme}\n`, stderr: "" }
      }
      throw new Error(`unexpected helper args: ${args.join(" ")}`)
    },
  })
  if (switcherResult.status !== "ready") throw new Error(switcherResult.reason)

  const out = new PassThrough() as unknown as NodeJS.WriteStream
  const rawWrite = out.write.bind(out)
  out.write = ((chunk: string | Uint8Array, ...rest: unknown[]) => {
    const text = Buffer.from(chunk).toString("utf8")
    if (text.includes("\x1b[?2031h")) mode2031 = true
    if (text.includes("\x1b[?2031l")) mode2031 = false
    // DECRPM 2031 query with DA1 sentinel
    if (text.includes("\x1b[?2031$p")) {
      const decrpmReply =
        scenario.decrpm === null ? "" : scenario.decrpm === 0 ? "\x1b[?2031;0$y" : `\x1b[?2031;${mode2031 ? 1 : 2}$y`
      queueMicrotask(() => {
        process.stdin.emit("data", Buffer.from(`${decrpmReply}\x1b[?62;c`))
      })
    } else if (text.includes("\x1b[?996n")) {
      const schemeReply = scenario.answers996 ? `\x1b[?997;${currentScheme === "dark" ? 1 : 2}n` : ""
      queueMicrotask(() => {
        process.stdin.emit("data", Buffer.from(`${schemeReply}\x1b[?62;c`))
      })
    } else if (text === "\x1b[5n") {
      queueMicrotask(() => {
        process.stdin.emit("data", Buffer.from("\x1b[0n"))
      })
    }
    return (rawWrite as (...args: unknown[]) => boolean)(chunk, ...rest)
  }) as typeof out.write

  const ownedTerminal = {
    summary: JSON.stringify({ kind: "darwinHosted", app: scenario.appId }),
    geometrySource: "fixture" as const,
    geometryAtGrant: { status: "measured" as const, rows: 4, cols: 10 },
    readGeometry: async () => ({ status: "measured" as const, rows: 4, cols: 10 }),
    verify: async () => {},
  } as unknown as terminalOwnership.OwnedTerminal

  const captureDir = join(receiptDir, "captures")
  mkdirSync(captureDir, { recursive: true })
  const capture = async (checkpoint: Checkpoint) => {
    const idx = captureIndex++
    const bg = scenario.textBackgrounds?.[idx] ?? (currentScheme === "dark" ? MAC_DARK_BG : MAC_LIGHT_BG)
    const chrome = scenario.chromeColors?.[idx] ?? (currentScheme === "dark" ? MAC_DARK_BG : MAC_LIGHT_BG)
    const rgba = makeWindowRgba(bg, chrome)
    const png = Buffer.from(`fixture-png:${bg}:${chrome}`)
    return finishCapture({
      directory: captureDir,
      onRetained: () => {},
      checkpoint,
      source: {
        width: FRAME_WIDTH,
        height: FRAME_HEIGHT,
        format: "png",
        bytes: png,
        capturedAt: Date.now(),
      },
      png,
      origin: TEXT_ORIGIN,
      trace: { platform: "darwin", scale: 1 },
      decoded: { width: FRAME_WIDTH, height: FRAME_HEIGHT, rgba },
    })
  }

  try {
    const batch = await runProbeBatch({
      ids: scenario.ids ?? ["modes.color-scheme-reporting"],
      captureRunId,
      out,
      subject: { kind: "term", id: scenario.appId, os: "macos", version: "fixture" },
      ownedTerminal,
      capture,
      captureKind: "pixels",
      ...(!scenario.uncalibrated && {
        prepareCapture: async ({ source }) => {
          source.captureGeometry = { status: "measured", geometry: PIXEL_GEOMETRY }
        },
      }),
      darwinColorScheme: switcherResult.switcher,
    })
    return { batch, helperLog, getCurrentScheme: () => currentScheme, getCaptureCount: () => captureIndex }
  } finally {
    if (previousReceipt === undefined) delete process.env.TERMINFO_DISPOSABLE_RECEIPT
    else process.env.TERMINFO_DISPOSABLE_RECEIPT = previousReceipt
    rmSync(receiptDir, { recursive: true, force: true })
  }
}

describe("createDarwinColorSchemeSwitcher guard and scheduling (#34529)", () => {
  test("refuses by name anywhere except a GitHub-hosted macOS runner", () => {
    expect(
      createDarwinColorSchemeSwitcher({
        helperPath: "/fixture/darwin-input-helper",
        platform: "darwin",
        env: {},
      }),
    ).toEqual({
      status: "refused",
      reason:
        "macOS color-scheme switching runs only on a disposable GitHub-hosted macOS runner, never on a kept machine",
    })
    expect(
      createDarwinColorSchemeSwitcher({
        helperPath: "/fixture/darwin-input-helper",
        platform: "darwin",
        env: { GITHUB_ACTIONS: "true", RUNNER_ENVIRONMENT: "self-hosted" },
      }).status,
    ).toBe("refused")
    expect(
      createDarwinColorSchemeSwitcher({
        helperPath: "/fixture/darwin-input-helper",
        platform: "linux",
        env: { GITHUB_ACTIONS: "true", RUNNER_ENVIRONMENT: "github-hosted" },
      }).status,
    ).toBe("refused")
    expect(
      createDarwinColorSchemeSwitcher({
        helperPath: undefined,
        platform: "darwin",
        env: { GITHUB_ACTIONS: "true", RUNNER_ENVIRONMENT: "github-hosted" },
      }).status,
    ).toBe("refused")
  })

  test("scheduleAppProbes puts modes.color-scheme-reporting at the end of mainBody, before textColour and asks", () => {
    const ordered = scheduleAppProbes(
      [
        { id: "extensions.osc52-read" },
        { id: "extensions.osc110-reset-fg" },
        { id: "modes.color-scheme-reporting" },
        { id: "modes.auto-wrap" },
        { id: "extensions.iterm2-images" },
      ],
      "iterm2",
    )
    expect(ordered.map((probe) => probe.id)).toEqual([
      "modes.auto-wrap",
      "modes.color-scheme-reporting",
      "extensions.iterm2-images",
      "extensions.osc110-reset-fg",
      "extensions.osc52-read",
    ])
  })

  test("scheduleAppProbes keeps textColour before clipboard and consent on non-iTerm2 apps", () => {
    const ordered = scheduleAppProbes(
      [
        { id: "extensions.osc52-read" },
        { id: "extensions.osc110-reset-fg" },
        { id: "modes.color-scheme-reporting" },
        { id: "modes.auto-wrap" },
        { id: "extensions.iterm2-images" },
      ],
      "cmux",
    )
    expect(ordered.map((probe) => probe.id)).toEqual([
      "modes.auto-wrap",
      "modes.color-scheme-reporting",
      "extensions.osc110-reset-fg",
      "extensions.osc52-read",
      "extensions.iterm2-images",
    ])
  })
})

describe("modes.color-scheme-reporting through real runProbeBatch on hosted macOS (#34529)", () => {
  test("Yes: reports both switches with mode on, quiet when off, restores initial look and reads it back", async () => {
    const { batch, getCurrentScheme } = await runThroughBatch({
      appId: "cmux",
      initialScheme: "light",
      decrpm: "normal",
      reportsWhenOn: true,
      answers996: true,
    })
    const row = batch.results.find((r) => r.featureId === "modes.color-scheme-reporting")
    expect(row?.status).toBe("supported")
    expect(getCurrentScheme()).toBe("light")
    expect(JSON.parse(batch.rawReplies["collector.darwinColorSchemeRestore"] ?? "{}")).toEqual({
      initial: "light",
      beforeRestore: "light",
      restored: "light",
      readBack: "light",
      switched: false,
    })
  }, 25_000)

  test("No by 996: silent under mode 2031 while CSI ? 996 n follows all four switches", async () => {
    const { batch, getCurrentScheme } = await runThroughBatch({
      appId: "vs-code",
      initialScheme: "dark",
      decrpm: 0,
      reportsWhenOn: false,
      answers996: true,
    })
    const row = batch.results.find((r) => r.featureId === "modes.color-scheme-reporting")
    expect(row?.status).toBe("unsupported")
    expect(getCurrentScheme()).toBe("dark")
    expect(JSON.parse(batch.rawReplies["collector.darwinColorSchemeRestore"] ?? "{}")).toEqual({
      initial: "dark",
      beforeRestore: "light",
      restored: "dark",
      readBack: "dark",
      switched: true,
    })
  }, 25_000)

  test("No by text area: no DECRPM and silent 996, but plain text-area background alternates cleanly through real finishCapture", async () => {
    const { batch, getCurrentScheme } = await runThroughBatch({
      appId: "terminal-app",
      initialScheme: "light",
      decrpm: null,
      reportsWhenOn: false,
      answers996: false,
      textBackgrounds: [MAC_DARK_BG, MAC_LIGHT_BG, MAC_DARK_BG, MAC_LIGHT_BG],
      chromeColors: [MAC_DARK_BG, MAC_LIGHT_BG, MAC_DARK_BG, MAC_LIGHT_BG],
    })
    const row = batch.results.find((r) => r.featureId === "modes.color-scheme-reporting")
    expect(row?.status).toBe("unsupported")
    expect(batch.screenshotRefs.length).toBeGreaterThanOrEqual(2)
    expect(JSON.parse(batch.rawReplies["modes.color-scheme-reporting"] ?? "{}").captures).toHaveLength(4)
    expect(getCurrentScheme()).toBe("light")
  }, 25_000)

  test("Only the frame changed = open with the exact fixed-text-colors reason through real finishCapture", async () => {
    const { batch, getCurrentScheme } = await runThroughBatch({
      appId: "terminal-app",
      initialScheme: "light",
      decrpm: null,
      reportsWhenOn: false,
      answers996: false,
      textBackgrounds: [MAC_LIGHT_BG, MAC_LIGHT_BG, MAC_LIGHT_BG, MAC_LIGHT_BG],
      chromeColors: [MAC_DARK_BG, MAC_LIGHT_BG, MAC_DARK_BG, MAC_LIGHT_BG],
    })
    const row = batch.results.find((r) => r.featureId === "modes.color-scheme-reporting")
    expect(row?.status).toBe("probe-todo")
    expect(row?.reason).toBe("The app keeps its text colors when macOS switches")
    expect(batch.screenshotRefs.length).toBeGreaterThanOrEqual(2)
    expect(JSON.parse(batch.rawReplies["modes.color-scheme-reporting"] ?? "{}").captures).toHaveLength(4)
    expect(getCurrentScheme()).toBe("light")
  }, 25_000)

  test("Drift in text-area background (dark1 !== dark2) = open", async () => {
    const { batch, getCurrentScheme } = await runThroughBatch({
      appId: "warp",
      initialScheme: "light",
      decrpm: null,
      reportsWhenOn: false,
      answers996: false,
      textBackgrounds: [MAC_DARK_BG, MAC_LIGHT_BG, "#222324", MAC_LIGHT_BG],
      chromeColors: [MAC_DARK_BG, MAC_LIGHT_BG, MAC_DARK_BG, MAC_LIGHT_BG],
    })
    const row = batch.results.find((r) => r.featureId === "modes.color-scheme-reporting")
    expect(row?.status).toBe("probe-todo")
    expect(getCurrentScheme()).toBe("light")
  }, 25_000)

  test("Without calibrated pixelGeometry, asks finishCapture for no cells at all and CSI ? 996 n still decides (#34529 12 b)", async () => {
    const { batch, getCurrentScheme, getCaptureCount } = await runThroughBatch({
      appId: "cmux",
      initialScheme: "light",
      decrpm: 0,
      reportsWhenOn: false,
      answers996: true,
      uncalibrated: true,
    })
    const row = batch.results.find((r) => r.featureId === "modes.color-scheme-reporting")
    expect(row?.status).toBe("unsupported")
    expect(getCaptureCount()).toBe(0)
    expect(getCurrentScheme()).toBe("light")
  }, 25_000)

  test("Error on first switch (nothing changed): keeps row open, skips restore switch, and runs the next probe", async () => {
    const { batch, helperLog, getCurrentScheme } = await runThroughBatch({
      appId: "iterm2",
      ids: ["modes.color-scheme-reporting", "extensions.osc110-reset-fg"],
      initialScheme: "light",
      decrpm: "normal",
      reportsWhenOn: false,
      answers996: false,
      failOnSwitchNumber: 1,
    })
    const schemeRow = batch.results.find((r) => r.featureId === "modes.color-scheme-reporting")
    const nextRow = batch.results.find((r) => r.featureId === "extensions.osc110-reset-fg")
    expect(schemeRow?.status).toBe("probe-todo")
    expect(schemeRow?.reason).toContain("macOS appearance switch unavailable")
    expect(batch.ungradedDiagnostics["modes.color-scheme-reporting"]).toBeUndefined()
    expect(nextRow?.attempt.scope).toBe("probe")
    expect(getCurrentScheme()).toBe("light")
    expect(helperLog).toEqual(["color-scheme get", "color-scheme set dark", "color-scheme get"])
    expect(JSON.parse(batch.rawReplies["collector.darwinColorSchemeRestore"] ?? "{}")).toEqual({
      initial: "light",
      beforeRestore: "light",
      restored: "light",
      readBack: "light",
      switched: false,
    })
  }, 25_000)

  test("Error mid-switch: restores the initial OS appearance and reads it back in finally", async () => {
    const { batch, helperLog, getCurrentScheme } = await runThroughBatch({
      appId: "iterm2",
      initialScheme: "light",
      decrpm: "normal",
      reportsWhenOn: false,
      answers996: false,
      failOnSwitchNumber: 2,
    })
    // Switch 1 moved the machine to dark, switch 2 threw; finally reads dark, switches back to light and reads it back.
    expect(getCurrentScheme()).toBe("light")
    expect(helperLog.slice(-3)).toEqual(["color-scheme get", "color-scheme set light", "color-scheme get"])
    expect(JSON.parse(batch.rawReplies["collector.darwinColorSchemeRestore"] ?? "{}")).toEqual({
      initial: "light",
      beforeRestore: "dark",
      restored: "light",
      readBack: "light",
      switched: true,
    })
  }, 25_000)

  test("Error when restoring a real change stops the run with MutationRestoreRefused", async () => {
    await expect(
      runThroughBatch({
        appId: "iterm2",
        ids: ["modes.color-scheme-reporting", "extensions.osc110-reset-fg"],
        initialScheme: "light",
        decrpm: "normal",
        reportsWhenOn: false,
        answers996: false,
        failFromSwitchNumber: 2,
      }),
    ).rejects.toMatchObject({ name: "MutationRestoreRefused" })
  }, 25_000)
})
