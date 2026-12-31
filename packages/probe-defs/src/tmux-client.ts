/**
 * What tmux passes on only to a terminal it knows to take it (#34529, @cpo/term 1b22e011). tmux recognizes the terminal
 * around it by its version answer and gives it a list of features. Overline and the palette number of an underline color
 * are on that list for some terminals and not for others, so a Yes needs the picture and tmux's own list of this run.
 */
import type { ProbeCallbackResult, TermProbeSource } from "./types.ts"

const ROWS = {
  "sgr.overline": {
    feature: "overline",
    note: "tmux draws the line when the terminal around it says that it can.",
  },
  "sgr.underline-color-indexed": {
    feature: "usstyle",
    note: "tmux passes the palette number on when the terminal around it says that it takes one.",
  },
} as const

/** tmux 3.8a's own colors for these palette numbers (colour.c, colour_256toRGB), used where the number can't go on. */
const TMUX_OWN: readonly (readonly [index: number, rgb: readonly [number, number, number]])[] = [
  [2, [0, 128, 0]],
  [6, [0, 128, 128]],
]
/** How far apart two colors are in at least one of red, green and blue, out of 255, to count as clearly different. */
const CLEARLY_APART = 32

/** The outer terminal's color for a palette number, which tmux asks it for, and its distance from tmux's own. */
async function paletteColors(ctx: TermProbeSource) {
  const colors: { index: number; outer: string | null; tmux: string; apart: boolean }[] = []
  for (const [index, own] of TMUX_OWN) {
    const pattern = new RegExp(`\\x1b\\]4;${index};rgb:([0-9a-f]{1,4})/([0-9a-f]{1,4})/([0-9a-f]{1,4})`, "i")
    const { match } = await ctx.queryWithSentinelOutcome(`\x1b]4;${index};?\x07`, pattern)
    const outer = match?.slice(1, 4).map((part) => Math.round((parseInt(part, 16) / (16 ** part.length - 1)) * 255))
    colors.push({
      index,
      outer: outer?.join(",") ?? null,
      tmux: own.join(","),
      apart: outer !== undefined && outer.some((value, channel) => Math.abs(value - own[channel]!) >= CLEARLY_APART),
    })
  }
  return colors
}

/** A Yes from a picture inside tmux, with tmux's own list of this terminal's features; without it the row stays open. */
export async function throughTmux<Result extends ProbeCallbackResult>(
  ctx: TermProbeSource,
  id: keyof typeof ROWS,
  result: Result,
): Promise<Result | ProbeCallbackResult> {
  if (ctx.mux !== "tmux" || result.observation?.outcome !== "supported") return result
  const { feature, note } = ROWS[id]
  const client = (await ctx.readMuxClient?.()) ?? null
  const colors = id === "sgr.underline-color-indexed" ? await paletteColors(ctx) : undefined
  const response = JSON.stringify({
    ...(result.response !== undefined && { picture: JSON.parse(result.response) as unknown }),
    tmuxClient: client,
    ...(colors && { colors }),
  })
  const missing = !client?.features.includes(feature)
    ? `tmux's own list for the terminal around it doesn't name "${feature}" (${client ? `${client.terminal}: ${client.features.join(", ")}` : "it couldn't be read"})`
    : colors?.some(({ apart }) => !apart)
      ? "the terminal's palette colors aren't clearly different from the fixed colors tmux uses itself, or it didn't name them"
      : undefined
  if (missing !== undefined) {
    const reason = `${id}: the picture is right, but ${missing}`
    return {
      pass: false,
      response,
      tests: [{ id: "attribute", status: "probe-todo", reason }],
      observation: { ...result.observation, outcome: "inconclusive", reason: "insufficient-evidence", note: reason },
    }
  }
  return {
    ...result,
    note,
    response,
    observation: { ...result.observation, note },
    ...(result.assertions && { assertions: result.assertions.map((entry) => ({ ...entry, observed: response })) }),
  }
}
