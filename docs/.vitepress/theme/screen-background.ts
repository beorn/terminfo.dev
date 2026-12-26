/** The color most of a screenshot has: the terminal's own background. */
export function mostCommonColor(rgba: ArrayLike<number>): { r: number; g: number; b: number } | undefined {
  const seen = new Map<number, number>()
  for (let i = 0; i + 3 < rgba.length; i += 4) {
    const color = (rgba[i]! << 16) | (rgba[i + 1]! << 8) | rgba[i + 2]!
    seen.set(color, (seen.get(color) ?? 0) + 1)
  }
  let best: number | undefined
  let most = 0
  for (const [color, count] of seen) {
    if (count <= most) continue
    best = color
    most = count
  }
  return best === undefined ? undefined : { r: best >> 16, g: (best >> 8) & 255, b: best & 255 }
}

/** On a light color the strip's own words are dark. */
export function isLight(color: { r: number; g: number; b: number }): boolean {
  return 0.299 * color.r + 0.587 * color.g + 0.114 * color.b > 140
}

export interface ScreenBackground {
  readonly color: string
  readonly light: boolean
}

const known = new Map<string, Promise<ScreenBackground | undefined>>()

async function readBackground(url: string): Promise<ScreenBackground | undefined> {
  const shot = new Image()
  shot.src = url
  await shot.decode()
  const canvas = document.createElement("canvas")
  canvas.width = Math.min(shot.naturalWidth, 200)
  canvas.height = Math.min(shot.naturalHeight, 150)
  const context = canvas.getContext("2d", { willReadFrequently: true })
  if (!context) return undefined
  // Whole pixels only: a blended one would be a color the terminal never drew.
  context.imageSmoothingEnabled = false
  context.drawImage(shot, 0, 0, canvas.width, canvas.height)
  const color = mostCommonColor(context.getImageData(0, 0, canvas.width, canvas.height).data)
  return color && { color: `rgb(${color.r}, ${color.g}, ${color.b})`, light: isLight(color) }
}

/** The background of a full screenshot, read in the visitor's browser, once per picture. */
export function screenBackground(url: string): Promise<ScreenBackground | undefined> {
  const before = known.get(url)
  if (before) return before
  const found = readBackground(url).catch((error: unknown) => {
    console.warn(`The strip keeps its black background: ${url} could not be read`, error)
    return undefined
  })
  known.set(url, found)
  return found
}
