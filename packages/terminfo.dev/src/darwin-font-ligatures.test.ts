/**
 * @failure Hosted macOS `extensions.font-ligatures` decides No without proving JetBrains Mono is actually
 *   rendered (vs Menlo/SF Mono/Monaco/Hack) and shapes ligatures in CoreText, or blocks a Yes on the font-in-use
 *   check, or runs on a kept machine (#34529).
 * @level l1
 * @consumer Real `runProbeBatch` caller -> `extensions.font-ligatures` -> `createDarwinFontLigatureVerifier`.
 * @testonly none
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { PassThrough } from "node:stream"
import { afterEach, describe, expect, test, vi } from "vitest"
import {
  compareFontFingerprint,
  createDarwinFontLigatureVerifier,
  inkMaskFromString,
  MACOS_LIGATURE_FONT,
  MAX_SAME_FONT_DISTANCE,
  MIN_FONT_MARGIN,
  sliceCellInkMasks,
  type CoreTextFontControl,
} from "./darwin-font-ligatures.ts"
import * as terminalOwnership from "./owned-terminal.ts"
import { runProbeBatch } from "./probes/unified.ts"

// Real 5-glyph ink masks extracted from stored Mac PNGs of apps in their usual fonts (0, 1, a, B, 3):
// runs 52910732761 (cmux SF Mono 8x17), 52910686251 (Warp Hack 8x16),
// 52909566282 (VS Code Menlo 7x14), 52909519192 (Cursor Menlo 7x14).
const STORED_MAC_MASKS = {
  "SF Mono": {
    w: 8,
    h: 17,
    cells: [
      "0000000000000000000000000011110001100110010000100100001001011010010000100100001001000010011001100011110000000000000000000000000000000000",
      "0000000000000000000000000001100001101000000010000000100000001000000010000000100000001000000010000111111000000000000000000000000000000000",
      "0000000000000000000000000000000000000000001111000010010000000110001111100110011001000110011001100011111000000000000000000000000000000000",
      "0000000000000000000000000111110001000110010000100100010001111100011001000100001001000010010001100111110000000000000000000000000000000000",
      "0000000000000000000000000111110000000100000010000001100000011100000001000000001001000110011001000011110000000000000000000000000000000000",
    ],
  },
  Hack: {
    w: 8,
    h: 16,
    cells: [
      "00000000000000000011110001111110011001100101111001011110010111100101111001100110011111100011110000000000000000000000000000000000",
      "00000000000000000001100000111000011110000011100000011000000110000001100000011000000111000011111000000000000000000000000000000000",
      "00000000000000000000000000000000001110000111111000000110001111100111011001000110011011100111111000000000000000000000000000000000",
      "00000000000000000111110001111110011001100110011001111100011011100110011001100110011011100111110000000000000000000000000000000000",
      "00000000000000000111110001111110000001100000011000111100000111100000011000000110010011100111110000000000000000000000000000000000",
    ],
  },
  Menlo: {
    w: 7,
    h: 14,
    cells: [
      "00000000000000001110001101100100110010111101010110111011011001001101100011100000000000000000000000",
      "00000000000000001110001111000001100000110000011000001100000110000011000111111000000000000000000000",
      "00000000000000000000000000000111100010011000001100111110010001001001100111110000000000000000000000",
      "00000000000000011111001001100100011011111001111100100011010001101001100111110000000000000000000000",
      "00000000000000011110000001100000010000111000111100000110000001101001100111110000000000000000000000",
    ],
  },
  cursorMenlo: {
    w: 7,
    h: 14,
    cells: [
      "00000000000000001110001101100100110010011001010100110010011001001100100011100000000000000000000000",
      "00000000000000001110001111000001100000110000011000001100000110000011000011110000000000000000000000",
      "00000000000000000000000000000111100000001000000100111110010001001001100111110000000000000000000000",
      "00000000000000011110001000100100010011111001111100100010010001101000100111100000000000000000000000",
      "00000000000000011110000001100000010000011000111000000010000001000001100111100000000000000000000000",
    ],
  },
} as const

afterEach(() => {
  vi.restoreAllMocks()
})

/** Render an array of 0/1 mask strings into an RGBA strip (with optional 1px shift and dark/light colors). */
function masksToRgbaStrip(
  cells: readonly string[],
  cw: number,
  ch: number,
  options: { dx?: number; dy?: number; fg?: [number, number, number]; bg?: [number, number, number] } = {},
): Uint8Array {
  const fg = options.fg ?? [240, 240, 240]
  const bg = options.bg ?? [24, 24, 28]
  const dx = options.dx ?? 0
  const dy = options.dy ?? 0
  const stripW = cw * cells.length
  const out = new Uint8Array(stripW * ch * 4)
  for (let i = 0; i < stripW * ch; i++) {
    out[i * 4] = bg[0]
    out[i * 4 + 1] = bg[1]
    out[i * 4 + 2] = bg[2]
    out[i * 4 + 3] = 255
  }
  for (let c = 0; c < cells.length; c++) {
    const bits = cells[c]!
    for (let y = 0; y < ch; y++) {
      for (let x = 0; x < cw; x++) {
        if (bits[y * cw + x] === "1") {
          const tx = x + dx
          const ty = y + dy
          if (tx >= 0 && tx < cw && ty >= 0 && ty < ch) {
            const o = (ty * stripW + c * cw + tx) * 4
            out[o] = fg[0]
            out[o + 1] = fg[1]
            out[o + 2] = fg[2]
            out[o + 3] = 255
          }
        }
      }
    }
  }
  return out
}

