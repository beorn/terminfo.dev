import type { CaptureRenderingAxes } from "./types.ts"

export type RgbTriple = readonly [number, number, number]

/** Parse a six-digit `#rrggbb` hex colour, or return undefined when malformed. */
export function parseHexRgb(hex: string | undefined): RgbTriple | undefined {
  if (typeof hex !== "string" || !/^#[0-9a-f]{6}$/i.test(hex)) return undefined
  return [
    Number.parseInt(hex.slice(1, 3), 16),
    Number.parseInt(hex.slice(3, 5), 16),
    Number.parseInt(hex.slice(5, 7), 16),
  ]
}

/** Exact integer squared RGB distance over R, G, B (#34529 Piece 33 note 4). */
export function rgbSquaredDistance(a: RgbTriple, b: RgbTriple): number {
  const dr = a[0] - b[0]
  const dg = a[1] - b[1]
  const db = a[2] - b[2]
  return dr * dr + dg * dg + db * db
}

/**
 * The single solid colour of a cropped pixel frame, or undefined when the area is not one solid colour
 * (for example, when an app printed image bytes as text or left glyphs in the crop).
 */
export function solidFrameColor(axes: CaptureRenderingAxes | undefined): string | undefined {
  if (!axes || axes.inkCount !== 0) return undefined
  const lower = axes.background.toLowerCase()
  return parseHexRgb(lower) ? lower : undefined
}

export interface NearestColorCheck {
  readonly ok: boolean
  readonly found: string | undefined
  readonly expected: string | undefined
  readonly distances: Readonly<Record<string, number>>
  readonly nearestLabel: string | undefined
  readonly reason?: string
}

/**
 * True only when `foundAxes` is ONE solid colour, differs from every entry in `mustDifferFrom`, and has
 * strictly smaller squared RGB distance to `expectedAxes` than to every competitor (ties stay open).
 */
export function checkNearestSolidColor(input: {
  readonly foundAxes: CaptureRenderingAxes | undefined
  readonly expectedLabel: string
  readonly expectedAxes: CaptureRenderingAxes | undefined
  readonly competitors: readonly { readonly label: string; readonly color: string | undefined }[]
  readonly mustDifferFrom?: readonly string[]
}): NearestColorCheck {
  const found = solidFrameColor(input.foundAxes)
  const expected = solidFrameColor(input.expectedAxes)
  if (!found) {
    return {
      ok: false,
      found: undefined,
      expected,
      distances: {},
      nearestLabel: undefined,
      reason:
        input.foundAxes === undefined
          ? "captured area carried no colour axes"
          : `captured area is not one solid colour (inkCount=${input.foundAxes.inkCount}, bg=${input.foundAxes.background})`,
    }
  }
  if (!expected) {
    return {
      ok: false,
      found,
      expected: undefined,
      distances: {},
      nearestLabel: undefined,
      reason: `${input.expectedLabel} reference is not one solid colour`,
    }
  }
  for (const disallowed of input.mustDifferFrom ?? []) {
    if (found === disallowed.toLowerCase()) {
      return {
        ok: false,
        found,
        expected,
        distances: {},
        nearestLabel: undefined,
        reason: `found colour ${found} equals the seed`,
      }
    }
  }
  const foundRgb = parseHexRgb(found)!
  const expectedRgb = parseHexRgb(expected)!
  const expectedDist = rgbSquaredDistance(foundRgb, expectedRgb)
  const distances: Record<string, number> = { [input.expectedLabel]: expectedDist }
  let bestDist = expectedDist
  let nearestLabel: string | undefined = input.expectedLabel
  let tied = false

  for (const competitor of input.competitors) {
    const compRgb = parseHexRgb(competitor.color)
    if (!compRgb) {
      return {
        ok: false,
        found,
        expected,
        distances,
        nearestLabel: undefined,
        reason: `competitor colour ${competitor.label} is absent or not solid`,
      }
    }
    const dist = rgbSquaredDistance(foundRgb, compRgb)
    distances[competitor.label] = dist
    if (dist < bestDist) {
      bestDist = dist
      nearestLabel = competitor.label
      tied = false
    } else if (dist === bestDist && competitor.label !== nearestLabel) {
      tied = true
    }
  }

  if (tied) {
    return {
      ok: false,
      found,
      expected,
      distances,
      nearestLabel: undefined,
      reason: `found ${found} tied on squared RGB distance (${expectedDist})`,
    }
  }
  if (nearestLabel !== input.expectedLabel) {
    return {
      ok: false,
      found,
      expected,
      distances,
      nearestLabel,
      reason: `found ${found} is nearer to ${nearestLabel} (${bestDist}) than to ${input.expectedLabel} (${expectedDist})`,
    }
  }
  return {
    ok: true,
    found,
    expected,
    distances,
    nearestLabel: input.expectedLabel,
  }
}

export interface TwoColorImageRecord {
  readonly ok: boolean
  readonly decidedBy: "nearest"
  readonly found: Readonly<Record<string, string | undefined>>
  readonly references: {
    readonly first: string | undefined
    readonly second: string | undefined
    readonly seed: string | undefined
    readonly defaultBackground: string | undefined
  }
  readonly distances: Readonly<Record<string, Readonly<Record<string, number>>>>
  readonly reason?: string
}

/**
 * Piece 33 rule a): two images of distinct colours, each verified as ONE solid colour that differs from the
 * seed and is strictly nearer (squared RGB distance) to its own reference than to the other image's reference,
 * the seed, and the default background. Both must pass; only one = open. Never produces a No.
 */
export function evaluateTwoColorImages(input: {
  readonly first: {
    readonly label: string
    readonly afterAxes: CaptureRenderingAxes | undefined
    readonly refAxes: CaptureRenderingAxes | undefined
  }
  readonly second: {
    readonly label: string
    readonly afterAxes: CaptureRenderingAxes | undefined
    readonly refAxes: CaptureRenderingAxes | undefined
  }
  readonly seedAxes: CaptureRenderingAxes | undefined
  readonly defaultBackgroundAxes?: CaptureRenderingAxes | undefined
}): TwoColorImageRecord {
  const seed = solidFrameColor(input.seedAxes)
  const defaultBackground = solidFrameColor(input.defaultBackgroundAxes ?? input.seedAxes)
  const firstRef = solidFrameColor(input.first.refAxes)
  const secondRef = solidFrameColor(input.second.refAxes)
  const firstFound = solidFrameColor(input.first.afterAxes)
  const secondFound = solidFrameColor(input.second.afterAxes)
  const references = { first: firstRef, second: secondRef, seed, defaultBackground }
  const found = { [input.first.label]: firstFound, [input.second.label]: secondFound }

  if (!seed || !defaultBackground) {
    return {
      ok: false,
      decidedBy: "nearest",
      found,
      references,
      distances: {},
      reason: "seed or default background is not one solid colour",
    }
  }
  if (!firstRef || !secondRef || firstRef === secondRef) {
    return {
      ok: false,
      decidedBy: "nearest",
      found,
      references,
      distances: {},
      reason: "the two image references are missing or identical",
    }
  }

  const firstCheck = checkNearestSolidColor({
    foundAxes: input.first.afterAxes,
    expectedLabel: `${input.first.label}Reference`,
    expectedAxes: input.first.refAxes,
    competitors: [
      { label: `${input.second.label}Reference`, color: secondRef },
      { label: "seed", color: seed },
      { label: "defaultBackground", color: defaultBackground },
    ],
    mustDifferFrom: [seed],
  })
  const secondCheck = checkNearestSolidColor({
    foundAxes: input.second.afterAxes,
    expectedLabel: `${input.second.label}Reference`,
    expectedAxes: input.second.refAxes,
    competitors: [
      { label: `${input.first.label}Reference`, color: firstRef },
      { label: "seed", color: seed },
      { label: "defaultBackground", color: defaultBackground },
    ],
    mustDifferFrom: [seed],
  })
  const distances = {
    [input.first.label]: firstCheck.distances,
    [input.second.label]: secondCheck.distances,
  }

  if (!firstCheck.ok || !secondCheck.ok) {
    const why = [
      !firstCheck.ok ? `${input.first.label}: ${firstCheck.reason ?? "not nearest"}` : undefined,
      !secondCheck.ok ? `${input.second.label}: ${secondCheck.reason ?? "not nearest"}` : undefined,
    ]
      .filter(Boolean)
      .join("; ")
    return { ok: false, decidedBy: "nearest", found, references, distances, reason: why }
  }
  if (firstCheck.found === secondCheck.found) {
    return {
      ok: false,
      decidedBy: "nearest",
      found,
      references,
      distances,
      reason: `both images painted the same colour (${firstCheck.found})`,
    }
  }
  return { ok: true, decidedBy: "nearest", found, references, distances }
}

export interface NearestErasedColorRecord {
  readonly ok: boolean
  readonly decidedBy: "nearest"
  readonly found: string | undefined
  readonly references: {
    readonly setBackground: string | undefined
    readonly defaultBackground: string | undefined
    readonly seedBackground: string | undefined
    readonly seedInk: string | undefined
    readonly defaultCommandAfter: string | undefined
  }
  readonly distances: Readonly<Record<string, number>>
  readonly reason?: string
}

/**
 * Piece 33 rule b): erased cells have ONE solid colour, strictly nearer (squared RGB distance) to the set
 * background than to the default background and to the seed, and the same command WITHOUT a set background
 * gave the default background in the same run. Never produces a No.
 */
export function evaluateNearestErasedColor(input: {
  readonly afterAxes: CaptureRenderingAxes | undefined
  readonly expectedAxes: CaptureRenderingAxes | undefined
  readonly defaultBackgroundAxes: CaptureRenderingAxes | undefined
  readonly seedAxes: CaptureRenderingAxes | undefined
  readonly defaultCommandAfterAxes: CaptureRenderingAxes | undefined
  readonly defaultCommandMatchesDefaultBackground: boolean
}): NearestErasedColorRecord {
  const found = solidFrameColor(input.afterAxes)
  const setBackground = solidFrameColor(input.expectedAxes)
  const defaultBackground = solidFrameColor(input.defaultBackgroundAxes)
  const defaultCommandAfter = solidFrameColor(input.defaultCommandAfterAxes)
  const seedBackground = input.seedAxes?.background?.toLowerCase()
  const seedInk = input.seedAxes?.inkColour?.toLowerCase()
  const references = { setBackground, defaultBackground, seedBackground, seedInk, defaultCommandAfter }

  if (!input.defaultCommandMatchesDefaultBackground) {
    return {
      ok: false,
      decidedBy: "nearest",
      found,
      references,
      distances: {},
      reason: `same command without a set background did not produce the default background (${defaultCommandAfter ?? "non-solid"} vs ${defaultBackground ?? "missing"})`,
    }
  }
  if (!input.seedAxes) {
    return {
      ok: false,
      decidedBy: "nearest",
      found,
      references,
      distances: {},
      reason: "seed frame carried no colour axes",
    }
  }
  if (!setBackground || !defaultBackground || setBackground === defaultBackground) {
    return {
      ok: false,
      decidedBy: "nearest",
      found,
      references,
      distances: {},
      reason: "set background and default background are missing or identical",
    }
  }

  // When the seed has written text on the set background (e.g. `\x1b[42mXXXXX`), the seed's background IS the set
  // background; `after` being solid (`inkCount === 0`) proves the text was erased, and the seed's ink colour is the
  // seed competitor. When the seed is itself solid, its solid colour is a competitor and must differ from `found`.
  const seedIsSolid = input.seedAxes.inkCount === 0
  const competitors = [
    { label: "defaultBackground", color: defaultBackground },
    seedIsSolid ? { label: "seed", color: seedBackground } : { label: "seedInk", color: seedInk },
  ]
  const check = checkNearestSolidColor({
    foundAxes: input.afterAxes,
    expectedLabel: "setBackground",
    expectedAxes: input.expectedAxes,
    competitors,
    ...(seedIsSolid && seedBackground ? { mustDifferFrom: [seedBackground] } : {}),
  })

  return {
    ok: check.ok,
    decidedBy: "nearest",
    found: check.found,
    references,
    distances: check.distances,
    ...(check.reason ? { reason: check.reason } : {}),
  }
}

export interface NearestReverseVideoRecord {
  readonly ok: boolean
  readonly decidedBy: "nearest"
  readonly found: {
    readonly on: string | undefined
    readonly off: string | undefined
  }
  readonly references: {
    readonly swapped: string | undefined
    readonly normal: string | undefined
  }
  readonly distances: Readonly<Record<string, number>>
  readonly reason?: string
}

/**
 * Piece 33 / Piece 46 Step 3 rule for reverse video (DECSCNM): two pictures —
 * (1) with mode 5 on, the blank crop is ONE solid colour strictly nearer (squared RGB) to the SGR 7 swapped
 *     reference than to the normal background and distinct from normal;
 * (2) after turning mode 5 back off, the crop returns to the normal background in the same run.
 * Ties, non-solid crops, and unreturned screens stay Open; never produces a No.
 */
export function evaluateNearestReverseVideo(input: {
  readonly afterAxes: CaptureRenderingAxes | undefined
  readonly expectedAxes: CaptureRenderingAxes | undefined
  readonly normalAxes: CaptureRenderingAxes | undefined
  readonly seedAxes: CaptureRenderingAxes | undefined
  readonly offAfterAxes: CaptureRenderingAxes | undefined
  readonly offMatchesNormal: boolean
}): NearestReverseVideoRecord {
  const on = solidFrameColor(input.afterAxes)
  const off = solidFrameColor(input.offAfterAxes)
  const swapped = solidFrameColor(input.expectedAxes)
  const normal = solidFrameColor(input.normalAxes)
  const seed = solidFrameColor(input.seedAxes)
  const found = { on, off }
  const references = { swapped, normal }

  if (!input.offMatchesNormal) {
    return {
      ok: false,
      decidedBy: "nearest",
      found,
      references,
      distances: {},
      reason: `turning reverse video off did not return to the normal colour (${off ?? "non-solid"} vs ${normal ?? "missing"})`,
    }
  }
  if (!swapped || !normal || !seed || swapped === normal) {
    return {
      ok: false,
      decidedBy: "nearest",
      found,
      references,
      distances: {},
      reason: "swapped and normal references are missing, non-solid, or identical",
    }
  }
  const check = checkNearestSolidColor({
    foundAxes: input.afterAxes,
    expectedLabel: "swapped",
    expectedAxes: input.expectedAxes,
    competitors: [
      { label: "normal", color: normal },
      ...(seed !== normal ? [{ label: "seed", color: seed }] : []),
    ],
    mustDifferFrom: [normal, seed],
  })
  return {
    ok: check.ok,
    decidedBy: "nearest",
    found,
    references,
    distances: check.distances,
    ...(check.reason ? { reason: check.reason } : {}),
  }
}
