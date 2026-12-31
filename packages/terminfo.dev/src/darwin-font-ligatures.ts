/**
 * Hosted macOS font-in-use and CoreText ligature verification for `extensions.font-ligatures` (#34529).
 *
 * Calibrated directly against stored Mac screenshots of apps in their usual fonts:
 * - Same font across two apps (`vscode` Menlo run 52909566282 vs `cursor` Menlo run 52909519192): avg 0.157
 * - Different fonts (`warp` Hack run 52910686251 vs Menlo): avg 0.343
 * - Different fonts (`cmux` SF Mono run 52910732761 vs Hack / Menlo): avg 0.384 / 0.479
 */
import { execFile } from "node:child_process"
import { existsSync } from "node:fs"
import { promisify } from "node:util"
import { isHostedGitHubDarwin } from "./darwin-input.ts"

const execFileAsync = promisify(execFile)

export const MACOS_LIGATURE_FONT = {
  family: "JetBrains Mono",
  postScriptName: "JetBrainsMono-Regular",
  version: "2.304",
  license: "SIL OFL 1.1",
  zipUrl: "https://github.com/JetBrains/JetBrainsMono/releases/download/v2.304/JetBrainsMono-2.304.zip",
  zipSha256: "6f6376c6ed2960ea8a963cd7387ec9d76e3f629125bc33d1fdcd7eb7012f7bbf",
  ttfRelativePath: "fonts/ttf/JetBrainsMono-Regular.ttf",
  fingerprint: "0gQ1&",
} as const

/** Pinned reference Hack TTF handed only to the helper on Warp runs, never installed (#34529 piece 31). */
export const MACOS_HACK_REFERENCE_FONT = {
  family: "Hack",
  postScriptName: "Hack-Regular",
  version: "3.003",
  license: "MIT / Bitstream Vera",
  zipUrl: "https://github.com/source-foundry/Hack/releases/download/v3.003/Hack-v3.003-ttf.zip",
  zipSha256: "0c2604631b1f055041c68a0e09ae4801acab6c5072ba2db6a822f53c3f8290ac",
  ttfRelativePath: "ttf/Hack-Regular.ttf",
  ttfSha256: "15f55cc0c85a2988d2b4b3a8cdb5d77fdfbaf319e1bb5309d725db9818fb7125",
} as const

export const USUAL_MACOS_FONTS = ["Menlo", "SF Mono", "Monaco", "Hack"] as const

/** Calibrated from stored Mac PNGs: Menlo-vs-Menlo (0.157) vs Hack-vs-Menlo (0.343) and SFMono-vs-Hack (0.384). */
export const MAX_SAME_FONT_DISTANCE = 0.32
export const MIN_FONT_MARGIN = 0.08
export const INK_THRESHOLD_RATIO = 0.5

export interface InkMask {
  readonly width: number
  readonly height: number
  readonly bits: Uint8Array
}

export interface FontVariantScore {
  readonly thin: number
  readonly smoothed?: number
  readonly winner: "thin" | "smoothed"
}

export type FontTemplateEntry =
  | readonly InkMask[]
  | {
      readonly thin: readonly InkMask[]
      readonly smoothed?: readonly InkMask[]
    }

export interface FontMatchVerdict {
  readonly qualified: boolean
  readonly closestFont: string | null
  readonly distances: Record<string, number>
  readonly variantDistances: Record<string, FontVariantScore>
  readonly perGlyphDistances: Record<string, number[]>
  readonly margin: number | null
  readonly reason: string
}

export type FontTemplateSource =
  | { readonly source: "supplied file"; readonly sha256: string }
  | { readonly source: "installed" }

export interface CoreTextFontControl {
  readonly ttfPath: string
  readonly sha256: string
  readonly family: string
  readonly postScriptName: string
  readonly sample: string
  readonly cellWidth: number
  readonly cellHeight: number
  readonly pointSize: number
  readonly ligaturesProven: boolean
  readonly glyphsOn: number[]
  readonly glyphsOff: number[]
  readonly bitmapShaOn: string
  readonly bitmapShaOff: string
  readonly fingerprint: string
  readonly templates: Record<
    string,
    {
      readonly postScriptName: string
      readonly familyName: string
      readonly pointSize: number
      readonly source: "supplied file" | "installed"
      readonly sha256?: string
      readonly cells: string[]
      readonly smoothedCells?: string[]
    }
  >
  readonly missingCandidates: string[]
}