function makePatternCells(pattern: "jetbrains" | "menlo" | "sfmono" | "monaco" | "hack", w = 8, h = 16): string[] {
  const rows = (lines: string[]) => {
    const grid = Array.from({ length: h }, (_, y) => (lines[y] ?? "").padEnd(w, "0").slice(0, w))
    return grid.join("")
  }
  if (pattern === "jetbrains") {
    return [
      rows([
        "00000000",
        "00000000",
        "01111110",
        "01000010",
        "01000010",
        "01011010",
        "01011010",
        "01000010",
        "01000010",
        "01111110",
      ]),
      rows([
        "00000000",
        "00000000",
        "00111110",
        "01000010",
        "01000010",
        "00111110",
        "00000010",
        "00000010",
        "01111100",
        "00000000",
      ]),
      rows([
        "00000000",
        "00000000",
        "01111100",
        "01000100",
        "01000100",
        "01000100",
        "01010100",
        "01111100",
        "00001100",
        "00000110",
      ]),
      rows([
        "00000000",
        "00000000",
        "00111000",
        "01101000",
        "00001000",
        "00001000",
        "00001000",
        "00001000",
        "00001000",
        "01111110",
      ]),
      rows([
        "00000000",
        "00000000",
        "00111000",
        "01000100",
        "00110000",
        "01001000",
        "01000110",
        "01001000",
        "00110110",
        "00000000",
      ]),
    ]
  }
  if (pattern === "menlo") {
    return [
      rows(["00000000", "00000000", "00111100", "01001110", "01010010", "01100010", "01000010", "00111100"]),
      rows([
        "00000000",
        "00000000",
        "01111100",
        "01000100",
        "01111100",
        "01000000",
        "01111100",
        "01000100",
        "01111100",
      ]),
      rows(["00000000", "00000000", "00111000", "01000100", "01000100", "00111000", "00011100", "00000100"]),
      rows(["00000000", "00000000", "00010000", "00110000", "01010000", "00010000", "00010000", "00010000"]),
      rows(["00000000", "00000000", "01100000", "01010000", "00100000", "01010100", "01001000", "00110100"]),
    ]
  }
  if (pattern === "sfmono") {
    return [
      rows(["00000000", "00000000", "00111000", "01000100", "01000100", "01000100", "01000100", "00111000"]),
      rows(["00000000", "00000000", "00111100", "01000100", "00111100", "00000100", "00000100", "01111000"]),
      rows(["00000000", "00000000", "00111000", "01000100", "01000100", "01000100", "00111000", "00001110"]),
      rows(["00000000", "00000000", "00011000", "00001000", "00001000", "00001000", "00001000", "00111100"]),
      rows(["00000000", "00000000", "00110000", "01001000", "01001000", "00110010", "01001100", "00110010"]),
    ]
  }
  if (pattern === "monaco") {
    return [
      rows(["00000000", "00000000", "00111000", "01001100", "01010100", "01100100", "00111000", "00000000"]),
      rows(["00000000", "00000000", "00011100", "00100100", "00011100", "00000100", "00111000", "00000000"]),
      rows(["00000000", "00000000", "00111000", "01000100", "01000100", "00111000", "00001000", "00000000"]),
      rows(["00000000", "00000000", "00110000", "00010000", "00010000", "00010000", "01111100", "00000000"]),
      rows(["00000000", "00000000", "00110000", "01010000", "00100000", "01010000", "00111000", "00000000"]),
    ]
  }
  return [
    rows(["00000000", "00000000", "01111100", "01100110", "01011010", "01100110", "01111100", "00000000"]),
    rows(["00000000", "00000000", "00111100", "01100110", "00111110", "00000110", "01111100", "00000000"]),
    rows(["00000000", "00000000", "01111000", "01101100", "01101100", "01111000", "00011100", "00000000"]),
    rows(["00000000", "00000000", "00111000", "01111000", "00011000", "00011000", "01111110", "00000000"]),
    rows(["00000000", "00000000", "00111000", "01101100", "00110000", "01101100", "00111110", "00000000"]),
  ]
}

