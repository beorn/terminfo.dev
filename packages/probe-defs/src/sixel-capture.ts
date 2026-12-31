/**
 * @failure A sixel row graded against a reference painted by the bytes under test shares that
 *   payload's failure: an ignoring terminal paints nothing, both frames agree, and the row reads
 *   supported. The reference here is an INDEPENDENT route to the same pixels — the same cell block
 *   painted as an SGR truecolor background by direct CUP writes — so the run's existing table
 *   decides: after == expected is supported, after == seed is unsupported behind the paint witness,
 *   any third frame is inconclusive by name. No oracle flag, no second decision table.
 *
 *   The tile is sized from THIS run's pixel report rather than a guessed block, rounded up to whole
 *   sixel bands, and declares a 1:1 raster aspect so the VT340 2:1 default cannot apply. Only the
 *   block's interior cell is compared, so edge scaling, band rounding and small geometry error fall
 *   outside the compared pixels; the sentinel sits outside the tile's worst-case extent.
 */
import {
  captureRegionReadbackDecision,
  SENTINEL,
  THIRD_DISTINCT_FRAME,
  type PixelGeometry,
  type RegionRead,
  type RegionReadback,
} from "./region-readback.ts"
import { evaluateTwoColorImages, solidFrameColor } from "./nearest-solid-color.ts"
import {
  frameDigests,
  type CaptureRenderingAxes,
  type ObservationFrame,
  type ProbeCallbackResult,
  type TermProbeSource,
} from "./types.ts"

/** The tile spans this many cells from its CUP origin. */
const BLOCK_ROWS = 3
const BLOCK_COLS = 3
const BLOCK_TOP = 3
const BLOCK_LEFT = 3
/** A sixel band is six pixels tall; a tile height that is not a whole number of bands is cut off. */
const BAND_PIXELS = 6
/** Colour 0 at 100% red or 100% blue — exact in both encodings as 255,0,0 and 0,0,255. */
const SIXEL_RED = "#0;2;100;0;0"
const SIXEL_BLUE = "#0;2;0;0;100"
const SGR_RED = "\x1b[48;2;255;0;0m"
const SGR_BLUE = "\x1b[48;2;0;0;255m"
const CLEAR = "\x1b[0m\x1b[2J\x1b[H"
/** The cursor parks below the block, outside every compared region. */
export const SIXEL_CURSOR_ROW = BLOCK_TOP + BLOCK_ROWS + 1

/** The block's interior cell: the only cells compared, so every edge effect stays outside them. */
export const SIXEL_REGION = {
  top: BLOCK_TOP + 1,
  left: BLOCK_LEFT + 1,
  bottom: BLOCK_TOP + 1,
  right: BLOCK_LEFT + 1,
} as const

/**
 * The grid this readback needs, stated once: the cursor parks below the block and the widest write
 * is the block itself. The geometry query and the readback both read this, so they cannot drift.
 */
export const SIXEL_BOUNDS = { minRows: SIXEL_CURSOR_ROW, minCols: BLOCK_LEFT + BLOCK_COLS } as const

/**
 * Row placement for `extensions.iterm2-images` (#38149): `scheduleAppProbes` runs `editing.decrqcra`
 * immediately before `extensions.iterm2-images` so iTerm2's inline-image modal cannot block DECRQCRA's
 * PTY reply (#37678), and DECRQCRA leaves iTerm2's yellow consent banner covering rows 1..3. Placing
 * the paint witness on row 5 and the 3x3 image on rows 6..8 keeps every compared pixel and sentinel
 * strictly below the banner.
 */
export const ITERM2_IMAGES_TOP = 6
export const ITERM2_IMAGES_SENTINEL = { row: 5, col: 1 } as const
export const ITERM2_IMAGES_CURSOR_ROW = ITERM2_IMAGES_TOP + BLOCK_ROWS + 1
export const ITERM2_IMAGES_REGION = {
  top: ITERM2_IMAGES_TOP + 1,
  left: BLOCK_LEFT + 1,
  bottom: ITERM2_IMAGES_TOP + 1,
  right: BLOCK_LEFT + 1,
} as const
export const ITERM2_IMAGES_BOUNDS = {
  minRows: ITERM2_IMAGES_CURSOR_ROW,
  minCols: BLOCK_LEFT + BLOCK_COLS,
} as const

export interface ImageReadbackLayout {
  readonly blockTop: number
  readonly sentinel: { readonly row: number; readonly col: number }
}