export interface DarwinFontVerificationResult {
  readonly font: string
  readonly qualified: boolean
  readonly qualifiedLigatureFont?: string
  readonly reason: string
  readonly proof: {
    readonly font: string
    readonly ttfSha256: string
    readonly coreText: Omit<CoreTextFontControl, "templates"> & {
      readonly candidateFonts: string[]
      readonly fontSources: Record<string, FontTemplateSource>
    }
    readonly shapeMatch: FontMatchVerdict
  }
}

export function inkMaskFromString(bits: string, width: number, height: number): InkMask {
  if (bits.length !== width * height) {
    throw new Error(`Ink mask length ${bits.length} does not match ${width}x${height}`)
  }
  const out = new Uint8Array(bits.length)
  for (let i = 0; i < bits.length; i++) {
    out[i] = bits.charCodeAt(i) === 49 ? 1 : 0
  }
  return { width, height, bits: out }
}

/**
 * Convert a single rendered RGBA cell into an ink/no-ink binary mask, invariant to theme colors,
 * dark/light polarity, and gamma: background is the modal RGB pixel and ink is >= 50% of max contrast.
 */
export function rgbaCellToInkMask(
  rgba: Uint8Array,
  width: number,
  height: number,
  thresholdRatio = INK_THRESHOLD_RATIO,
): InkMask {
  const pixelCount = width * height
  if (rgba.length !== pixelCount * 4) {
    throw new Error(`RGBA buffer length ${rgba.length} does not match ${width}x${height}x4`)
  }
  const counts = new Map<number, number>()
  let modalKey = 0
  let modalCount = -1
  for (let i = 0; i < pixelCount; i++) {
    const o = i * 4
    const key = (rgba[o]! << 16) | (rgba[o + 1]! << 8) | rgba[o + 2]!
    const next = (counts.get(key) ?? 0) + 1
    counts.set(key, next)
    if (next > modalCount) {
      modalCount = next
      modalKey = key
    }
  }
  const br = (modalKey >> 16) & 255
  const bg = (modalKey >> 8) & 255
  const bb = modalKey & 255
  const dists = new Float64Array(pixelCount)
  let maxDist = 0
  for (let i = 0; i < pixelCount; i++) {
    const o = i * 4
    const d = Math.hypot(rgba[o]! - br, rgba[o + 1]! - bg, rgba[o + 2]! - bb)
    dists[i] = d
    if (d > maxDist) maxDist = d
  }
  const bits = new Uint8Array(pixelCount)
  if (maxDist >= 20) {
    const cutoff = maxDist * thresholdRatio
    for (let i = 0; i < pixelCount; i++) {
      if (dists[i]! >= cutoff) bits[i] = 1
    }
  }
  return { width, height, bits }
}

/** Slice a horizontal strip of `count` adjacent cells into per-cell ink masks. */
export function sliceCellInkMasks(
  rgba: Uint8Array,
  stripWidth: number,
  cellWidth: number,
  cellHeight: number,
  count: number,
  thresholdRatio = INK_THRESHOLD_RATIO,
): InkMask[] {
  if (stripWidth < cellWidth * count) {
    throw new Error(`Captured strip width ${stripWidth} is narrower than ${count} cells of width ${cellWidth}`)
  }
  const cells: InkMask[] = []
  for (let index = 0; index < count; index++) {
    const cellRgba = new Uint8Array(cellWidth * cellHeight * 4)
    const xOffset = index * cellWidth
    for (let y = 0; y < cellHeight; y++) {
      const srcStart = (y * stripWidth + xOffset) * 4
      cellRgba.set(rgba.subarray(srcStart, srcStart + cellWidth * 4), y * cellWidth * 4)
    }
    cells.push(rgbaCellToInkMask(cellRgba, cellWidth, cellHeight, thresholdRatio))
  }
  return cells
}

function inkCenter(mask: InkMask): { readonly cx: number; readonly cy: number; readonly nonEmpty: boolean } {
  let x0 = mask.width
  let y0 = mask.height
  let x1 = -1
  let y1 = -1
  for (let y = 0; y < mask.height; y++) {
    for (let x = 0; x < mask.width; x++) {
      if (mask.bits[y * mask.width + x]) {
        if (x < x0) x0 = x
        if (x > x1) x1 = x
        if (y < y0) y0 = y
        if (y > y1) y1 = y
      }
    }
  }
  if (x1 < 0) return { cx: 0, cy: 0, nonEmpty: false }
  return { cx: (x0 + x1) / 2, cy: (y0 + y1) / 2, nonEmpty: true }
}