describe("macOS font-in-use ±1px shape matcher calibrated on stored Mac PNGs (#34529)", () => {
  test("stored Mac app in its usual font names that usual font and never qualifies as JetBrains Mono", () => {
    const templates = {
      "JetBrains Mono": makePatternCells("jetbrains").map((b) => inkMaskFromString(b, 8, 16)),
      Menlo: STORED_MAC_MASKS.Menlo.cells.map((b) => inkMaskFromString(b, 7, 14)),
      "SF Mono": STORED_MAC_MASKS["SF Mono"].cells.map((b) => inkMaskFromString(b, 8, 17)),
      Hack: STORED_MAC_MASKS.Hack.cells.map((b) => inkMaskFromString(b, 8, 16)),
    }
    const cursorCells = STORED_MAC_MASKS.cursorMenlo.cells.map((b) => inkMaskFromString(b, 7, 14))
    const cursorVerdict = compareFontFingerprint(cursorCells, templates, {
      requiredUsualFonts: ["Menlo", "SF Mono", "Hack"],
    })
    expect(cursorVerdict.closestFont).toBe("Menlo")
    expect(cursorVerdict.distances.Menlo).toBeLessThan(MAX_SAME_FONT_DISTANCE)
    expect(cursorVerdict.distances["SF Mono"]! - cursorVerdict.distances.Menlo!).toBeGreaterThan(MIN_FONT_MARGIN)
    expect(cursorVerdict.distances.Hack! - cursorVerdict.distances.Menlo!).toBeGreaterThan(MIN_FONT_MARGIN)
    expect(cursorVerdict.qualified).toBe(false)
    expect(Object.keys(cursorVerdict.distances)).toEqual(["JetBrains Mono", "Menlo", "SF Mono", "Hack"])

    const warpCells = STORED_MAC_MASKS.Hack.cells.map((b) => inkMaskFromString(b, 8, 16))
    const warpVerdict = compareFontFingerprint(warpCells, templates, {
      requiredUsualFonts: ["Menlo", "SF Mono", "Hack"],
    })
    expect(warpVerdict.closestFont).toBe("Hack")
    expect(warpVerdict.qualified).toBe(false)

    const cmuxCells = STORED_MAC_MASKS["SF Mono"].cells.map((b) => inkMaskFromString(b, 8, 17))
    const cmuxVerdict = compareFontFingerprint(cmuxCells, templates, {
      requiredUsualFonts: ["Menlo", "SF Mono", "Hack"],
    })
    expect(cmuxVerdict.closestFont).toBe("SF Mono")
    expect(cmuxVerdict.qualified).toBe(false)
  })

  test("qualifies JetBrains Mono across ±1px shift and inverted theme polarity, and leaves unclear matches open", () => {
    const jb = makePatternCells("jetbrains")
    const templates = {
      "JetBrains Mono": jb.map((b) => inkMaskFromString(b, 8, 16)),
      Menlo: makePatternCells("menlo").map((b) => inkMaskFromString(b, 8, 16)),
      "SF Mono": makePatternCells("sfmono").map((b) => inkMaskFromString(b, 8, 16)),
      Monaco: makePatternCells("monaco").map((b) => inkMaskFromString(b, 8, 16)),
      Hack: makePatternCells("hack").map((b) => inkMaskFromString(b, 8, 16)),
    }
    // Light-on-dark with +1px x, -1px y shift -> still clearly JetBrains Mono.
    const shiftedRgba = masksToRgbaStrip(jb, 8, 16, { dx: 1, dy: -1, fg: [20, 20, 20], bg: [254, 255, 255] })
    const appCells = sliceCellInkMasks(shiftedRgba, 40, 8, 16, 5)
    const verdict = compareFontFingerprint(appCells, templates, {
      requiredUsualFonts: ["Menlo", "SF Mono", "Monaco", "Hack"],
    })
    expect(verdict.qualified).toBe(true)
    expect(verdict.closestFont).toBe("JetBrains Mono")
    expect(verdict.distances["JetBrains Mono"]).toBe(0)
    expect(verdict.margin).toBeGreaterThanOrEqual(MIN_FONT_MARGIN)

    // Unclear: when a usual font is tied with JetBrains Mono, margin is 0 -> stays open.
    const tied = compareFontFingerprint(
      appCells,
      { ...templates, Menlo: templates["JetBrains Mono"] },
      {
        requiredUsualFonts: ["Menlo", "SF Mono", "Monaco", "Hack"],
      },
    )
    expect(tied.qualified).toBe(false)
    expect(tied.reason).toContain("not clearly closer")
  })

  test("createDarwinFontLigatureVerifier refuses outside disposable GitHub-hosted macOS runners", () => {
    const validSha = "a".repeat(64)
    expect(
      createDarwinFontLigatureVerifier({
        helperPath: "/fixture/darwin-input-helper",
        ttfPath: "/fixture/JetBrainsMono-Regular.ttf",
        expectedSha256: validSha,
        appId: "com.microsoft.VSCode",
        platform: "darwin",
        env: {},
      }).status,
    ).toBe("refused")
    expect(
      createDarwinFontLigatureVerifier({
        helperPath: "/fixture/darwin-input-helper",
        ttfPath: "/fixture/JetBrainsMono-Regular.ttf",
        expectedSha256: validSha,
        appId: "com.microsoft.VSCode",
        platform: "linux",
        env: { GITHUB_ACTIONS: "true", RUNNER_ENVIRONMENT: "github-hosted" },
      }).status,
    ).toBe("refused")
    expect(
      createDarwinFontLigatureVerifier({
        helperPath: "/fixture/darwin-input-helper",
        ttfPath: "/fixture/JetBrainsMono-Regular.ttf",
        expectedSha256: "not-a-sha",
        appId: "com.microsoft.VSCode",
        platform: "darwin",
        env: { GITHUB_ACTIONS: "true", RUNNER_ENVIRONMENT: "github-hosted" },
      }).status,
    ).toBe("refused")
  })
})