const DEFAULT_IMAGE_LAYOUT: ImageReadbackLayout = { blockTop: BLOCK_TOP, sentinel: SENTINEL }
export const ITERM2_IMAGES_LAYOUT: ImageReadbackLayout = {
  blockTop: ITERM2_IMAGES_TOP,
  sentinel: ITERM2_IMAGES_SENTINEL,
}

export interface SixelTileSize {
  readonly width: number
  readonly height: number
}

/** The tile's pixel size from this run's report, rounded UP to whole sixel bands. */
export function sixelTileSize(geometry: PixelGeometry): SixelTileSize {
  const { cellWidth, cellHeight } = geometry
  if (!Number.isSafeInteger(cellWidth) || !Number.isSafeInteger(cellHeight) || cellWidth <= 0 || cellHeight <= 0) {
    throw new Error(
      `sixel tile size needs positive whole pixels per cell; this run reported ${String(cellWidth)}x${String(cellHeight)}`,
    )
  }
  const width = BLOCK_COLS * cellWidth
  const bands = Math.ceil((BLOCK_ROWS * cellHeight) / BAND_PIXELS)
  return { width, height: bands * BAND_PIXELS }
}

/**
 * The ONE sixel payload this row paints: a solid colour-0 tile of the given size, `1;1` aspect,
 * every pixel of every band set. The payload names its own size so a reader can check the raster
 * attributes against the geometry it came from.
 */
export function sixelPayload(size: SixelTileSize, color: "red" | "blue" = "red"): string {
  if (!Number.isSafeInteger(size.width) || !Number.isSafeInteger(size.height) || size.width <= 0) {
    throw new Error(`sixel payload needs a positive whole tile size; got ${String(size.width)}x${String(size.height)}`)
  }
  if (size.height % BAND_PIXELS !== 0) {
    throw new Error(`sixel payload height ${size.height} is not a whole number of ${BAND_PIXELS}-pixel bands`)
  }
  const colourDecl = color === "blue" ? SIXEL_BLUE : SIXEL_RED
  const bands = Array.from({ length: size.height / BAND_PIXELS }, () => `#0${"~".repeat(size.width)}`)
  return `\x1bP0;1;0q"1;1;${size.width};${size.height}${colourDecl}${bands.join("-")}\x1b\\`
}

/** The same block painted plainly: three rows of spaces on the exact truecolor background. */
function sgrBlock(background: string, blockTop = BLOCK_TOP): string {
  const row = " ".repeat(BLOCK_COLS)
  return Array.from(
    { length: BLOCK_ROWS },
    (_, index) => `\x1b[${blockTop + index};${BLOCK_LEFT}H${background}${row}\x1b[0m`,
  ).join("")
}

function park(cursorRow = SIXEL_CURSOR_ROW): string {
  return `\x1b[${cursorRow};1H`
}

/** The row's readback: blank seed, sixel edit, SGR-background expected frame, interior-cell region. */
export function sixelReadback(
  geometry: PixelGeometry,
  background?: string,
  layout: ImageReadbackLayout = DEFAULT_IMAGE_LAYOUT,
  color: "red" | "blue" = "red",
): Omit<RegionReadback, "pixelGeometry"> {
  const resolvedBg = background ?? (color === "blue" ? SGR_BLUE : SGR_RED)
  const payload = sixelPayload(sixelTileSize(geometry), color)
  const { blockTop, sentinel } = layout
  const cursorRow = blockTop + BLOCK_ROWS + 1
  const region = {
    top: blockTop + 1,
    left: BLOCK_LEFT + 1,
    bottom: blockTop + 1,
    right: BLOCK_LEFT + 1,
  }
  return {
    region,
    // The whole drawn block, not only its compared interior: a terminal that draws the image over
    // text would hide a sentinel painted inside it (33985).
    avoid: { top: blockTop, left: BLOCK_LEFT, bottom: blockTop + BLOCK_ROWS - 1, right: BLOCK_LEFT + BLOCK_COLS - 1 },
    sentinel: { ...sentinel },
    cursorRow,
    seed: `${CLEAR}${park(cursorRow)}`,
    edit: `${CLEAR}\x1b[${blockTop};${BLOCK_LEFT}H${payload}${park(cursorRow)}`,
    expected: `${CLEAR}${sgrBlock(resolvedBg, blockTop)}${park(cursorRow)}`,
    ignored: `${CLEAR}\x1b[${blockTop};${BLOCK_LEFT}H${payload.slice(2, -2)}${park(cursorRow)}`,
    timeoutMs: 8000,
    pollMs: 250,
    minRows: cursorRow,
    minCols: BLOCK_LEFT + BLOCK_COLS,
  }
}

