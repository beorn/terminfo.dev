/**
 * Linux xterm same-run "0gQ1&" font shape verification for `extensions.font-ligatures` (#34529 Piece 86 C).
 *
 * Reuses the exact ink-mask and ±1 px Jaccard shape comparator from `darwin-font-ligatures.ts`, rendering
 * "0gQ1&" templates for the pinned JetBrains Mono TTF and the container's usual DejaVu Sans Mono TTF via `magick`.
 */
import { command } from "./capture-core.ts"
import {
  compareFontFingerprint,
  MACOS_LIGATURE_FONT,
  rgbaCellToInkMask,
  sliceCellInkMasks,
  type InkMask,
} from "./darwin-font-ligatures.ts"

export const USUAL_LINUX_MONO_FONT = "DejaVu Sans Mono"

export interface LinuxXtermLigatureFontReceipt {
  readonly family: string
  readonly qualifiedLabel: string
  readonly fontPath: string
  readonly sha256: string
  readonly usualMonoPath: string
}

/** Parse a `prepare_font_control` receipt for a Linux xterm run selecting `extensions.font-ligatures` alone. */
export function parseLinuxXtermLigatureFont(font: string | undefined): LinuxXtermLigatureFontReceipt | undefined {
  if (!font) return undefined
  try {
    const receipt = JSON.parse(font) as {
      proofState?: unknown
      sample?: unknown
      requestedFamily?: unknown
      launch?: { args?: unknown; path?: unknown; matched?: unknown }
      source?: { path?: unknown; sha256?: unknown }
      usualMono?: { family?: unknown; path?: unknown } | null
    } | null
    if (receipt?.proofState !== "source-capable" || receipt.sample !== "!= -> => <= ==") return undefined
    const { requestedFamily, launch, source, usualMono } = receipt
    if (typeof requestedFamily !== "string" || requestedFamily.length === 0) return undefined
    if (typeof launch?.path !== "string" || launch.path.length === 0 || launch.path !== launch.matched) return undefined
    if (!Array.isArray(launch.args) || !launch.args.some((arg, i, a) => arg === "-fa" && a[i + 1] === requestedFamily))
      return undefined
    if (typeof source?.path !== "string" || source.path.length === 0) return undefined
    if (typeof source.sha256 !== "string" || !/^[a-f0-9]{64}$/.test(source.sha256)) return undefined
    if (typeof usualMono?.path !== "string" || usualMono.path.length === 0 || usualMono.path === source.path)
      return undefined
    return {
      family: requestedFamily,
      qualifiedLabel: `${requestedFamily} (${source.sha256})`,
      fontPath: source.path,
      sha256: source.sha256,
      usualMonoPath: usualMono.path,
    }
  } catch {
    return undefined
  }
}

export type LinuxFontCellRenderer = (
  fontPath: string,
  cellWidth: number,
  cellHeight: number,
  antialiased: boolean,
) => Promise<readonly InkMask[]>

export async function renderLinuxFingerprintCells(
  fontPath: string,
  cellWidth: number,
  cellHeight: number,
  antialiased: boolean,
  runMagick: (args: string[]) => Promise<Buffer> = (args) => command("magick", args),
): Promise<InkMask[]> {
  const pointSize = Math.max(8, Math.round(cellHeight * 0.65))
  const masks: InkMask[] = []
  for (const ch of MACOS_LIGATURE_FONT.fingerprint) {
    const rgba = await runMagick([
      "-size",
      `${cellWidth}x${cellHeight}`,
      "xc:black",
      "-fill",
      "white",
      "-font",
      fontPath,
      "-pointsize",
      String(pointSize),
      "-gravity",
      "center",
      antialiased ? "-antialias" : "+antialias",
      "-annotate",
      "+0+0",
      ch,
      "-depth",
      "8",
      "rgba:-",
    ])
    masks.push(rgbaCellToInkMask(new Uint8Array(rgba), cellWidth, cellHeight))
  }
  return masks
}

export function createLinuxXtermLigatureVerifier(
  receipt: LinuxXtermLigatureFontReceipt,
  renderCells: LinuxFontCellRenderer = renderLinuxFingerprintCells,
) {
  return {
    fontFamily: receipt.family,
    verify: async ({
      rgba,
      stripWidth,
      cellWidth,
      cellHeight,
    }: {
      readonly rgba: Uint8Array
      readonly stripWidth: number
      readonly cellWidth: number
      readonly cellHeight: number
    }) => {
      const appCells = sliceCellInkMasks(
        rgba,
        stripWidth,
        cellWidth,
        cellHeight,
        MACOS_LIGATURE_FONT.fingerprint.length,
      )
      const [jbThin, jbSmoothed, dvThin, dvSmoothed] = await Promise.all([
        renderCells(receipt.fontPath, cellWidth, cellHeight, false),
        renderCells(receipt.fontPath, cellWidth, cellHeight, true),
        renderCells(receipt.usualMonoPath, cellWidth, cellHeight, false),
        renderCells(receipt.usualMonoPath, cellWidth, cellHeight, true),
      ])
      const shapeMatch = compareFontFingerprint(
        appCells,
        {
          [receipt.family]: { thin: jbThin, smoothed: jbSmoothed },
          [USUAL_LINUX_MONO_FONT]: { thin: dvThin, smoothed: dvSmoothed },
        },
        { targetFont: receipt.family, requiredUsualFonts: [USUAL_LINUX_MONO_FONT] },
      )
      return {
        font: receipt.family,
        qualified: shapeMatch.qualified,
        ...(shapeMatch.qualified ? { qualifiedLigatureFont: receipt.qualifiedLabel } : {}),
        reason: shapeMatch.reason,
        proof: {
          font: receipt.family,
          ttfPath: receipt.fontPath,
          ttfSha256: receipt.sha256,
          usualMonoPath: receipt.usualMonoPath,
          shapeMatch,
        },
      }
    },
  }
}