/**
 * Best Jaccard shape distance (1 - |A ∩ B| / |A ∪ B|) after aligning ink bounding-box centers
 * (so per-app line-height padding never creates a baseline mismatch) and shifting by up to ±maxShift px.
 */
export function shiftedInkDistance(a: InkMask, b: InkMask, maxShift = 1): number {
  const ca = inkCenter(a)
  const cb = inkCenter(b)
  if (!ca.nonEmpty || !cb.nonEmpty) return 1
  const ox = Math.round(ca.cx - cb.cx)
  const oy = Math.round(ca.cy - cb.cy)
  let best = 1
  for (let dy = -maxShift; dy <= maxShift; dy++) {
    for (let dx = -maxShift; dx <= maxShift; dx++) {
      let inter = 0
      let union = 0
      const minX = Math.min(0, ox + dx)
      const maxX = Math.max(a.width, b.width + ox + dx)
      const minY = Math.min(0, oy + dy)
      const maxY = Math.max(a.height, b.height + oy + dy)
      for (let y = minY; y < maxY; y++) {
        for (let x = minX; x < maxX; x++) {
          const av = x >= 0 && x < a.width && y >= 0 && y < a.height ? a.bits[y * a.width + x]! : 0
          const bx = x - ox - dx
          const by = y - oy - dy
          const bv = bx >= 0 && bx < b.width && by >= 0 && by < b.height ? b.bits[by * b.width + bx]! : 0
          if (av && bv) inter++
          if (av || bv) union++
        }
      }
      const dist = union === 0 ? 1 : 1 - inter / union
      if (dist < best) best = dist
    }
  }
  return Math.round(best * 1000) / 1000
}

/**
 * Compare the captured cells of "0gQ1&" against JetBrains Mono and every usual font template.
 * Every font may provide both thin and smoothed variants (#34529 piece 31); the smaller distance counts
 * and both distances plus the winning variant are recorded for every font.
 * Qualifies only when JetBrains Mono is <= maxSameFontDistance AND clearly closer (by >= minMargin)
 * than every usual font; all distances are always returned for the run record.
 */
export function compareFontFingerprint(
  appCells: readonly InkMask[],
  templates: Readonly<Record<string, FontTemplateEntry>>,
  options: {
    readonly targetFont?: string
    readonly requiredUsualFonts?: readonly string[]
    readonly maxSameFontDistance?: number
    readonly minMargin?: number
  } = {},
): FontMatchVerdict {
  const targetFont = options.targetFont ?? MACOS_LIGATURE_FONT.family
  const maxSameFontDistance = options.maxSameFontDistance ?? MAX_SAME_FONT_DISTANCE
  const minMargin = options.minMargin ?? MIN_FONT_MARGIN
  const distances: Record<string, number> = {}
  const variantDistances: Record<string, FontVariantScore> = {}
  const perGlyphDistances: Record<string, number[]> = {}
  const scoreCells = (fontName: string, variant: string, fontCells: readonly InkMask[]) => {
    if (fontCells.length !== appCells.length) {
      throw new Error(
        `Template for ${fontName} (${variant}) has ${fontCells.length} cells; expected ${appCells.length}`,
      )
    }
    const perGlyph = appCells.map((cell, index) => shiftedInkDistance(cell, fontCells[index]!))
    const avg = Math.round((perGlyph.reduce((sum, d) => sum + d, 0) / perGlyph.length) * 1000) / 1000
    return { perGlyph, avg }
  }
  for (const [fontName, entry] of Object.entries(templates)) {
    const thinCells = Array.isArray(entry) ? entry : (entry as { readonly thin: readonly InkMask[] }).thin
    const smoothedCells = Array.isArray(entry)
      ? undefined
      : (entry as { readonly smoothed?: readonly InkMask[] }).smoothed
    const thinScore = scoreCells(fontName, "thin", thinCells)
    if (smoothedCells !== undefined) {
      const smoothedScore = scoreCells(fontName, "smoothed", smoothedCells)
      const winner = smoothedScore.avg < thinScore.avg ? "smoothed" : "thin"
      const chosen = winner === "smoothed" ? smoothedScore : thinScore
      perGlyphDistances[fontName] = chosen.perGlyph
      distances[fontName] = chosen.avg
      variantDistances[fontName] = { thin: thinScore.avg, smoothed: smoothedScore.avg, winner }
    } else {
      perGlyphDistances[fontName] = thinScore.perGlyph
      distances[fontName] = thinScore.avg
      variantDistances[fontName] = { thin: thinScore.avg, winner: "thin" }
    }
  }
  const ranked = Object.entries(distances).sort((a, b) => a[1] - b[1])
  const closestFont = ranked[0]?.[0] ?? null
  const missingRequired = (options.requiredUsualFonts ?? []).filter((name) => !(name in distances))
  const targetDist = distances[targetFont]
  const usualEntries = Object.entries(distances).filter(([name]) => name !== targetFont)
  const nearestUsual = usualEntries.sort((a, b) => a[1] - b[1])[0]
  const margin =
    targetDist !== undefined && nearestUsual !== undefined
      ? Math.round((nearestUsual[1] - targetDist) * 1000) / 1000
      : null
  const summary = ranked.map(([name, dist]) => `${name}=${dist.toFixed(3)}`).join(", ")
  if (targetDist === undefined) {
    return {
      qualified: false,
      closestFont,
      distances,
      variantDistances,
      perGlyphDistances,
      margin,
      reason: `Font in use not proven: missing ${targetFont} template (${summary})`,
    }
  }
  if (missingRequired.length > 0 || nearestUsual === undefined) {
    return {
      qualified: false,
      closestFont,
      distances,
      variantDistances,
      perGlyphDistances,
      margin,
      reason: `Font in use not proven: missing usual font template(s) ${missingRequired.join(", ") || "(none)"} (${summary})`,
    }
  }
  if (targetDist > maxSameFontDistance) {
    return {
      qualified: false,
      closestFont,
      distances,
      variantDistances,
      perGlyphDistances,
      margin,
      reason: `Font in use not proven: closest is ${closestFont}; ${targetFont} distance ${targetDist.toFixed(3)} exceeds limit ${maxSameFontDistance.toFixed(2)} (${summary})`,
    }
  }
  if (margin === null || margin < minMargin) {
    return {
      qualified: false,
      closestFont,
      distances,
      variantDistances,
      perGlyphDistances,
      margin,
      reason: `Font in use not proven: ${targetFont} (${targetDist.toFixed(3)}) is not clearly closer than ${nearestUsual[0]} (${nearestUsual[1].toFixed(3)}, margin ${(margin ?? 0).toFixed(3)} < ${minMargin.toFixed(2)}; ${summary})`,
    }
  }
  return {
    qualified: true,
    closestFont,
    distances,
    variantDistances,
    perGlyphDistances,
    margin,
    reason: `${targetFont} (${targetDist.toFixed(3)}) clearly closer than nearest usual font ${nearestUsual[0]} (${nearestUsual[1].toFixed(3)}, margin ${margin.toFixed(3)}; ${summary})`,
  }
}