/** The 256-colour palette red and blue: references for a terminal whose truecolor SGR paints nothing (Screen). */
const PALETTE_RED = "\x1b[48;5;196m"
const PALETTE_BLUE = "\x1b[48;5;21m"

const BLUE_LABEL_PREFIX = "second image (blue)"

function readbackPlaneFrame(
  decided: ProbeCallbackResult | null,
  id: string,
  plane: string,
  labelPrefix?: string,
): ObservationFrame | undefined {
  const prefix = labelPrefix ? `${id}: ${labelPrefix}` : id
  return decided?.observation?.frames?.find((entry) => entry.label === `${prefix}: ${plane}`)
}

function planeRendering(
  decided: ProbeCallbackResult | null,
  id: string,
  plane: string,
  labelPrefix?: string,
): CaptureRenderingAxes | undefined {
  const frame = readbackPlaneFrame(decided, id, plane, labelPrefix)
  return frame && frame.kind !== "text-cells" ? frame.rendering : undefined
}

/** The cell digest of one plane of `id`'s decision, or undefined when that plane was not captured. */
export function readbackPlaneDigest(
  decided: ProbeCallbackResult | null,
  id: string,
  plane: string,
  labelPrefix?: string,
): string | undefined {
  const frame = readbackPlaneFrame(decided, id, plane, labelPrefix)
  return frame === undefined ? undefined : frameDigests(frame).cells
}

/**
 * Decide an image row against its SGR truecolor reference, and once more against the palette red
 * when THIS run witnessed that reference collapse onto the seed: an inconclusive decision, no
 * probe-invalid test, and an expected frame whose cells equal the seed's. Never a third attempt,
 * and never on a failed capture. extensions.sixel and extensions.iterm2-images share this one
 * condition (@cto 9af9ad0f, 32802); `spec` builds the readback for a given background.
 */
export async function decideWithPaletteRedRetry(
  ctx: TermProbeSource,
  id: string,
  spec: (background?: string) => RegionReadback,
  read: RegionRead,
): Promise<ProbeCallbackResult | null> {
  const decided = await captureRegionReadbackDecision(ctx, id, spec(), read)
  const seed = readbackPlaneDigest(decided, id, "pre-edit seed")
  const collapsed =
    decided?.observation?.outcome === "inconclusive" &&
    !decided.tests?.some((test) => test.status === "probe-invalid") &&
    seed !== undefined &&
    seed === readbackPlaneDigest(decided, id, "expected frame")
  return collapsed ? captureRegionReadbackDecision(ctx, id, spec(PALETTE_RED), read) : decided
}

function attachExactImageColorRecord(decided: ProbeCallbackResult, id: string): ProbeCallbackResult {
  if (decided.observation?.outcome !== "supported") return decided
  const afterAxes = planeRendering(decided, id, "post-sequence target")
  const expectedAxes = planeRendering(decided, id, "expected frame")
  const seedAxes = planeRendering(decided, id, "pre-edit seed")
  if (!afterAxes || !expectedAxes || !seedAxes) return decided
  try {
    const parsed = decided.response ? (JSON.parse(decided.response) as Record<string, unknown>) : {}
    decided.response = JSON.stringify({
      ...parsed,
      colorDecision: {
        decidedBy: "exact",
        found: { red: solidFrameColor(afterAxes) ?? afterAxes.background },
        references: {
          first: solidFrameColor(expectedAxes) ?? expectedAxes.background,
          seed: solidFrameColor(seedAxes) ?? seedAxes.background,
          defaultBackground: solidFrameColor(seedAxes) ?? seedAxes.background,
        },
      },
    })
  } catch {
    // Non-JSON response stays untouched.
  }
  return decided
}

async function runBlueWithPaletteRetry(
  ctx: TermProbeSource,
  id: string,
  blueSpec: (background?: string) => RegionReadback,
  read: RegionRead,
): Promise<ProbeCallbackResult | null> {
  let blue = await captureRegionReadbackDecision(ctx, id, { ...blueSpec(), labelPrefix: BLUE_LABEL_PREFIX }, read)
  const blueSeedInitial = readbackPlaneDigest(blue, id, "pre-edit seed", BLUE_LABEL_PREFIX)
  if (
    blue?.observation?.outcome === "inconclusive" &&
    !blue.tests?.some((test) => test.status === "probe-invalid") &&
    blueSeedInitial !== undefined &&
    blueSeedInitial === readbackPlaneDigest(blue, id, "expected frame", BLUE_LABEL_PREFIX)
  ) {
    blue = await captureRegionReadbackDecision(
      ctx,
      id,
      { ...blueSpec(PALETTE_BLUE), labelPrefix: BLUE_LABEL_PREFIX },
      read,
    )
  }
  return blue
}

