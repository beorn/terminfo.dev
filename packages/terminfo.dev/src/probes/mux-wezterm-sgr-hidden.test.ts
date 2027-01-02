/**
 * @failure Through the real app batch caller (`runProbeBatch`) and the real `sgr.hidden` probe,
 *   multiplexer hidden-text negatives inside WezTerm (`zellij`, `herdr`, `tmux`, `screen`) either stay
 *   demoted when all conditions hold, OR grade Unsupported when any safeguard fails: outer "wezterm" alone
 *   without a stored control run, mismatched WezTerm version or start-settings hash, control run missing
 *   `sgr.hidden: supported`, or non-WezTerm outer terminal (e.g. Kitty); OR either finished Yes or finished
 *   No fails the run's own reader (`parseObservation` from `@terminfo/run-parser`) (#34529 Piece 49 Part 3).
 * @level l1
 * @consumer The real app batch collector (`runProbeBatch`), `finalizeVisualResult`, and `@terminfo/run-parser` (`parseObservation`).
 * @testonly none
 */
import { spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { afterEach, describe, expect, test, vi } from "vitest"
import {
  setRetainedPixelSource,
  type ObservationFrame,
  type OuterImageControlRun,
  type ProbeSubject,
  type RetainedCropPixels,
} from "@terminfo/probe-defs"
import { parseObservation } from "@terminfo/run-parser"
import * as terminalOwnership from "../owned-terminal.ts"
import { readOuterImageControlRecord, runProbeBatch, type ProbeCapture } from "./unified.ts"

const launcherScript = fileURLToPath(new URL("../../../../scripts/linux-container-run.sh", import.meta.url))
const originalWrite = process.stdout.write
const geometry = { cellWidth: 8, cellHeight: 16, textWidth: 640, textHeight: 384 }
const WEZTERM_VERSION = "0-unstable-2026-12-10"
const WEZTERM_CONFIG_HASH = createHash("sha256").update("return { enable_kitty_keyboard = true }\n").digest("hex")
const CONTROL_RUN_ID = "wezterm-hidden-control-run-30f926e9"

const VALID_CONTROL: OuterImageControlRun = {
  terminalId: "wezterm",
  version: WEZTERM_VERSION,
  configSha256: WEZTERM_CONFIG_HASH,
  controlRunId: CONTROL_RUN_ID,
  supportedFeatures: ["sgr.hidden"],
}

afterEach(() => {
  setRetainedPixelSource(undefined)
  process.stdout.write = originalWrite
  process.stdin.removeAllListeners("data")
  vi.restoreAllMocks()
})

function ownedGeometry(rows = 24, cols = 80) {
  const measured = {
    status: "measured" as const,
    at: "2026-12-31T10:00:00.000Z",
    rows,
    cols,
    stdout: `${rows} ${cols}\n`,
    stderr: "",
    source: "stty size on a /proc/self/fd reopen of the verified output device" as const,
  }
  return {
    geometrySource: measured.source,
    geometryAtGrant: measured,
    summary: "{}",
    readGeometry: async () => measured,
    dispose: async () => {},
  }
}

function digestOf(bytes: Uint8Array | string): string {
  return `sha256:${createHash("sha256").update(bytes).digest("hex")}`
}

type RgbTriplet = readonly [number, number, number]

/** Build an in-memory depth-8 RGB crop with optional centered glyph strokes (identical to live pixel decode). */
function makeCropRgb(
  width: number,
  height: number,
  bg: RgbTriplet,
  ink?: RgbTriplet,
): {
  readonly pixels: RetainedCropPixels
  readonly regionDigest: string
  readonly rendering: Record<string, unknown>
} {
  const rgb = new Uint8Array(width * height * 3)
  const coverage = new Uint8Array(width * height)
  for (let i = 0; i < width * height; i += 1) {
    rgb[i * 3] = bg[0]
    rgb[i * 3 + 1] = bg[1]
    rgb[i * 3 + 2] = bg[2]
  }
  let inkCount = 0
  if (ink) {
    // Draw a vertical stem inside each 8px cell so ink coverage cleanly exceeds INK_FLOOR_SHARE.
    for (let y = 2; y < height - 2; y += 1) {
      for (let cellX = 0; cellX < width; cellX += 8) {
        for (let dx = 2; dx <= 5 && cellX + dx < width; dx += 1) {
          const idx = y * width + cellX + dx
          const offset = idx * 3
          rgb[offset] = ink[0]
          rgb[offset + 1] = ink[1]
          rgb[offset + 2] = ink[2]
          coverage[idx] = 255
          inkCount += 1
        }
      }
    }
  }
  const toHex = ([r, g, b]: RgbTriplet) => `#${[r, g, b].map((c) => c.toString(16).padStart(2, "0")).join("")}`
  const contrast = ink ? Math.max(Math.abs(ink[0] - bg[0]), Math.abs(ink[1] - bg[1]), Math.abs(ink[2] - bg[2])) : 0
  const rendering: Record<string, unknown> = {
    background: toHex(bg),
    inkColour: toHex(ink ?? bg),
    inkCount,
    pixelCount: width * height,
    inkCoverage: inkCount / (width * height),
    contrast,
    maskDigest: digestOf(rgb),
  }
  return { pixels: { rgb, coverage }, regionDigest: digestOf(rgb), rendering }
}

interface HiddenSimOptions {
  readonly subjectId?: "zellij" | "herdr" | "tmux" | "screen"
  readonly outerTerminal?: string | null
  readonly hiddenWorks: boolean
  readonly decrqssReply?: string
  readonly outerImageControl?: OuterImageControlRun
  readonly outerImageControlRecordPath?: string
  readonly outerVersion?: string
  readonly outerConfigSha256?: string
  readonly keyArrives?: boolean
}

async function runHiddenBatch(options: HiddenSimOptions) {
  vi.spyOn(terminalOwnership, "ownedTerminalVerifiedFor").mockReturnValue(true)
  const subjectId = options.subjectId ?? "zellij"
  const outerTerminal = options.outerTerminal === undefined ? "wezterm" : options.outerTerminal

  let currentSample: "blank" | "plain" | "hidden-target" | "inverse" = "blank"
  let witnessOn = false

  process.stdout.write = ((chunk: string | Uint8Array) => {
    const text = Buffer.from(chunk).toString("utf8")
    if (text.includes("\x1bP$qm\x1b\\")) {
      const reply = options.decrqssReply ?? "\x1b[?62;22c"
      queueMicrotask(() => {
        process.stdin.emit("data", Buffer.from(reply))
      })
    } else if (text.includes("\x1b[c")) {
      queueMicrotask(() => {
        process.stdin.emit("data", Buffer.from("\x1b[?62;22c"))
      })
    } else if (text.includes("\x1b[6n")) {
      queueMicrotask(() => {
        process.stdin.emit("data", Buffer.from("\x1b[1;1R"))
      })
    }
    if (text.includes("\x1b[45m ")) {
      witnessOn = true
    } else if (text.includes("\x1b[0m \x1b[2;1H ")) {
      witnessOn = false
    } else if (text.includes("\x1b[7m")) {
      currentSample = "inverse"
    } else if (text.includes("\x1b[8m")) {
      currentSample = "hidden-target"
    } else if (text.includes("SAMPLE") || text.includes("HHHH")) {
      currentSample = "plain"
    } else if (text.includes("\x1b[2J")) {
      currentSample = "blank"
    }
    return true
  }) as typeof process.stdout.write

  let tick = 0
  let witnessTick = 0
  const retainedCrops = new Map<string, RetainedCropPixels>()
  setRetainedPixelSource({
    crop(pngRef) {
      const pixels = retainedCrops.get(pngRef)
      if (!pixels) throw new Error(`missing fixture crop for ${pngRef}`)
      return pixels
    },
  })
  const capture = (async ({ role, label, region }) => {
    tick += 1
    const cols = region ? region.right - region.left + 1 : 10
    const rows = region ? region.bottom - region.top + 1 : 1
    const width = cols * geometry.cellWidth
    const height = rows * geometry.cellHeight
    const isWitness = label.includes("paint witness") || label.includes("—")
    const isStability = label.includes("capture stability")

    let crop: ReturnType<typeof makeCropRgb>
    if (isWitness) {
      witnessTick += 1
      crop =
        witnessTick % 2 === 1
          ? makeCropRgb(width, height, [0, 0, 0], [255, 0, 255])
          : makeCropRgb(width, height, [0, 0, 0])
    } else if (isStability) {
      crop = makeCropRgb(width, height, [0, 0, 0])
    } else if (label.endsWith(": blank")) {
      crop = makeCropRgb(width, height, [0, 0, 0])
    } else if (label.endsWith(": inverse") || label.endsWith(": handled")) {
      crop = makeCropRgb(width, height, [221, 221, 221], [0, 0, 0])
    } else if (label.endsWith(": target")) {
      crop = options.hiddenWorks
        ? makeCropRgb(width, height, [0, 0, 0])
        : makeCropRgb(width, height, [0, 0, 0], [221, 221, 221])
    } else if (label.endsWith(": plain") || label.endsWith(": made-up")) {
      crop = makeCropRgb(width, height, [0, 0, 0], [221, 221, 221])
    } else {
      crop =
        currentSample === "blank"
          ? makeCropRgb(width, height, [0, 0, 0])
          : makeCropRgb(width, height, [0, 0, 0], [221, 221, 221])
    }

    const ref = digestOf(`frame:${tick}:${label}:${crop.regionDigest}`)
    retainedCrops.set(ref, crop.pixels)
    const frame: ObservationFrame = {
      kind: "pixels",
      role,
      label,
      capturedAt: 1_798_740_000_000 + tick,
      ref,
      pixelsDigest: digestOf(`whole:${crop.regionDigest}`),
      regionDigest: crop.regionDigest,
      regionRectangle: {
        x: ((region?.left ?? 1) - 1) * geometry.cellWidth,
        y: ((region?.top ?? 1) - 1) * geometry.cellHeight,
        width,
        height,
      },
      rendering: crop.rendering as ObservationFrame["rendering"],
    }
    return { frame, trace: { captureCommand: "fixture", startedAt: 0, completedAt: 1 } }
  }) satisfies ProbeCapture

  const subject: ProbeSubject = {
    kind: "mux",
    id: subjectId,
    version:
      subjectId === "zellij" ? "0.46.1" : subjectId === "herdr" ? "0.9.5" : subjectId === "tmux" ? "3.8a" : "5.0.3",
    os: "linux",
    osVersion: null,
    outerTerminal,
    mux: subjectId,
    config: null,
    permissions: null,
  }

  return runProbeBatch({
    ids: ["sgr.hidden"],
    ownedTerminal: ownedGeometry(),
    subject,
    prepareCapture: async ({ source }) => {
      source.captureGeometry = { geometry, source: "measured by complete raster calibration" }
      source.insideMultiplexer = true
      if (subjectId === "tmux" || subjectId === "screen") source.mux = subjectId
    },
    ...(options.keyArrives !== undefined
      ? {
          input: {
            injectKey: async (key: string) => {
              if (options.keyArrives) {
                queueMicrotask(() => {
                  process.stdin.emit("data", Buffer.from(key))
                })
              }
            },
            injectClick: async () => {},
          },
        }
      : {}),
    capture,
    ...(options.outerImageControl ? { outerImageControl: options.outerImageControl } : {}),
    ...(options.outerImageControlRecordPath
      ? { outerImageControlRecordPath: options.outerImageControlRecordPath }
      : {}),
    ...(options.outerVersion !== undefined ? { outerVersion: options.outerVersion } : {}),
    ...(options.outerConfigSha256 !== undefined ? { outerConfigSha256: options.outerConfigSha256 } : {}),
  })
}

/** Feed the batch's finished observation through the run's own reader (`parseObservation` from `@terminfo/run-parser`). */
function parseBatchObservation(batch: Awaited<ReturnType<typeof runProbeBatch>>, featureId: string) {
  const observation = batch.observations.find((entry) => entry.featureId === featureId)
  expect(observation, `missing observation for ${featureId}`).toBeDefined()
  return parseObservation(
    JSON.parse(JSON.stringify(observation)),
    "piece49-sgr-hidden-test",
    new Set([featureId]),
    batch.rawReplies,
    JSON.parse(JSON.stringify(batch.assertions)),
    batch.screenshotRefs,
    [],
  )
}

describe("Piece 49 Part 3: sgr.hidden in multiplexers inside WezTerm", () => {
  test.each(["zellij", "herdr"] as const)(
    "%s in WezTerm: finished Yes AND finished No both pass parseObservation (with frames and deciding picture digest in assertions[].observed)",
    async (muxId) => {
      // 1) Finished YES (mux forwards CSI 8 m -> WezTerm hides text)
      const yesBatch = await runHiddenBatch({
        subjectId: muxId,
        outerTerminal: "wezterm",
        hiddenWorks: true,
        decrqssReply: muxId === "herdr" ? "\x1bP1$r0;8m\x1b\\\x1b[?62;22c" : "\x1b[?62;22c",
        outerImageControl: VALID_CONTROL,
        outerVersion: WEZTERM_VERSION,
        outerConfigSha256: WEZTERM_CONFIG_HASH,
      })
      const yesRes = yesBatch.results.find((entry) => entry.featureId === "sgr.hidden")
      expect(yesRes?.status, yesRes?.reason).toBe("supported")
      const parsedYes = parseBatchObservation(yesBatch, "sgr.hidden")
      expect(parsedYes.outcome).toBe("supported")
      expect(parsedYes.frames && parsedYes.frames.length).toBeGreaterThanOrEqual(2)
      const yesAssertion = yesBatch.assertions.find((a) => a.featureId === "sgr.hidden" && a.kind === "positive")
      expect(yesAssertion?.observed).toMatch(/sha256:[0-9a-f]{64}/)

      // 2) Finished NO (mux drops CSI 8 m -> text stays visible; stored direct WezTerm control run lifts demotion)
      const noBatch = await runHiddenBatch({
        subjectId: muxId,
        outerTerminal: "wezterm",
        hiddenWorks: false,
        outerImageControl: VALID_CONTROL,
        outerVersion: WEZTERM_VERSION,
        outerConfigSha256: WEZTERM_CONFIG_HASH,
      })
      const noRes = noBatch.results.find((entry) => entry.featureId === "sgr.hidden")
      expect(noRes?.status, noRes?.reason).toBe("unsupported")
      expect(noRes?.reason).toContain(CONTROL_RUN_ID)
      expect(noRes?.reason).toContain(WEZTERM_VERSION)
      expect(noRes?.reason).toContain(WEZTERM_CONFIG_HASH.slice(0, 12))
      const parsedNo = parseBatchObservation(noBatch, "sgr.hidden")
      expect(parsedNo.outcome).toBe("unsupported")
      expect(parsedNo.frames && parsedNo.frames.length).toBeGreaterThanOrEqual(2)
      const noAssertion = noBatch.assertions.find((a) => a.featureId === "sgr.hidden" && a.kind === "negative")
      expect(noAssertion?.observed).toMatch(/sha256:[0-9a-f]{64}/)
    },
  )

  test("Piece 131 (d): Herdr DECRQSS 0;8 with visible pixels grades Unsupported ONLY with verified WezTerm control + focus key; without control or focus stays probe-conflict", async () => {
    // Verified WezTerm control proving sgr.hidden + focus key arrives -> two equal pictures decide Unsupported against DECRQSS 0;8
    const decidedBatch = await runHiddenBatch({
      subjectId: "herdr",
      outerTerminal: "wezterm",
      hiddenWorks: false,
      decrqssReply: "\x1bP1$r0;8m\x1b\\\x1b[?62;22c",
      outerImageControl: VALID_CONTROL,
      outerVersion: WEZTERM_VERSION,
      outerConfigSha256: WEZTERM_CONFIG_HASH,
      keyArrives: true,
    })
    const decided = decidedBatch.results.find((entry) => entry.featureId === "sgr.hidden")
    expect(decided?.status, decided?.reason).toBe("unsupported")
    expect(decided?.reason).toContain(CONTROL_RUN_ID)
    expect(decided?.reason).toContain("0;8")
    expect(decided?.reason).toContain("a key reached the window")
    const parsedDecided = parseBatchObservation(decidedBatch, "sgr.hidden")
    expect(parsedDecided.outcome).toBe("unsupported")
    expect(parsedDecided.frames && parsedDecided.frames.length).toBeGreaterThanOrEqual(2)

    // Without WezTerm control -> stays probe-conflict (open)
    const noControl = await runHiddenBatch({
      subjectId: "herdr",
      outerTerminal: "wezterm",
      hiddenWorks: false,
      decrqssReply: "\x1bP1$r0;8m\x1b\\\x1b[?62;22c",
      outerVersion: WEZTERM_VERSION,
      outerConfigSha256: WEZTERM_CONFIG_HASH,
      keyArrives: true,
    })
    expect(noControl.results.find((entry) => entry.featureId === "sgr.hidden")?.status).toBe("probe-conflict")

    // With non-WezTerm outer terminal (Kitty) -> stays probe-conflict (open)
    const kittyOuter = await runHiddenBatch({
      subjectId: "herdr",
      outerTerminal: "kitty",
      hiddenWorks: false,
      decrqssReply: "\x1bP1$r0;8m\x1b\\\x1b[?62;22c",
      outerImageControl: VALID_CONTROL,
      outerVersion: WEZTERM_VERSION,
      outerConfigSha256: WEZTERM_CONFIG_HASH,
      keyArrives: true,
    })
    expect(kittyOuter.results.find((entry) => entry.featureId === "sgr.hidden")?.status).toBe("probe-conflict")

    // With control that proved images only (not sgr.hidden) -> stays probe-conflict (open)
    const imagesOnly = await runHiddenBatch({
      subjectId: "herdr",
      outerTerminal: "wezterm",
      hiddenWorks: false,
      decrqssReply: "\x1bP1$r0;8m\x1b\\\x1b[?62;22c",
      outerImageControl: { ...VALID_CONTROL, supportedFeatures: ["extensions.iterm2-images", "extensions.sixel"] },
      outerVersion: WEZTERM_VERSION,
      outerConfigSha256: WEZTERM_CONFIG_HASH,
      keyArrives: true,
    })
    expect(imagesOnly.results.find((entry) => entry.featureId === "sgr.hidden")?.status).toBe("probe-conflict")

    // With valid WezTerm control, but no focus key (no input injector or key does not arrive) -> stays probe-conflict (open)
    const noKey = await runHiddenBatch({
      subjectId: "herdr",
      outerTerminal: "wezterm",
      hiddenWorks: false,
      decrqssReply: "\x1bP1$r0;8m\x1b\\\x1b[?62;22c",
      outerImageControl: VALID_CONTROL,
      outerVersion: WEZTERM_VERSION,
      outerConfigSha256: WEZTERM_CONFIG_HASH,
    })
    expect(noKey.results.find((entry) => entry.featureId === "sgr.hidden")?.status).toBe("probe-conflict")
  })

  test("safeguard mutations: ANY missing/mismatched control condition keeps mux sgr.hidden negative demoted to probe-todo", async () => {
    // M1: non-WezTerm outer terminal (Kitty) -> stays probe-todo even with valid control object
    const m1 = await runHiddenBatch({
      subjectId: "zellij",
      outerTerminal: "kitty",
      hiddenWorks: false,
      outerImageControl: VALID_CONTROL,
      outerVersion: WEZTERM_VERSION,
      outerConfigSha256: WEZTERM_CONFIG_HASH,
    })
    expect(m1.results.find((r) => r.featureId === "sgr.hidden")?.status).toBe("probe-todo")

    // M2: outer "wezterm" alone without a stored control run -> stays probe-todo
    const m2 = await runHiddenBatch({
      subjectId: "zellij",
      outerTerminal: "wezterm",
      hiddenWorks: false,
      outerVersion: WEZTERM_VERSION,
      outerConfigSha256: WEZTERM_CONFIG_HASH,
    })
    expect(m2.results.find((r) => r.featureId === "sgr.hidden")?.status).toBe("probe-todo")

    // M3: WezTerm version mismatch -> stays probe-todo
    const m3 = await runHiddenBatch({
      subjectId: "herdr",
      outerTerminal: "wezterm",
      hiddenWorks: false,
      outerImageControl: VALID_CONTROL,
      outerVersion: "0-unstable-2025-01-01",
      outerConfigSha256: WEZTERM_CONFIG_HASH,
    })
    expect(m3.results.find((r) => r.featureId === "sgr.hidden")?.status).toBe("probe-todo")

    // M4: start-settings config sha256 mismatch -> stays probe-todo
    const m4 = await runHiddenBatch({
      subjectId: "herdr",
      outerTerminal: "wezterm",
      hiddenWorks: false,
      outerImageControl: VALID_CONTROL,
      outerVersion: WEZTERM_VERSION,
      outerConfigSha256: createHash("sha256").update("return { font_size = 14 }\n").digest("hex"),
    })
    expect(m4.results.find((r) => r.featureId === "sgr.hidden")?.status).toBe("probe-todo")

    // M5: control run proved images ONLY, not sgr.hidden -> stays probe-todo
    const m5 = await runHiddenBatch({
      subjectId: "zellij",
      outerTerminal: "wezterm",
      hiddenWorks: false,
      outerImageControl: {
        ...VALID_CONTROL,
        supportedFeatures: ["extensions.iterm2-images", "extensions.sixel"],
      },
      outerVersion: WEZTERM_VERSION,
      outerConfigSha256: WEZTERM_CONFIG_HASH,
    })
    expect(m5.results.find((r) => r.featureId === "sgr.hidden")?.status).toBe("probe-todo")
  })

  test("extract_outer_image_control_record extracts sgr.hidden from a direct WezTerm run and refuses unsupported/missing controls", async () => {
    const dir = mkdtempSync(join(tmpdir(), "terminfo-wezterm-hidden-ctrl-"))
    const launchEvidence = "return { enable_kitty_keyboard = true }\n"
    const expectedSha = createHash("sha256").update(launchEvidence).digest("hex")
    const extractFrom = (name: string, payload: unknown): string => {
      const inPath = join(dir, `${name}.run.json`)
      const outPath = join(dir, `${name}.control.json`)
      writeFileSync(inPath, JSON.stringify(payload), "utf8")
      const res = spawnSync(
        "bash",
        ["-c", 'source "$1"; extract_outer_image_control_record "$2" "$3"', "_", launcherScript, inPath, outPath],
        { encoding: "utf8" },
      )
      expect(res.status, res.stderr).toBe(0)
      return outPath
    }
    try {
      // Direct WezTerm run proving sgr.hidden alone (like 30f926e9) -> extracts sgr.hidden and lifts demotion end-to-end
      const hiddenOnlyOut = extractFrom("hidden-only", {
        runId: CONTROL_RUN_ID,
        subject: { kind: "term", id: "wezterm", version: WEZTERM_VERSION, outerTerminal: null, mux: null },
        nonDefaultSetting: { setting: "enable_kitty_keyboard", value: "true", launchEvidence },
        results: [{ featureId: "sgr.hidden", status: "supported" }],
        rawReplies: {},
      })
      expect(readOuterImageControlRecord(hiddenOnlyOut)).toEqual({
        terminalId: "wezterm",
        controlRunId: CONTROL_RUN_ID,
        version: WEZTERM_VERSION,
        configSha256: expectedSha,
        supportedFeatures: ["sgr.hidden"],
      })

      const lifted = await runHiddenBatch({
        subjectId: "zellij",
        outerTerminal: "wezterm",
        hiddenWorks: false,
        outerImageControlRecordPath: hiddenOnlyOut,
        outerVersion: WEZTERM_VERSION,
        outerConfigSha256: expectedSha,
      })
      expect(
        lifted.results.find((r) => r.featureId === "sgr.hidden")?.status,
        lifted.results.find((r) => r.featureId === "sgr.hidden")?.reason,
      ).toBe("unsupported")
      expect(parseBatchObservation(lifted, "sgr.hidden").outcome).toBe("unsupported")

      // Direct WezTerm run where sgr.hidden is unsupported -> rejected -> demotion stays
      const hiddenUnsupportedOut = extractFrom("hidden-unsupported", {
        runId: "wezterm-hidden-no",
        subject: { kind: "term", id: "wezterm", version: WEZTERM_VERSION, outerTerminal: null, mux: null },
        nonDefaultSetting: { setting: "enable_kitty_keyboard", value: "true", launchEvidence },
        results: [{ featureId: "sgr.hidden", status: "unsupported" }],
        rawReplies: {},
      })
      expect(readOuterImageControlRecord(hiddenUnsupportedOut)).toBeUndefined()
      const stayed = await runHiddenBatch({
        subjectId: "zellij",
        outerTerminal: "wezterm",
        hiddenWorks: false,
        outerImageControlRecordPath: hiddenUnsupportedOut,
        outerVersion: WEZTERM_VERSION,
        outerConfigSha256: expectedSha,
      })
      expect(stayed.results.find((r) => r.featureId === "sgr.hidden")?.status).toBe("probe-todo")
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