function hostedMacReceipt(runId: string) {
  return {
    schemaVersion: 1,
    kind: "github-hosted-runner",
    runId,
    collectedAt: "2026-12-31T06:10:00.000Z",
    job: {
      repository: "beorn/terminfo.dev",
      workflow: "macos-measurement",
      workflowRef: "beorn/terminfo.dev/.github/workflows/macos-measurement.yml@refs/heads/task/34529-piece16",
      githubRunId: "52920000001",
      githubRunAttempt: "1",
      job: "measure-macos",
      jobId: "163766901999",
    },
    runner: {
      environment: "github-hosted",
      name: "GitHub Actions 1000059999",
      os: "macOS",
      arch: "ARM64",
      imageOS: "macos26",
      imageVersion: "20261215.0569.1",
      trackingId: "github_piece16",
    },
    vm: {
      identityAtJobStart: {
        machineIdSha256: "b".repeat(64),
        productUuidSha256: "c".repeat(64),
        bootIdSha256: "d".repeat(64),
      },
      identityAtCollection: {
        machineIdSha256: "b".repeat(64),
        productUuidSha256: "c".repeat(64),
        bootIdSha256: "d".repeat(64),
      },
    },
  }
}

async function runLigatureBatch(scenario: {
  readonly appId: string
  readonly shapesLigatures: boolean
  readonly renderedFont: "jetbrains" | "menlo"
  readonly coreTextProvesLigatures?: boolean
  readonly hackFile?: {
    readonly path: string
    readonly sha256: string
    readonly reportedSource?: "supplied file" | "installed"
  }
}) {
  vi.spyOn(terminalOwnership, "ownedTerminalVerifiedFor").mockReturnValue(true)
  const receiptDir = mkdtempSync(join(tmpdir(), "terminfo-darwin-ligature-"))
  const receiptPath = join(receiptDir, "host-measured.json")
  const captureRunId = "7e82767142c572f825eee47ccad3892c"
  writeFileSync(receiptPath, JSON.stringify(hostedMacReceipt(captureRunId)), "utf8")
  const prevReceipt = process.env.TERMINFO_DISPOSABLE_RECEIPT
  process.env.TERMINFO_DISPOSABLE_RECEIPT = receiptPath

  const ttfSha = "e".repeat(64)
  const coreTextCalls: string[][] = []
  const hackSource = scenario.hackFile
    ? scenario.hackFile.reportedSource === "installed"
      ? ({ source: "installed" } as const)
      : ({ source: "supplied file", sha256: scenario.hackFile.sha256 } as const)
    : ({ source: "installed" } as const)
  const coreTextPayload: CoreTextFontControl = {
    ttfPath: "/Users/runner/Library/Fonts/JetBrainsMono-Regular.ttf",
    sha256: ttfSha,
    family: MACOS_LIGATURE_FONT.family,
    postScriptName: MACOS_LIGATURE_FONT.postScriptName,
    sample: "!= -> => <= ==",
    cellWidth: 8,
    cellHeight: 16,
    pointSize: 13.33,
    ligaturesProven: scenario.coreTextProvesLigatures ?? true,
    glyphsOn: [101, 202, 303],
    glyphsOff: scenario.coreTextProvesLigatures === false ? [101, 202, 303] : [11, 12, 13, 14, 15],
    bitmapShaOn: "1".repeat(64),
    bitmapShaOff: scenario.coreTextProvesLigatures === false ? "1".repeat(64) : "2".repeat(64),
    fingerprint: "0gQ1&",
    templates: {
      "JetBrains Mono": {
        postScriptName: "JetBrainsMono-Regular",
        familyName: "JetBrains Mono",
        pointSize: 13.33,
        source: "supplied file",
        sha256: ttfSha,
        cells: makePatternCells("jetbrains"),
      },
      Menlo: {
        postScriptName: "Menlo-Regular",
        familyName: "Menlo",
        pointSize: 13.33,
        source: "installed",
        cells: makePatternCells("menlo"),
      },
      "SF Mono": {
        postScriptName: "SFMono-Regular",
        familyName: "SF Mono",
        pointSize: 13.33,
        source: "installed",
        cells: makePatternCells("sfmono"),
      },
      Monaco: {
        postScriptName: "Monaco",
        familyName: "Monaco",
        pointSize: 13.33,
        source: "installed",
        cells: makePatternCells("monaco"),
      },
      Hack: {
        postScriptName: "Hack-Regular",
        familyName: "Hack",
        pointSize: 13.33,
        ...hackSource,
        cells: makePatternCells("hack"),
      },
    },
    missingCandidates: [],
  }
  const verifierResult = createDarwinFontLigatureVerifier({
    helperPath: "/fixture/darwin-input-helper",
    ttfPath: coreTextPayload.ttfPath,
    expectedSha256: ttfSha,
    appId: scenario.appId,
    ...(scenario.hackFile ? {} : { extraFontPaths: [] }),
    platform: "darwin",
    env: {
      GITHUB_ACTIONS: "true",
      RUNNER_ENVIRONMENT: "github-hosted",
      ...(scenario.hackFile
        ? { TERMINFO_HACK_FONT_TTF: scenario.hackFile.path, TERMINFO_HACK_FONT_SHA256: scenario.hackFile.sha256 }
        : {}),
    },
    run: async (_file, args) => {
      coreTextCalls.push([...args])
      return { stdout: JSON.stringify(coreTextPayload), stderr: "" }
    },
  })
  if (verifierResult.status !== "ready") throw new Error(verifierResult.reason)

  // Minimal screen model for the ligature probe's writes on row 1 and row 3.
  const screen = new Map<string, string>()
  let cursorRow = 1
  let cursorCol = 1
  const out = new PassThrough() as unknown as NodeJS.WriteStream
  const rawWrite = out.write.bind(out)
  out.write = ((chunk: string | Uint8Array, ...rest: unknown[]) => {
    const text = Buffer.from(chunk).toString("utf8")
    if (text.includes("\x1b[14t")) {
      queueMicrotask(() => process.stdin.emit("data", Buffer.from("\x1b[4;384;640t\x1b[?62;c")))
    } else if (text.includes("\x1b[16t")) {
      queueMicrotask(() => process.stdin.emit("data", Buffer.from("\x1b[6;16;8t\x1b[?62;c")))
    } else if (text.includes("\x1b[18t")) {
      queueMicrotask(() => process.stdin.emit("data", Buffer.from("\x1b[8;24;80t\x1b[?62;c")))
    } else if (text.includes("\x1b]50;?")) {
      queueMicrotask(() => process.stdin.emit("data", Buffer.from("\x1b[?62;c")))
    } else if (text === "\x1b[5n") {
      queueMicrotask(() => process.stdin.emit("data", Buffer.from("\x1b[0n")))
    }
    // Parse simple clear + CUP + printable runs.
    let i = 0
    while (i < text.length) {
      if (text.startsWith("\x1b[2J", i)) {
        screen.clear()
        i += 4
      } else if (text[i] === "\x1b" && text[i + 1] === "[") {
        const end = text.slice(i + 2).search(/[A-Za-z]/)
        if (end < 0) break
        const cmd = text[i + 2 + end]
        const params = text.slice(i + 2, i + 2 + end)
        if (cmd === "H") {
          const [r, c] = params.split(";").map((n) => (n ? Number(n) : 1))
          cursorRow = r || 1
          cursorCol = c || 1
        }
        i += 3 + end
      } else if (text[i] === "\x1b" && text[i + 1] === "]") {
        const bel = text.indexOf("\x07", i)
        i = bel >= 0 ? bel + 1 : text.length
      } else {
        screen.set(`${cursorRow}:${cursorCol}`, text[i]!)
        cursorCol += 1
        i += 1
      }
    }
    return (rawWrite as (...args: unknown[]) => boolean)(chunk, ...rest)
  }) as typeof out.write

  const ownedTerminal = {
    summary: JSON.stringify({ kind: "darwinHosted", app: scenario.appId }),
    geometrySource: "fixture" as const,
    geometryAtGrant: { status: "measured" as const, rows: 24, cols: 80 },
    readGeometry: async () => ({ status: "measured" as const, rows: 24, cols: 80 }),
  } as unknown as terminalOwnership.OwnedTerminal

  const fingerprintRgba = masksToRgbaStrip(makePatternCells(scenario.renderedFont), 8, 16)
  const retainedRegions = new Map<string, { width: number; height: number; rgba: Uint8Array }>()
  let captureSeq = 0

  const capture = async (checkpoint: {
    role: "control" | "target"
    label: string
    cells?: { top: number; left: number; bottom: number; right: number }
  }) => {
    const cells = checkpoint.cells ?? { top: 1, left: 1, bottom: 24, right: 80 }
    const chars: string[] = []
    for (let r = cells.top; r <= cells.bottom; r++) {
      for (let c = cells.left; c <= cells.right; c++) {
        const ch = screen.get(`${r}:${c}`) ?? " "
        // If shapesLigatures is true and this cell is part of contiguous "!= -> => <= ==" on row 3, alter its digest.
        const row3 = Array.from({ length: 14 }, (_, idx) => screen.get(`3:${3 + idx}`) ?? " ").join("")
        const shaped = scenario.shapesLigatures && r === 3 && row3 === "!= -> => <= ==" && ch !== " "
        chars.push(shaped ? `L(${ch})` : ch)
      }
    }
    const regionKey = chars.join("|")
    const ref = `sha256:${(++captureSeq).toString(16).padStart(64, "0")}`
    if (checkpoint.label.includes("0gQ1&")) {
      retainedRegions.set(ref, { width: 40, height: 16, rgba: fingerprintRgba })
    }
    const rect = {
      x: (cells.left - 1) * 8,
      y: (cells.top - 1) * 16,
      width: (cells.right - cells.left + 1) * 8,
      height: (cells.bottom - cells.top + 1) * 16,
    }
    return {
      frame: {
        kind: "pixels" as const,
        role: checkpoint.role,
        label: checkpoint.label,
        ref,
        sourceRef: ref,
        capturedAt: Date.now(),
        pixelsDigest: `sha256:whole-${captureSeq}`,
        regionDigest: `sha256:cell-${Buffer.from(regionKey).toString("hex")}`,
        regionRectangle: rect,
      },
      trace: { platform: "darwin", scale: 1 },
    }
  }

  try {
    const batch = await runProbeBatch({
      ids: ["extensions.font-ligatures"],
      captureRunId,
      out,
      subject: { kind: "term", id: scenario.appId, os: "macos", version: "fixture" },
      ownedTerminal,
      capture,
      captureKind: "pixels",
      darwinLigatureFont: {
        family: verifierResult.verifier.fontFamily,
        verify: async ({ ref, cellWidth, cellHeight }) => {
          const region = retainedRegions.get(ref)
          if (!region) throw new Error(`Missing retained RGBA for ${ref}`)
          return verifierResult.verifier.verify({
            rgba: region.rgba,
            stripWidth: region.width,
            cellWidth,
            cellHeight,
          })
        },
      },
    })
    return { batch, coreTextCalls }
  } finally {
    if (prevReceipt === undefined) delete process.env.TERMINFO_DISPOSABLE_RECEIPT
    else process.env.TERMINFO_DISPOSABLE_RECEIPT = prevReceipt
    rmSync(receiptDir, { recursive: true, force: true })
  }
}