function parseResponseObject(response: string | undefined): Record<string, unknown> {
  try {
    return response ? (JSON.parse(response) as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

/**
 * Shared two-colour image decision for `extensions.sixel` and `extensions.iterm2-images` (#34529 Piece 33 & Piece 43 Step 1):
 * 1. Exact comparison on red (with palette-red retry) runs first.
 * 2. On direct WezTerm control runs, an exact-red Supported also verifies the blue image so stored WezTerm control runs
 *    prove both red and blue images directly.
 * 3. On multiplexer runs, a red Unsupported (unchanged or bytes-as-text) also runs blue and checks both:
 *    (b) ordinary SGR colour references differed from seed in the same place for red and blue, and
 *    (c) both red and blue alike ended unchanged or bytes-as-text. Any disagreement or missing colour control stays Open.
 * 4. When red ends as "a third distinct frame", runs blue and applies the nearest-solid-colour rule to both images.
 */
export async function decideImageWithTwoColorNearest(
  ctx: TermProbeSource,
  id: string,
  redSpec: (background?: string) => RegionReadback,
  blueSpec: (background?: string) => RegionReadback,
  read: RegionRead,
): Promise<ProbeCallbackResult | null> {
  const red = await decideWithPaletteRedRetry(ctx, id, redSpec, read)
  if (!red) return null
  const isMux = Boolean(ctx.mux || ctx.insideMultiplexer)
  if (red.observation?.outcome === "supported") {
    const exactRed = attachExactImageColorRecord(red, id)
    // Direct WezTerm control runs verify both red and blue images so a stored control run proves both colours.
    if (!isMux && ctx.backendName === "wezterm") {
      const blue = await runBlueWithPaletteRetry(ctx, id, blueSpec, read)
      const combinedFrames = [...(exactRed.observation?.frames ?? []), ...(blue?.observation?.frames ?? [])]
      const blueAfterAxes = planeRendering(blue, id, "post-sequence target", BLUE_LABEL_PREFIX)
      const blueRefAxes = planeRendering(blue, id, "expected frame", BLUE_LABEL_PREFIX)
      const redParsed = parseResponseObject(exactRed.response)
      if (blue?.observation?.outcome !== "supported") {
        const openNote = `${id}: direct WezTerm control matched red, but blue image did not confirm supported (${blue?.observation?.note ?? blue?.note ?? "no blue result"})`
        return {
          pass: false,
          response: JSON.stringify({
            ...redParsed,
            bothColorsVerified: false,
            blueOutcome: blue?.observation?.outcome ?? null,
          }),
          observation: {
            outcome: "inconclusive",
            reason: "insufficient-evidence",
            assertionType: "screenshot",
            ...(exactRed.observation?.screenshotRef ? { screenshotRef: exactRed.observation.screenshotRef } : {}),
            frames: combinedFrames,
            note: openNote,
          },
        }
      }
      const existingColor = (redParsed.colorDecision as Record<string, unknown> | undefined) ?? {}
      const existingFound = (existingColor.found as Record<string, unknown> | undefined) ?? {}
      const existingRefs = (existingColor.references as Record<string, unknown> | undefined) ?? {}
      exactRed.response = JSON.stringify({
        ...redParsed,
        bothColorsVerified: true,
        colorDecision: {
          ...existingColor,
          found: { ...existingFound, blue: solidFrameColor(blueAfterAxes) ?? blueAfterAxes?.background },
          references: { ...existingRefs, second: solidFrameColor(blueRefAxes) ?? blueRefAxes?.background },
        },
      })
      if (exactRed.observation) exactRed.observation.frames = combinedFrames
    }
    return exactRed
  }

  // Piece 43 Step 1: on a multiplexer negative, require ordinary SGR colour areas to differ from seed AND
  // both red and blue alike to stay unchanged or print bytes as text.
  if (
    isMux &&
    red.observation?.outcome === "unsupported" &&
    !red.tests?.some((test) => test.status === "probe-invalid")
  ) {
    const redSeed = readbackPlaneDigest(red, id, "pre-edit seed")
    const redAfter = readbackPlaneDigest(red, id, "post-sequence target")
    const redExpected = readbackPlaneDigest(red, id, "expected frame")
    const redIgnored = readbackPlaneDigest(red, id, "ignored-attribute frame")
    const redColorControlSeen = redSeed !== undefined && redExpected !== undefined && redExpected !== redSeed
    const redKind =
      redAfter !== undefined && redAfter === redSeed
        ? ("unchanged" as const)
        : redAfter !== undefined && redIgnored !== undefined && redAfter === redIgnored
          ? ("bytes-as-text" as const)
          : null

    const blue = await runBlueWithPaletteRetry(ctx, id, blueSpec, read)
    const combinedFrames = [...(red.observation.frames ?? []), ...(blue?.observation?.frames ?? [])]
    const blueSeed = readbackPlaneDigest(blue, id, "pre-edit seed", BLUE_LABEL_PREFIX)
    const blueAfter = readbackPlaneDigest(blue, id, "post-sequence target", BLUE_LABEL_PREFIX)
    const blueExpected = readbackPlaneDigest(blue, id, "expected frame", BLUE_LABEL_PREFIX)
    const blueIgnored = readbackPlaneDigest(blue, id, "ignored-attribute frame", BLUE_LABEL_PREFIX)
    const blueColorControlSeen = blueSeed !== undefined && blueExpected !== undefined && blueExpected !== blueSeed
    const blueInvalid = !blue || blue.tests?.some((test) => test.status === "probe-invalid")
    const blueKind =
      !blueInvalid && blue.observation?.outcome === "unsupported"
        ? blueAfter !== undefined && blueAfter === blueSeed
          ? ("unchanged" as const)
          : blueAfter !== undefined && blueIgnored !== undefined && blueAfter === blueIgnored
            ? ("bytes-as-text" as const)
            : null
        : null

    const redParsed = parseResponseObject(red.response)
    const ordinaryColorControlSeen = redColorControlSeen && blueColorControlSeen
    const bothAgreed = ordinaryColorControlSeen && redKind !== null && blueKind !== null && redKind === blueKind
    const muxImageNegative = {
      ordinaryColorControlSeen,
      red: redKind,
      blue: blueKind,
      blueOutcome: blue?.observation?.outcome ?? null,
    }
    const response = JSON.stringify({
      ...redParsed,
      blue: { seed: blueSeed, after: blueAfter, expected: blueExpected, ignored: blueIgnored },
      muxImageNegative,
    })
    if (!bothAgreed) {
      const openNote = `${id}: multiplexer negative requires ordinary SGR colour area change and matching red/blue negative (red=${String(redKind)}, blue=${String(blueKind)}, colorControl=${String(ordinaryColorControlSeen)})`
      return {
        pass: false,
        response,
        observation: {
          outcome: "inconclusive",
          reason: "insufficient-evidence",
          assertionType: "screenshot",
          ...(red.observation.screenshotRef ? { screenshotRef: red.observation.screenshotRef } : {}),
          frames: combinedFrames,
          note: openNote,
        },
      }
    }
    return {
      ...red,
      response,
      observation: {
        ...red.observation,
        frames: combinedFrames,
      },
    }
  }

  const isThirdDistinct =
    red.observation?.outcome === "inconclusive" &&
    red.observation.assertionType === "screenshot" &&
    !red.tests?.some((test) => test.status === "probe-invalid") &&
    (red.observation.note?.includes(THIRD_DISTINCT_FRAME) ?? false)
  if (!isThirdDistinct) return red

  const redSeedDigest = readbackPlaneDigest(red, id, "pre-edit seed")
  const redAfterDigest = readbackPlaneDigest(red, id, "post-sequence target")
  const redExpectedDigest = readbackPlaneDigest(red, id, "expected frame")
  const redIgnoredDigest = readbackPlaneDigest(red, id, "ignored-attribute frame")
  if (
    !redSeedDigest ||
    !redAfterDigest ||
    !redExpectedDigest ||
    redAfterDigest === redSeedDigest ||
    (redIgnoredDigest !== undefined && redAfterDigest === redIgnoredDigest)
  ) {
    return red
  }

  const blue = await runBlueWithPaletteRetry(ctx, id, blueSpec, read)

  const redFrames = red.observation?.frames ?? []
  const blueFrames = blue?.observation?.frames ?? []
  const combinedFrames = [...redFrames, ...blueFrames]
  const blueSeedDigest = readbackPlaneDigest(blue, id, "pre-edit seed", BLUE_LABEL_PREFIX)
  const blueAfterDigest = readbackPlaneDigest(blue, id, "post-sequence target", BLUE_LABEL_PREFIX)
  const blueExpectedDigest = readbackPlaneDigest(blue, id, "expected frame", BLUE_LABEL_PREFIX)
  const blueIgnoredDigest = readbackPlaneDigest(blue, id, "ignored-attribute frame", BLUE_LABEL_PREFIX)

  const blueFailedControl =
    !blue ||
    blue.tests?.some((test) => test.status === "probe-invalid") ||
    !blueSeedDigest ||
    !blueAfterDigest ||
    !blueExpectedDigest ||
    blueAfterDigest === blueSeedDigest ||
    (blueIgnoredDigest !== undefined && blueAfterDigest === blueIgnoredDigest)

  const seedAxes = planeRendering(red, id, "pre-edit seed")
  const redAfterAxes = planeRendering(red, id, "post-sequence target")
  const redRefAxes = planeRendering(red, id, "expected frame")
  const blueAfterAxes = planeRendering(blue, id, "post-sequence target", BLUE_LABEL_PREFIX)
  const blueRefAxes = planeRendering(blue, id, "expected frame", BLUE_LABEL_PREFIX)

  const verdict = blueFailedControl
    ? {
        ok: false as const,
        decidedBy: "nearest" as const,
        found: { red: solidFrameColor(redAfterAxes), blue: solidFrameColor(blueAfterAxes) },
        references: {
          first: solidFrameColor(redRefAxes),
          second: solidFrameColor(blueRefAxes),
          seed: solidFrameColor(seedAxes),
          defaultBackground: solidFrameColor(seedAxes),
        },
        distances: {},
        reason: "second (blue) image did not paint a distinct frame above seed/ignored",
      }
    : evaluateTwoColorImages({
        first: { label: "red", afterAxes: redAfterAxes, refAxes: redRefAxes },
        second: { label: "blue", afterAxes: blueAfterAxes, refAxes: blueRefAxes },
        seedAxes,
      })

  const redParsed = (() => {
    try {
      return red.response ? (JSON.parse(red.response) as Record<string, unknown>) : {}
    } catch {
      return {}
    }
  })()
  const response = JSON.stringify({
    ...redParsed,
    blue: {
      seed: blueSeedDigest,
      after: blueAfterDigest,
      expected: blueExpectedDigest,
      ignored: blueIgnoredDigest,
    },
    colorDecision: verdict,
  })

  if (!verdict.ok) {
    const openNote = `${id}: ${THIRD_DISTINCT_FRAME} two-colour nearest-solid-colour check stayed open (${verdict.reason ?? "not nearest"}; found ${JSON.stringify(verdict.found)}, references ${JSON.stringify(verdict.references)})`
    return {
      pass: false,
      response,
      observation: {
        outcome: "inconclusive",
        reason: "insufficient-evidence",
        assertionType: "screenshot",
        ...(red.observation?.screenshotRef ? { screenshotRef: red.observation.screenshotRef } : {}),
        frames: combinedFrames,
        note: openNote,
      },
    }
  }

  const note = `${id}: both red (${verdict.found.red} vs ref ${verdict.references.first}) and blue (${verdict.found.blue} vs ref ${verdict.references.second}) images painted one solid colour strictly nearer (squared RGB) to their own reference than to the other reference or seed ${verdict.references.seed}`
  return {
    pass: true,
    criterionBranch: "nearest-solid-color",
    tests: [{ id: "criterion", status: "supported", assertionRefs: [0] }],
    response,
    observation: {
      outcome: "supported",
      assertionType: "screenshot",
      ...(red.observation?.screenshotRef ? { screenshotRef: red.observation.screenshotRef } : {}),
      frames: combinedFrames,
      note,
    },
    assertions: [
      {
        assertionType: "screenshot",
        kind: "positive",
        expected: `${id}: both red and blue images paint one solid colour strictly nearer (squared RGB) to their own SGR reference than to the other reference, seed, and default background`,
        observed: `decided=nearest found=${JSON.stringify(verdict.found)} references=${JSON.stringify(verdict.references)} distances=${JSON.stringify(verdict.distances)} digests=[${redAfterDigest}, ${redExpectedDigest}, ${blueAfterDigest}, ${blueExpectedDigest}, ${redSeedDigest}]`,
      },
    ],
  }
}
