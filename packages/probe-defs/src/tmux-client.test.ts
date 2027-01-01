/**
 * @failure tmux passes overline and the palette number of an underline color on only to a terminal it knows to take them.
 *   Inside it a right picture stayed open for good, and a picture alone doesn't say whether tmux handed the number on or
 *   drew a color of its own (#34529, @cpo/term 1b22e011).
 * @level l1
 * @consumer sgr.overline and sgr.underline-color-indexed in tmux
 * @testonly none
 */
import { expect, test } from "vitest"
import { sgrProbes } from "./sgr.ts"
import type { CaptureRequest, ObservationFrame, TermProbeSource } from "./types.ts"

type Pane = {
  mux?: "tmux"
  client?: { terminal: string; features: string[] } | null
  /** What the terminal around answers for its palette colors 2 and 6. */
  palette?: Record<string, string>
  /** Rewrites the text attributes of a sample before it is drawn: what this pane does differently. */
  draws?: (attributes: string) => string
}

const GHOSTTY = { terminal: "ghostty 1.4.0", features: ["256", "RGB", "overline", "usstyle"] }
const PALETTE = { 2: "b5b5/bdbd/6868", 6: "8a8a/bebe/b7b7" }

/** Draws a sample of 8 by 16 pixel cells: a stroke per letter, the lines and the swap, in the color of its numbers. */
function picture(attributes: string, text: string) {
  const width = 8 * text.length
  const has = (code: string) => attributes.includes(`\x1b[${code}m`)
  const color = /\x1b\[[35]8:5:(\d+)m/.exec(attributes)?.[1]
  const line = color === undefined ? 200 : 100 + Number(color)
  const rgb = new Uint8Array(3 * width * 16)
  for (let y = 0; y < 16; y++) {
    for (let x = 0; x < width; x++) {
      const stroke = text[Math.floor(x / 8)] !== " " && x % 8 > 2 && x % 8 < 5 && y > 4 && y < 11
      const ink = stroke ? 200 : (has("53") && y === 1) || (has("4") && y === 14) ? line : 0
      rgb.fill(has("7") ? 200 - ink : ink, 3 * (y * width + x), 3 * (y * width + x) + 3)
    }
  }
  return { rgb, digest: `${attributes.replace(/\x1b\[(0|53|4|7|99)?m/g, "$1,").replace("38:5", "58:5")}|${text}` }
}

async function grade(id: string, { mux = "tmux", client = GHOSTTY, palette = PALETTE, draws = (a) => a }: Pane) {
  const writes: string[] = []
  let taken = 0
  const context = {
    kind: "live",
    ...(mux && { mux, insideMultiplexer: true }),
    rows: 24,
    cols: 80,
    now: () => Date.now(),
    write: (text: string) => void writes.push(text),
    readMuxClient: async () => client,
    queryCursorPosition: async () => ({ row: 2, col: 1 }),
    queryWithSentinel: async () => null,
    queryWithSentinelOutcome: async (question: string, pattern: RegExp) => {
      const index = /^\x1b\]4;(\d+);\?/.exec(question)?.[1]
      const answer = index === undefined ? undefined : palette[index as "2"]
      const match = index === undefined ? ["", "16", "8"] : answer && pattern.exec(`\x1b]4;${index};rgb:${answer}\x07`)
      return { match: match || null, reason: match ? "reply" : "sentinel", raw: "", rawBase64: "" }
    },
    capture: async ({ role, label, cells }: CaptureRequest) => {
      const cell = cells?.top === 1
      const painted = writes.findLast((text) => text.startsWith("\x1b[0m\x1b[2J")) ?? ""
      const [, attributes = "", text = ""] = /\x1b\[3;3H((?:\x1b\[[0-9;:]*m)*)([^\x1b]*)/.exec(painted) ?? []
      // A made-up number does nothing, unless the pane says otherwise.
      const drawn = picture(draws(attributes).replaceAll("\x1b[99m", ""), text)
      const shown = cell ? (writes.at(-1)?.split("\x1b[1;1H").at(-1) ?? "") : drawn.digest
      return {
        kind: "pixels",
        role,
        label,
        capturedAt: ++taken,
        ref: `sha256:${String(taken).padStart(64, "0")}`,
        regionDigest: shown,
        pixelsDigest: shown,
        regionRectangle: { x: cell ? 0 : 16, y: cell ? 0 : 32, width: cell ? 8 : 8 * text.length, height: 16 },
        ...(!cell && {
          rendering: { background: "#000000", inkColour: "#c8c8c8", contrast: 200, inkCount: 1, rgb: drawn.rgb },
        }),
      } as unknown as ObservationFrame
    },
  } as unknown as TermProbeSource
  const result = await sgrProbes.find((probe) => probe.id === id)!.term!(context)
  const status = result.observation?.outcome ?? result.tests?.[0]?.status
  return { says: `${status}: ${result.tests?.[0]?.reason ?? result.note}`, result }
}

test.each([
  ["sgr.overline", "overline", /^supported: tmux draws the line when the terminal around it says that it can\.(?:;|$)/],
  ["sgr.underline-color-indexed", "usstyle", /^supported: tmux passes the palette number on when .* takes one\.$/],
] as const)("%s in tmux needs the picture and %s in tmux's own list", async (id, feature, yes) => {
  const { says, result } = await grade(id, {})
  expect(says).toMatch(yes)
  // The record that decides carries tmux's list, whatever the row adds around it.
  expect(JSON.parse(result.assertions![0]!.observed as string).tmuxClient).toEqual(GHOSTTY)
  const other = { terminal: "WezTerm 1", features: GHOSTTY.features.filter((name) => name !== feature) }
  expect((await grade(id, { client: other })).says).toMatch(/^inconclusive: .*WezTerm 1: 256, RGB/)
  expect((await grade(id, { client: null })).says).toMatch(/^inconclusive: .*couldn't be read/)
  // Nothing drawn, or a made-up number that changes the picture: never a Yes.
  const without = (attributes: string) => attributes.replace(/\x1b\[(?:53|58:5:\d+)m/g, "")
  expect((await grade(id, { draws: without })).says).not.toMatch(/^supported/)
  const madeUp = (attributes: string) => attributes.replace("\x1b[99m", "\x1b[7m")
  expect((await grade(id, { draws: madeUp })).says).not.toMatch(/^supported/)
})

test("the palette color counts only where it can't be the fixed color tmux uses itself", async () => {
  const id = "sgr.underline-color-indexed"
  expect(JSON.parse((await grade(id, {})).result.response!).colors).toEqual([
    { index: 2, outer: "181,189,104", tmux: "0,128,0", apart: true },
    { index: 6, outer: "138,190,183", tmux: "0,128,128", apart: true },
  ])
  // Two hex digits are the same scale as four.
  expect((await grade(id, { palette: { 2: "b5/bd/68", 6: "8a/be/b7" } })).says).toMatch(/^supported/)
  for (const palette of [{ ...PALETTE, 6: "0000/8080/8888" }, { 2: PALETTE[2] }]) {
    expect((await grade(id, { palette })).says).toMatch(/^inconclusive: .*aren't clearly different/)
  }
})