describe("extensions.font-ligatures through real runProbeBatch on hosted macOS (#34529)", () => {
  test("Condition 2: Yes stands on the pair alone without calling verifyLigatureFont, and still records the font", async () => {
    const { batch, coreTextCalls } = await runLigatureBatch({
      appId: "com.microsoft.VSCode",
      shapesLigatures: true,
      renderedFont: "menlo",
    })
    const row = batch.results.find((r) => r.featureId === "extensions.font-ligatures")
    expect(row?.status).toBe("supported")
    expect(coreTextCalls).toHaveLength(0)
    const cb = JSON.parse(batch.rawReplies["extensions.font-ligatures.callbackResponse"] ?? "{}")
    expect(cb.configuredLigatureFont).toBe("JetBrains Mono")
  }, 25_000)

  test("Condition 1 & 2: No requires CoreText ligatures + 0gQ1& clearly closer to JetBrains Mono than every usual font", async () => {
    const { batch, coreTextCalls } = await runLigatureBatch({
      appId: "com.microsoft.VSCode",
      shapesLigatures: false,
      renderedFont: "jetbrains",
    })
    const row = batch.results.find((r) => r.featureId === "extensions.font-ligatures")
    expect(row?.status).toBe("unsupported")
    expect(coreTextCalls).toHaveLength(1)
    const proof = JSON.parse(batch.rawReplies["collector.darwinFontProof"] ?? "{}")
    expect(proof.coreText.ligaturesProven).toBe(true)
    expect(proof.shapeMatch.qualified).toBe(true)
    expect(proof.shapeMatch.closestFont).toBe("JetBrains Mono")
    expect(Object.keys(proof.shapeMatch.distances)).toEqual(["JetBrains Mono", "Menlo", "SF Mono", "Monaco", "Hack"])
    const cb = JSON.parse(batch.rawReplies["extensions.font-ligatures.callbackResponse"] ?? "{}")
    expect(cb.configuredLigatureFont).toBe("JetBrains Mono")
    expect(cb.qualifiedLigatureFont).toContain("JetBrains Mono")
  }, 25_000)

  test("Condition 1: when the app ignores JetBrains Mono and renders its usual font (Menlo), row stays open", async () => {
    const { batch, coreTextCalls } = await runLigatureBatch({
      appId: "cursor",
      shapesLigatures: false,
      renderedFont: "menlo",
    })
    const row = batch.results.find((r) => r.featureId === "extensions.font-ligatures")
    expect(row?.status).toBe("probe-todo")
    expect(row?.reason).toContain("Menlo")
    expect(coreTextCalls).toHaveLength(1)
    const proof = JSON.parse(batch.rawReplies["collector.darwinFontProof"] ?? "{}")
    expect(proof.shapeMatch.qualified).toBe(false)
    expect(proof.shapeMatch.closestFont).toBe("Menlo")
    expect(Object.keys(proof.shapeMatch.distances)).toEqual(["JetBrains Mono", "Menlo", "SF Mono", "Monaco", "Hack"])
  }, 25_000)

  test("CoreText failing to shape ligatures leaves the row open", async () => {
    const { batch } = await runLigatureBatch({
      appId: "terminal-app",
      shapesLigatures: false,
      renderedFont: "jetbrains",
      coreTextProvesLigatures: false,
    })
    const row = batch.results.find((r) => r.featureId === "extensions.font-ligatures")
    expect(row?.status).toBe("probe-todo")
    expect(row?.reason).toContain("CoreText did not shape")
  }, 25_000)

  test("Piece 31: scores thin and smoothed equally for every font, records both + winner, and passes TERMINFO_HACK_FONT_TTF only for Warp", async () => {
    const tempDir = mkdtempSync(join(tmpdir(), "piece31-hack-ref-"))
    const hackFile = join(tempDir, "Hack-Regular.ttf")
    writeFileSync(hackFile, "fixture-hack-ttf")
    const jbThin = makePatternCells("menlo")
    const jbSmoothed = makePatternCells("jetbrains")
    const menloThin = makePatternCells("sfmono")
    const menloSmoothed = makePatternCells("menlo")
    const sfThin = makePatternCells("monaco")
    const sfSmoothed = makePatternCells("sfmono")
    const monacoThin = makePatternCells("sfmono")
    const monacoSmoothed = makePatternCells("monaco")
    const hackThin = makePatternCells("sfmono")
    const hackSmoothed = makePatternCells("hack")
    const helperJson = JSON.stringify({
      ttfPath: "/fixture/JetBrainsMono-Regular.ttf",
      sha256: "a".repeat(64),
      family: "JetBrains Mono",
      postScriptName: "JetBrainsMono-Regular",
      sample: "!= -> => <= ==",
      cellWidth: 8,
      cellHeight: 16,
      pointSize: 13.33,
      ligaturesProven: true,
      glyphsOn: [1, 2],
      glyphsOff: [1, 2, 3],
      bitmapShaOn: "on",
      bitmapShaOff: "off",
      fingerprint: "0gQ1&",
      templates: {
        "JetBrains Mono": {
          postScriptName: "JetBrainsMono-Regular",
          familyName: "JetBrains Mono",
          pointSize: 13.33,
          source: "supplied file",
          sha256: "a".repeat(64),
          cells: jbThin,
          smoothedCells: jbSmoothed,
        },
        Menlo: {
          postScriptName: "Menlo-Regular",
          familyName: "Menlo",
          pointSize: 13.33,
          source: "installed",
          cells: menloThin,
          smoothedCells: menloSmoothed,
        },
        "SF Mono": {
          postScriptName: "SFMono-Regular",
          familyName: "SF Mono",
          pointSize: 13.33,
          source: "installed",
          cells: sfThin,
          smoothedCells: sfSmoothed,
        },
        Monaco: {
          postScriptName: "Monaco",
          familyName: "Monaco",
          pointSize: 13.33,
          source: "installed",
          cells: monacoThin,
          smoothedCells: monacoSmoothed,
        },
        Hack: {
          postScriptName: "Hack-Regular",
          familyName: "Hack",
          pointSize: 13.33,
          source: "supplied file",
          sha256: "b".repeat(64),
          cells: hackThin,
          smoothedCells: hackSmoothed,
        },
      },
      missingCandidates: [],
    })
    try {
      const warpArgs: string[][] = []
      const warpVerifier = createDarwinFontLigatureVerifier({
        helperPath: "/fixture/helper",
        ttfPath: "/fixture/JetBrainsMono-Regular.ttf",
        expectedSha256: "a".repeat(64),
        appId: "warp",
        platform: "darwin",
        env: { GITHUB_ACTIONS: "true", RUNNER_ENVIRONMENT: "github-hosted", TERMINFO_HACK_FONT_TTF: hackFile },
        run: async (_file, args) => {
          warpArgs.push([...args])
          return { stdout: helperJson, stderr: "" }
        },
      })
      expect(warpVerifier.status).toBe("ready")
      if (warpVerifier.status !== "ready") throw new Error("expected ready")
      const jbResult = await warpVerifier.verifier.verify({
        rgba: masksToRgbaStrip(jbSmoothed, 8, 16),
        stripWidth: 40,
        cellWidth: 8,
        cellHeight: 16,
      })
      expect(warpArgs[0]).toEqual([
        "font-control",
        "/fixture/JetBrainsMono-Regular.ttf",
        "a".repeat(64),
        "8",
        "16",
        hackFile,
      ])
      expect(jbResult.qualified).toBe(true)
      expect(jbResult.proof.shapeMatch.closestFont).toBe("JetBrains Mono")
      expect(jbResult.proof.shapeMatch.variantDistances["JetBrains Mono"]).toMatchObject({
        smoothed: 0,
        winner: "smoothed",
      })
      expect(jbResult.proof.shapeMatch.variantDistances["JetBrains Mono"]!.thin).toBeGreaterThan(0.32)
      // Every font carries both thin and smoothed distances plus its winning variant.
      for (const name of ["JetBrains Mono", "Menlo", "SF Mono", "Monaco", "Hack"]) {
        expect(jbResult.proof.shapeMatch.variantDistances[name]).toEqual({
          thin: expect.any(Number),
          smoothed: expect.any(Number),
          winner: expect.stringMatching(/^(thin|smoothed)$/),
        })
      }
      // Warp rendering Hack still fails as JetBrains Mono with Hack closest.
      const hackResult = await warpVerifier.verifier.verify({
        rgba: masksToRgbaStrip(hackSmoothed, 8, 16),
        stripWidth: 40,
        cellWidth: 8,
        cellHeight: 16,
      })
      expect(hackResult.qualified).toBe(false)
      expect(hackResult.proof.shapeMatch.closestFont).toBe("Hack")
      expect(hackResult.proof.shapeMatch.variantDistances.Hack).toMatchObject({ smoothed: 0, winner: "smoothed" })

      // Non-Warp apps never pass TERMINFO_HACK_FONT_TTF to the helper.
      const vscodeArgs: string[][] = []
      const vscodeVerifier = createDarwinFontLigatureVerifier({
        helperPath: "/fixture/helper",
        ttfPath: "/fixture/JetBrainsMono-Regular.ttf",
        expectedSha256: "a".repeat(64),
        appId: "com.microsoft.VSCode",
        platform: "darwin",
        env: { GITHUB_ACTIONS: "true", RUNNER_ENVIRONMENT: "github-hosted", TERMINFO_HACK_FONT_TTF: hackFile },
        run: async (_file, args) => {
          vscodeArgs.push([...args])
          return { stdout: helperJson, stderr: "" }
        },
      })
      expect(vscodeVerifier.status).toBe("ready")
      if (vscodeVerifier.status !== "ready") throw new Error("expected ready")
      await vscodeVerifier.verifier.verify({
        rgba: masksToRgbaStrip(jbSmoothed, 8, 16),
        stripWidth: 40,
        cellWidth: 8,
        cellHeight: 16,
      })
      expect(vscodeArgs[0]).toEqual(["font-control", "/fixture/JetBrainsMono-Regular.ttf", "a".repeat(64), "8", "16"])
    } finally {
      rmSync(tempDir, { recursive: true, force: true })
    }
  })

  test("Piece 31b through real runProbeBatch: records supplied file + sha256 vs installed for every font and rejects installed Hack when a file was supplied", async () => {
    const tempDir = mkdtempSync(join(tmpdir(), "piece31b-real-caller-"))
    const hackPath = join(tempDir, "Hack-Regular.ttf")
    const hackSha = "15f55cc0c85a2988d2b4b3a8cdb5d77fdfbaf319e1bb5309d725db9818fb7125"
    writeFileSync(hackPath, "fixture-hack-ttf")
    try {
      const { batch, coreTextCalls } = await runLigatureBatch({
        appId: "warp",
        shapesLigatures: false,
        renderedFont: "jetbrains",
        hackFile: { path: hackPath, sha256: hackSha },
      })
      const row = batch.results.find((r) => r.featureId === "extensions.font-ligatures")
      expect(row?.status).toBe("unsupported")
      expect(coreTextCalls[0]).toContain(hackPath)
      const proof = JSON.parse(batch.rawReplies["collector.darwinFontProof"] ?? "{}")
      expect(proof.coreText.fontSources).toEqual({
        "JetBrains Mono": { source: "supplied file", sha256: "e".repeat(64) },
        Menlo: { source: "installed" },
        "SF Mono": { source: "installed" },
        Monaco: { source: "installed" },
        Hack: { source: "supplied file", sha256: hackSha },
      })

      // If the helper ever fell back to an installed Hack while a Hack file was supplied, the real caller must reject it.
      const rejected = await runLigatureBatch({
        appId: "warp",
        shapesLigatures: false,
        renderedFont: "jetbrains",
        hackFile: { path: hackPath, sha256: hackSha, reportedSource: "installed" },
      })
      const rejectedRow = rejected.batch.results.find((r) => r.featureId === "extensions.font-ligatures")
      expect(rejectedRow?.status).toBe("probe-invalid")
      expect(rejectedRow?.reason).toContain("must use supplied Hack file")
    } finally {
      rmSync(tempDir, { recursive: true, force: true })
    }
  }, 25_000)
})