export type DarwinFontRunner = (
  file: string,
  args: readonly string[],
) => Promise<{ readonly stdout: string; readonly stderr: string }>

export interface DarwinFontLigatureVerifier {
  readonly fontFamily: string
  readonly verify: (args: {
    readonly rgba: Uint8Array
    readonly stripWidth: number
    readonly cellWidth: number
    readonly cellHeight: number
  }) => Promise<DarwinFontVerificationResult>
}

export function createDarwinFontLigatureVerifier(options: {
  readonly helperPath: string | undefined
  readonly ttfPath: string | undefined
  readonly expectedSha256: string | undefined
  readonly appId: string
  readonly extraFontPaths?: readonly string[]
  readonly platform?: NodeJS.Platform
  readonly env?: NodeJS.ProcessEnv
  readonly run?: DarwinFontRunner
}):
  | { readonly status: "ready"; readonly verifier: DarwinFontLigatureVerifier }
  | { readonly status: "refused"; readonly reason: string } {
  if (!isHostedGitHubDarwin(options.env, options.platform)) {
    return {
      status: "refused",
      reason: "macOS ligature font setup runs only on a disposable GitHub-hosted macOS runner, never on a kept machine",
    }
  }
  if (!options.helperPath) {
    return { status: "refused", reason: "macOS font-control helper path is unavailable" }
  }
  if (!options.ttfPath || !options.expectedSha256 || !/^[a-f0-9]{64}$/i.test(options.expectedSha256)) {
    return {
      status: "refused",
      reason: "macOS ligature font file path or pinned SHA-256 is absent",
    }
  }
  const helperPath = options.helperPath
  const ttfPath = options.ttfPath
  const expectedSha256 = options.expectedSha256.toLowerCase()
  const runner: DarwinFontRunner =
    options.run ?? ((file, args) => execFileAsync(file, [...args], { timeout: 15_000, maxBuffer: 2 * 1024 * 1024 }))
  const env = options.env ?? process.env
  const hackTtfPath = options.appId === "warp" ? env.TERMINFO_HACK_FONT_TTF?.trim() : undefined
  if (hackTtfPath && !existsSync(hackTtfPath)) {
    return {
      status: "refused",
      reason: `macOS Hack reference font file is missing at ${hackTtfPath}`,
    }
  }
  const extraFontPaths = options.extraFontPaths ?? (hackTtfPath ? [hackTtfPath] : [])
  const requiredUsualFonts =
    options.appId === "warp"
      ? (["Menlo", "SF Mono", "Monaco", "Hack"] as const)
      : (["Menlo", "SF Mono", "Monaco"] as const)
  return {
    status: "ready",
    verifier: {
      fontFamily: MACOS_LIGATURE_FONT.family,
      verify: async ({ rgba, stripWidth, cellWidth, cellHeight }) => {
        const { stdout } = await runner(helperPath, [
          "font-control",
          ttfPath,
          expectedSha256,
          String(cellWidth),
          String(cellHeight),
          ...extraFontPaths,
        ])
        const parsed = JSON.parse(stdout) as CoreTextFontControl
        if (parsed.sha256.toLowerCase() !== expectedSha256) {
          throw new Error(`macOS font-control SHA-256 mismatch: expected ${expectedSha256}, got ${parsed.sha256}`)
        }
        const count = MACOS_LIGATURE_FONT.fingerprint.length
        const appCells = sliceCellInkMasks(rgba, stripWidth, cellWidth, cellHeight, count)
        const templates: Record<string, FontTemplateEntry> = {}
        const fontSources: Record<string, FontTemplateSource> = {}
        for (const [name, entry] of Object.entries(parsed.templates)) {
          if (entry.source === "supplied file") {
            if (!entry.sha256 || !/^[a-f0-9]{64}$/i.test(entry.sha256)) {
              throw new Error(`macOS font-control supplied file template for ${name} is missing its SHA-256`)
            }
            fontSources[name] = { source: "supplied file", sha256: entry.sha256.toLowerCase() }
          } else if (entry.source === "installed") {
            fontSources[name] = { source: "installed" }
          } else {
            throw new Error(`macOS font-control template for ${name} must record source "supplied file" or "installed"`)
          }
          templates[name] = {
            thin: entry.cells.map((bits) => inkMaskFromString(bits, cellWidth, cellHeight)),
            ...(entry.smoothedCells
              ? { smoothed: entry.smoothedCells.map((bits) => inkMaskFromString(bits, cellWidth, cellHeight)) }
              : {}),
          }
        }
        const jbSource = fontSources[MACOS_LIGATURE_FONT.family]
        if (!jbSource || jbSource.source !== "supplied file" || jbSource.sha256 !== expectedSha256) {
          throw new Error(
            `macOS font-control ${MACOS_LIGATURE_FONT.family} must come from supplied file ${expectedSha256}`,
          )
        }
        const suppliedHackPassed = Boolean(hackTtfPath && extraFontPaths.includes(hackTtfPath))
        if (suppliedHackPassed) {
          const hackSource = fontSources.Hack
          if (!hackSource || hackSource.source !== "supplied file") {
            throw new Error(
              `macOS font-control must use supplied Hack file ${hackTtfPath}, not ${hackSource?.source ?? "missing"}`,
            )
          }
          const expectedHackSha = env.TERMINFO_HACK_FONT_SHA256?.trim().toLowerCase()
          if (expectedHackSha && hackSource.sha256 !== expectedHackSha) {
            throw new Error(
              `macOS font-control Hack SHA-256 mismatch: expected ${expectedHackSha}, got ${hackSource.sha256}`,
            )
          }
        }
        const shapeMatch = compareFontFingerprint(appCells, templates, {
          targetFont: MACOS_LIGATURE_FONT.family,
          requiredUsualFonts,
        })
        const { templates: _dropped, ...coreTextSummary } = parsed
        const qualified = parsed.ligaturesProven && shapeMatch.qualified
        const reason = !parsed.ligaturesProven
          ? `CoreText did not shape "${parsed.sample}" into ligatures in ${parsed.family} at ${parsed.pointSize}pt`
          : shapeMatch.reason
        return {
          font: parsed.family,
          qualified,
          ...(qualified ? { qualifiedLigatureFont: `${parsed.family} (${parsed.sha256})` } : {}),
          reason,
          proof: {
            font: parsed.family,
            ttfSha256: parsed.sha256,
            coreText: { ...coreTextSummary, candidateFonts: Object.keys(parsed.templates), fontSources },
            shapeMatch,
          },
        }
      },
    },
  }
}
