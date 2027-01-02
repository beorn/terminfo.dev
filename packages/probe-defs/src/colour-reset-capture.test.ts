/**
 * @failure An OSC colour reset row decides from an unchanged query although the query can be answered by
 *   something other than the program under test: a painted set the program's own cells show ignored is
 *   published as Unsupported, and one the app applied only to its panes as a failed run. The painted cells
 *   decide when they can; without them the row stays To do.
 * @level l1
 * @consumer Text colour reset and the foreground stack on pixel and text arms.
 * @testonly none
 */
import { createHash } from "node:crypto"
import { expect, test } from "vitest"
import { COLOUR_NOT_CHANGED_FIRST, NO_COLOUR_TO_RESET } from "./extensions.ts"
import { ALL_PROBES } from "./index.ts"
import { inertLibProbeSource } from "./testing/group-harness.ts"
import type { CaptureRequest, ObservationFrame, TermProbeSource } from "./types.ts"

const RESET_ROW = "extensions.osc110-reset-fg"
const digest = (seed: string) => `sha256:${createHash("sha256").update(seed).digest("hex")}`
const START = "rgb:aa/aa/aa"
const reply = /\x1b\]10;(rgb:[0-9a-f]{1,4}\/[0-9a-f]{1,4}\/[0-9a-f]{1,4})(?:\x07|\x1b\\)/i

/**
 * A terminal that answers the OSC 10 query with the colour it already had, whatever the program set —
 * the "queried elsewhere" subject. Its screen still paints: the painted cells carry the colour that was
 * in effect when XX was written, so the set is visible on the program's own panes even though the query
 * never moves. `took` says whether the OSC 10 set reaches that paint.
 */
function paintedTerminal(took: boolean | "other-colour") {
  let sgr: string | null = null
  let osc = "default"
  let paints = 0
  const writes: string[] = []
  const requests: CaptureRequest[] = []
  let paintedWith = "default"
  const token = /\x1b\[38;5;12m|\x1b\[0m|\x1b\]10;rgb:12\/34\/56\x07|\x1b\]110\x07|XX/g
  const write = (text: string) => {
    writes.push(text)
    // Bytes take effect in the order they arrive: the colour in force when XX lands is what the cell keeps.
    for (const piece of text.match(token) ?? []) {
      if (piece === "\x1b[38;5;12m") sgr = "12"
      else if (piece === "\x1b[0m") sgr = null
      else if (piece === "\x1b]110\x07") osc = "default"
      else if (piece === "\x1b]10;rgb:12/34/56\x07") {
        // "other-colour": the set paints, but a colour that is neither the start nor the reference (Zellij 0.46.0).
        if (took === "other-colour") osc = "123456"
        else if (took) osc = "12"
      } else paintedWith = sgr ?? osc
    }
    if (/\x1b\[\d+;\d+H[ 0-9]$/.test(text)) paints += 1
    if (text.includes("XX")) paints += 1
  }
  return {
    writes,
    requests,
    write,
    // The witness is the painted cell: it changes with every paint, never with the query.
    witness: () => digest(`witness:${paints}`),
    region: () => digest(`region:${paintedWith}`),
  }
}

/** The cells that only get text behind the reset, as the bytes so far leave them. */
function laterCells(writes: readonly string[]): string {
  const sent = writes.join("")
  return digest(`later:${sent.lastIndexOf("NEW") > sent.lastIndexOf("\x1b[2J")}`)
}

function source(
  model: ReturnType<typeof paintedTerminal> & { later?: () => string },
  kind: "pixels" | "text-cells",
  colourReply: () => string = () => `\x1b]10;${START}\x07`,
): TermProbeSource {
  const isWitness = (request: CaptureRequest) =>
    request.cells !== undefined &&
    request.cells.top === request.cells.bottom &&
    request.cells.left === request.cells.right
  let taken = 0
  const capture = async (request: CaptureRequest): Promise<ObservationFrame> => {
    model.requests.push(request)
    taken += 1
    const single = isWitness(request)
    return {
      role: request.role,
      label: request.label,
      capturedAt: taken,
      ref: digest(`${request.label}#${taken}`),
      regionDigest: single ? model.witness() : model.region(),
      pixelsDigest: digest(`window:${single ? model.witness() : model.region()}`),
      ...(request.controlCells && { controlRegionDigest: (model.later ?? (() => laterCells(model.writes)))() }),
    }
  }
  const ctx = {
    kind: "live",
    now: () => Date.now(),
    cols: 80,
    rows: 24,
    write: model.write,
    queryCursorPosition: async () => null,
    measureRenderedWidth: async () => ({ kind: "no-reply", step: "sample" }) as const,
    query: async () => null,
    queryWithSentinel: async () => null,
    queryOutcome: async () => ({ match: null, reason: "timeout", raw: "", rawBase64: "" }),
    // Geometry answers the pixel report the arm needs; every other query gets the unchanged colour.
    queryWithSentinelOutcome: async (sequence: string, pattern?: RegExp) => {
      if (sequence === "\x1b[16t")
        return { match: ["6;20;8", "20", "8"], reason: "reply", raw: sequence, rawBase64: "" }
      if (sequence === "\x1b[14t")
        return { match: ["4;480;640", "480", "640"], reason: "reply", raw: sequence, rawBase64: "" }
      const raw = colourReply()
      return { match: (pattern ?? reply).exec(raw), reason: "reply", raw, rawBase64: btoa(raw) }
    },
    captureKind: kind,
    ...(kind === "text-cells" ? { cells: capture } : { capture }),
  } as unknown as TermProbeSource
  return ctx
}

test("#44175: a query answered elsewhere with painted cells that took is to do, never Untestable", async () => {
  const read = ALL_PROBES.find((entry) => entry.id === RESET_ROW)?.term
  if (!read) throw new Error(`${RESET_ROW} has no term arm`)
  const model = paintedTerminal(true)
  const result = await read(source(model, "pixels"))
  // The painted witness decided: the set took, so the row is to do, never Untestable (no setup).
  expect(result.tests).toBeUndefined()
  expect(result.notTested).toEqual({
    reason: "no-semantic-observable",
    noObservable: expect.stringContaining("Open: OSC 10 colour setup was not proved absent"),
  })
  // The verdict came from the painted region and its paint witness, not from the query.
  const regions = model.requests.map((request) => request.cells).filter((cells) => cells !== undefined)
  expect(regions).toContainEqual({ top: 3, left: 2, bottom: 3, right: 3 })
  expect(model.requests.length).toBeGreaterThan(0)
})

test("a query answered elsewhere with painted cells that did nothing is Untestable (no setup)", async () => {
  const read = ALL_PROBES.find((entry) => entry.id === RESET_ROW)?.term
  if (!read) throw new Error(`${RESET_ROW} has no term arm`)
  const model = paintedTerminal(false)
  const result = await read(source(model, "pixels"))
  expect(result.observation).toBeUndefined()
  expect(result.tests).toEqual([expect.objectContaining({ status: "untestable", reason: NO_COLOUR_TO_RESET })])
  // Nothing changed, so nothing has to be shown back: the made-up control is painted once, not again as a proof.
  expect(model.writes.filter((text) => text.includes("\x1b]7110;"))).toHaveLength(1)
})

test("a text-only arm keeps the set unproved and stays To do", async () => {
  const read = ALL_PROBES.find((entry) => entry.id === RESET_ROW)?.term
  if (!read) throw new Error(`${RESET_ROW} has no term arm`)
  const model = paintedTerminal(true)
  const result = await read(source(model, "text-cells"))
  expect(result.tests).toEqual([
    expect.objectContaining({ status: "probe-todo", reason: expect.stringContaining(COLOUR_NOT_CHANGED_FIRST) }),
  ])
  expect(model.requests).toEqual([])
})

test("#44175: a set that paints a third colour is to do, never probe-invalid (Zellij 0.46.0 OSC 104)", async () => {
  const read = ALL_PROBES.find((entry) => entry.id === RESET_ROW)?.term
  if (!read) throw new Error(`${RESET_ROW} has no term arm`)
  const result = await read(source(paintedTerminal("other-colour"), "pixels"))
  // after != seed: the set changed the painted sample, so setup is not absent; it is to do, not a failed run.
  expect(result.tests?.some((t) => t.status === "probe-invalid") ?? false).toBe(false)
  expect(result.notTested).toEqual({
    reason: "no-semantic-observable",
    noObservable: expect.stringContaining("Open: OSC 10 colour setup was not proved absent"),
  })
})

test("a third colour after OSC 110 gives no result in a query-only library", async () => {
  const probe = ALL_PROBES.find((entry) => entry.id === RESET_ROW)
  if (!probe?.lib) throw new Error(`${RESET_ROW} requires a library callback`)
  const seed = "rgb:aa/bb/cc"
  const third = "rgb:12/34/56"
  let colour = START
  const write = (sequence: string) => {
    if (sequence === "\x1b]110\x07") colour = third
    if (sequence === `\x1b]10;${seed}\x07`) colour = seed
    if (sequence === `\x1b]10;${START}\x07`) colour = START
  }
  const respond = () => `\x1b]10;${colour}\x07`
  const result = await probe.lib({ ...inertLibProbeSource(), feed: write, feedCapture: respond })
  expect(result.observation?.outcome).not.toBe("unsupported")
  expect(result.tests ?? []).toContainEqual(expect.objectContaining({ status: "probe-todo" }))
})

const PALETTE_ROW = "extensions.osc104-reset-palette"
const BACKGROUND_AT_START = "rgb:00/00/00"
const REFERENCE = "rgb:12/34/56"

/**
 * The Windows console shape (@cpo/term 2026-12-24): palette entry 0 IS the window background, and its OSC 104 is
 * not implemented, so a set on entry 0 repaints the whole window and nothing puts it back. Every other entry is
 * just an entry. The console layer also answers the OSC 4 query itself, with the colour entry 0 still had.
 */
function conhostTerminal(setReadsAsReference = true, resetWorks = false) {
  const palette = new Map<number, string>([[0, BACKGROUND_AT_START]])
  let paintedWith = "default"
  const writes: string[] = []
  const requests: CaptureRequest[] = []
  const setEntries: number[] = []
  let paints = 0
  // The reference sample is the ink SGR colour 12 shows: a palette entry set to that same rgb reads as it.
  const inkOf = (entry: number) => {
    const colour = palette.get(entry)
    if ((colour === REFERENCE && setReadsAsReference) || (colour === undefined && entry === 12)) return "12"
    return colour ?? `entry-${entry}`
  }
  let ink = "default"
  const token =
    /\x1b\]4;(\d+);(rgb:[0-9a-f]{1,4}\/[0-9a-f]{1,4}\/[0-9a-f]{1,4})\x07|\x1b\]104(?:;\d+)?\x07|\x1b\[38;5;(\d+)m|\x1b\[0m|XX/g
  const write = (text: string) => {
    writes.push(text)
    for (const piece of text.matchAll(token)) {
      const [whole, entry, colour, painted] = piece
      if (entry !== undefined && colour !== undefined) {
        setEntries.push(Number(entry))
        palette.set(Number(entry), colour)
      } else if (whole.startsWith("\x1b]104")) {
        // Not implemented here: the reset writes nothing, which is why entry 0's paint would stay.
        if (resetWorks) palette.delete(240)
      } else if (painted !== undefined) ink = inkOf(Number(painted))
      else if (whole === "\x1b[0m") ink = "default"
      // The cell keeps the ink in force when XX lands, not the ink a later reset leaves behind.
      else paintedWith = ink
    }
    // The witness advances on every paint, the one-cell sentinel digit included.
    if (text.includes("XX")) paints += 1
    if (/\x1b\[\d+;\d+H[ 0-9]$/.test(text)) paints += 1
  }
  return {
    writes,
    requests,
    write,
    setEntries,
    // The window background entry 0 holds now: the leak a conhost run carries into its later probes.
    background: () => palette.get(0),
    witness: () => digest(`witness:${paints}`),
    region: () => digest(`region:${paintedWith}/bg:${palette.get(0)}`),
  }
}

test("#44175: on a console whose entry 0 is the window background and whose OSC 104 does nothing, the row leaves no colour behind", async () => {
  const read = ALL_PROBES.find((entry) => entry.id === PALETTE_ROW)?.term
  if (!read) throw new Error(`${PALETTE_ROW} has no term arm`)
  const model = conhostTerminal()
  // The console layer answers the query itself and never moves: the unchanged queried colour is the conhost shape.
  const result = await read(source(model, "pixels", () => `\x1b]4;0;${BACKGROUND_AT_START}\x07`))
  // The set is still proved by painted cells, so the row is to do rather than Untestable.
  expect(result.notTested).toEqual({
    reason: "no-semantic-observable",
    noObservable: expect.stringContaining("Open: OSC 4 colour setup was not proved absent"),
  })
  // And the run ends with the window background it started with: the sample never touched entry 0.
  expect(model.background()).toBe(BACKGROUND_AT_START)
  // The sample was entry 240 throughout, and the row's own exchange put entry 0 back after its ignored reset.
  expect(model.setEntries).toContain(240)
})

const OPEN_10 = "Open: OSC 10 colour setup was not proved absent"
const TEXT_ROWS = [RESET_ROW, "extensions.osc30001-color-stack-push", "extensions.osc30101-color-stack-pop"]

/** A console that answers no colour question. `reset` says whether its OSC 110 puts the default text back. */
function silentTextConsole(reset: boolean, stack: "ignored" | "works" | "stale" | "blind" = "ignored") {
  let osc = "default"
  let glyph = " "
  let saved: string | undefined
  let earlier = osc
  let sgr: string | null = null
  let paints = 0
  let paintedWith = "default"
  const writes: string[] = []
  const requests: CaptureRequest[] = []
  const token = /\x1b\[38;5;12m|\x1b\[0m|\x1b\]10;(rgb:[0-9a-f/]+)\x07|\x1b\]110\x07|\x1b\]30[01]01\x1b\\|XX/g
  return {
    writes,
    requests,
    text: () => osc,
    write(text: string) {
      writes.push(text)
      for (const [piece, colour] of text.matchAll(token)) {
        if (colour !== undefined) {
          earlier = osc
          if (stack !== "blind" || !saved) osc = colour
        } else if (piece === "\x1b]30001\x1b\\") {
          if (stack !== "ignored") saved = stack === "stale" && osc !== REFERENCE ? earlier : osc
        } else if (piece === "\x1b]30101\x1b\\") {
          osc = saved ?? osc
          saved = undefined
        } else if (piece === "\x1b]110\x07") osc = reset ? "default" : osc
        else if (piece === "XX") paintedWith = sgr ?? osc
        else sgr = piece === "\x1b[0m" ? null : "12"
      }
      const paint = /\x1b\[1;1H([ 0-9])(?:-[a-f0-9]{24})?$/.exec(text)
      if (paint) glyph = paint[1]!
      if (text.includes("XX")) paints += 1
    },
    witness: () => digest(`witness:${paints}:${glyph}`),
    region: () => digest(`region:${paintedWith}`),
  }
}

async function runTextRow(
  id: string,
  model: ReturnType<typeof silentTextConsole> & { later?: () => string },
  answer = "",
  insideMultiplexer = false,
  rectangle?: () => { x: number; y: number; width: number; height: number },
) {
  const read = ALL_PROBES.find((entry) => entry.id === id)?.term
  if (!read) throw new Error(`${id} has no term arm`)
  const refused: string[] = []
  const ctx = Object.assign(
    source(model, "pixels", () => answer),
    { insideMultiplexer },
  )
  if (id.startsWith("extensions.osc30")) rectangle ??= () => ({ x: 16, y: 40, width: 16, height: 20 })
  if (rectangle) {
    const capture = ctx.capture!
    ctx.capture = async (request) => ({ ...(await capture(request)), regionRectangle: rectangle() })
  }
  const answering = ctx.queryWithSentinelOutcome
  ctx.queryWithSentinelOutcome = async (...args) => {
    const outcome = await answering(...args)
    return outcome.match ? outcome : { ...outcome, reason: "sentinel" }
  }
  ctx.refuseLaterCaptures = (reason) => refused.push(reason)
  return { result: await read(ctx), refused }
}

test.each(TEXT_ROWS)("#44175: %s on a silent console that ignores OSC 110 refuses every later picture", async (id) => {
  const model = silentTextConsole(false)
  const { result, refused } = await runTextRow(id, model)
  expect(model.text()).toBe(id === RESET_ROW ? REFERENCE : "rgb:2d/e0/31")
  expect(refused).toEqual([expect.stringContaining("the picture of default text differs")])
  expect(result.observation?.outcome).toBe("unsupported")
})

test.each(TEXT_ROWS)("#44175: %s on a silent console whose OSC 110 works refuses nothing", async (id) => {
  const model = silentTextConsole(true)
  const { result, refused } = await runTextRow(id, model)
  expect(model.text()).toBe("default")
  expect(refused).toEqual([])
  if (id === RESET_ROW) expect(result.tests).toEqual([expect.objectContaining({ id: "reset", status: "supported" })])
  else expect(result.observation?.outcome).toBe("unsupported")
})

test.each(TEXT_ROWS.slice(1))("%s reads both stack operations on a silent console", async (id) => {
  const model = silentTextConsole(true, "works")
  const { result, refused } = await runTextRow(id, model)
  expect(model.text()).toBe("default")
  expect(refused).toEqual([])
  expect(model.writes.join("").split("\x1b]30001\x1b\\")).toHaveLength(3)
  expect(model.writes.join("").split("\x1b]30101\x1b\\")).toHaveLength(3)
  expect(result.observation).toMatchObject({ outcome: "supported", assertionType: "screenshot" })
  expect(
    result.observation?.frames?.some((f) => f.role === "target" && f.ref === result.observation?.screenshotRef),
  ).toBe(true)
  const stale = await runTextRow(id, silentTextConsole(true, "stale"))
  expect(stale.result.observation?.outcome).toBe(id.endsWith("push") ? "unsupported" : "supported")
  const blind = await runTextRow(id, silentTextConsole(true, "blind"))
  expect(blind.result.notTested?.noObservable).toContain("colour")
  const mux = silentTextConsole(true, "works")
  expect((await runTextRow(id, mux, "", true)).result.notTested?.noObservable).toContain(OPEN_10)
  expect(mux.writes.join("")).not.toContain("\x1b]30001")
})

test.each(TEXT_ROWS.slice(1))("%s refuses later pictures even when the stack works but reset fails", async (id) => {
  const { result, refused } = await runTextRow(id, silentTextConsole(false, "works"))
  expect(result.observation?.outcome).toBe("supported")
  expect(refused).toEqual([expect.stringContaining("the picture of default text differs")])
})

test.each(TEXT_ROWS.slice(1))("%s skips the stack when a made-up OSC changes the text", async (id) => {
  const model = silentTextConsole(true, "works")
  const write = (text: string) => model.write(text.replaceAll("\x1b]7110;", "\x1b]10;"))
  const { result } = await runTextRow(id, { ...model, write })
  expect(result.observation?.outcome).not.toBe("supported")
  expect(result.observation?.outcome).not.toBe("unsupported")
  expect(model.writes.join("")).not.toContain("\x1b]30001")
})

test.each(TEXT_ROWS.slice(1))("%s balances just the pending push on an interrupted picture", async (id) => {
  const model = silentTextConsole(true, "works")
  let failed = false
  const region = () => {
    if (!failed && model.writes.some((text) => text.includes("\x1b]30001"))) {
      failed = true
      throw new Error("lost stack picture")
    }
    return model.region()
  }
  await expect(runTextRow(id, { ...model, region })).rejects.toThrow("lost stack picture")
  const sent = model.writes.join("")
  expect(sent.split("\x1b]30001\x1b\\")).toHaveLength(2)
  expect(sent.split("\x1b]30101\x1b\\")).toHaveLength(2)
  expect(model.text()).toBe("default")
})

test.each(TEXT_ROWS.slice(1))("%s cannot count a default colour or a third colour as a saved sample", async (id) => {
  const model = silentTextConsole(true, "works")
  const region = () => (model.text() === "rgb:ea/25/94" ? digest("region:default") : model.region())
  expect((await runTextRow(id, { ...model, region })).result.notTested?.noObservable).toContain("colour")
  const other = silentTextConsole(true, "works")
  const write = (text: string) =>
    other.write(text.replaceAll("\x1b]30101\x1b\\", "\x1b]30101\x1b\\\x1b]10;rgb:aa/33/55\x07"))
  expect((await runTextRow(id, { ...other, write })).result.notTested?.noObservable).toContain("fixture")
})

/** @cto 54745d85: pictures decide a reset only with a visible set, an inert made-up OSC and text painted afterwards. */
test("#44175: an ignored OSC 110 is Unsupported from text painted after it, with the deciding pictures attached", async () => {
  const model = silentTextConsole(false)
  const { result } = await runTextRow(RESET_ROW, model)
  expect(result.tests).toEqual([{ id: "reset", status: "unsupported", assertionRefs: [0] }])
  const frames = result.observation?.frames ?? []
  expect(frames.some((frame) => frame.role === "target" && frame.ref === result.observation?.screenshotRef)).toBe(true)
  // The sample is painted again behind the last reset that precedes the deciding picture.
  const lastPaint = model.writes.findLastIndex((text) => text.includes("XX"))
  expect(model.writes.indexOf("\x1b]110\x07")).toBeLessThan(lastPaint)
})

test("#44175: OSC 104 on the painted palette entry is judged the same way", async () => {
  const ignored = await runTextRow(PALETTE_ROW, conhostTerminal(false) as never)
  expect(ignored.result.tests).toEqual([expect.objectContaining({ status: "unsupported" })])
  const works = await runTextRow(PALETTE_ROW, conhostTerminal(false, true) as never)
  expect(works.result.tests).toEqual([expect.objectContaining({ status: "supported" })])
})

// @cpo/term 7522f0bd (#34529): whoever put the colour back, it is back. A colour that stays could be anybody's fault.
test.each([
  ["puts the colour back", true, (sent: string) => sent, true],
  ["leaves the colour", false, (sent: string) => sent, false],
  [
    "also takes a made-up command for a reset",
    true,
    (sent: string) => sent.replaceAll("\x1b]7104;", "\x1b]104;"),
    false,
  ],
] as const)("OSC 104 inside a multiplexer that %s", async (_name, works, hears, supported) => {
  const model = conhostTerminal(false, works)
  const { result } = await runTextRow(
    PALETTE_ROW,
    { ...model, write: (sent: string) => model.write(hears(sent)) } as never,
    "",
    true,
  )
  if (supported) expect(result.tests).toEqual([expect.objectContaining({ id: "reset", status: "supported" })])
  else
    expect([result.tests, result.notTested?.noObservable]).toEqual([
      undefined,
      expect.stringContaining("OSC 4 colour setup"),
    ])
  // Without text that came after the reset, the last picture could be an old one.
  const old = conhostTerminal(false, works)
  const stale = await runTextRow(PALETTE_ROW, { ...old, later: () => digest("later") } as never, "", true)
  expect(stale.result.tests).toBeUndefined()
})

// #34529 Piece 130: OSC 110 inside a multiplexer follows OSC 104's madeUpReset rule — a working reset
// whose set colour outlasted the made-up command decides Supported; leaving the colour or a made-up reset stays Open.
test.each([
  ["puts the colour back", true, (sent: string) => sent, true],
  ["leaves the colour", false, (sent: string) => sent, false],
  [
    "also takes a made-up command for a reset",
    true,
    (sent: string) => sent.replaceAll("\x1b]7110\x07", "\x1b]110\x07"),
    false,
  ],
] as const)("#44175: OSC 110 inside a multiplexer that %s", async (_name, works, hears, supported) => {
  const model = silentTextConsole(works)
  const { result } = await runTextRow(
    RESET_ROW,
    { ...model, write: (sent: string) => model.write(hears(sent)) },
    "",
    true,
  )
  if (supported) {
    expect(result.tests).toEqual([expect.objectContaining({ id: "reset", status: "supported" })])
  } else {
    expect(result.tests).toBeUndefined()
    expect(result.notTested?.noObservable).toContain(OPEN_10)
  }
})

test("#44175: a third colour after OSC 110 decides nothing", async () => {
  const model = silentTextConsole(true)
  const { result } = await runTextRow(RESET_ROW, {
    ...model,
    region: () => (model.writes.includes("\x1b]110\x07") ? digest(`third:${model.region()}`) : model.region()),
  })
  expect(result.tests).toBeUndefined()
  expect(result.notTested?.noObservable).toContain(OPEN_10)
})

test("#44175: a made-up OSC that moves the sample painted after the reset decides nothing", async () => {
  const model = silentTextConsole(true)
  const madeUp = () => model.writes.filter((text) => text.includes("\x1b]7110;")).length
  const { result } = await runTextRow(RESET_ROW, {
    ...model,
    region: () => (madeUp() > 1 ? digest(`moved:${model.region()}`) : model.region()),
  })
  expect(result.tests).toBeUndefined()
  expect(result.notTested?.noObservable).toContain(OPEN_10)
})

// @dev/19 de1d2994: the row's own exchange resets before the first picture, so a reset to a wrong colour looks restored.
test("#44175: with an answer from elsewhere, a reset that always lands on a third colour is no result", async () => {
  const model = silentTextConsole(false)
  const write = (text: string) => model.write(text.replaceAll("\x1b]110\x07", "\x1b]10;rgb:99/99/99\x07"))
  const { result } = await runTextRow(RESET_ROW, { ...model, write }, `\x1b]10;${START}\x07`)
  expect(result.tests).toBeUndefined()
  expect(result.notTested?.noObservable).toContain(OPEN_10)
})

test("#44175: a sample painted after the reset but read from another screen position decides nothing", async () => {
  const model = silentTextConsole(false)
  const madeUp = () => model.writes.filter((text) => text.includes("\x1b]7110;")).length
  let reads = 0
  const rectangle = () => ({ x: 16, y: 40 + (madeUp() > 1 ? reads++ : 0), width: 16, height: 20 })
  const { result } = await runTextRow(RESET_ROW, model, "", false, rectangle)
  expect(reads).toBeGreaterThan(1)
  expect(result.tests).toBeUndefined()
  expect(result.notTested?.noObservable).toContain(OPEN_10)
  const still = await runTextRow(RESET_ROW, silentTextConsole(false), "", false, () => ({
    x: 16,
    y: 40,
    width: 16,
    height: 20,
  }))
  expect(still.result.tests).toEqual([expect.objectContaining({ status: "unsupported" })])
})

test("#44175: an answer from elsewhere hides a set that landed before the first picture", async () => {
  const ignored = await runTextRow(RESET_ROW, silentTextConsole(false), `\x1b]10;${START}\x07`)
  expect(ignored.refused).toEqual([expect.stringContaining("the picture of default text differs")])
  const works = await runTextRow(RESET_ROW, silentTextConsole(true), `\x1b]10;${START}\x07`)
  expect(works.refused).toEqual([])
})

test("#44175: a text colour that cannot be reported stops the run instead of passing silently", async () => {
  const read = ALL_PROBES.find((entry) => entry.id === RESET_ROW)?.term
  await expect(read!(source(silentTextConsole(false), "pixels"))).rejects.toMatchObject({
    name: "MutationRestoreRefused",
  })
})

test("#44175: the OSC 104 row leaves a silent console's background alone and resets the entry it painted", async () => {
  const model = conhostTerminal()
  await runTextRow(PALETTE_ROW, model as never)
  expect(model.background()).toBe(BACKGROUND_AT_START)
  expect(new Set(model.setEntries)).toEqual(new Set([240]))
  expect(model.writes).toContain("\x1b]104;240\x07")
})

test("#44175: without a usable first picture, only a row that already set the colour refuses later pictures", async () => {
  const unstable = () => {
    let reads = 0
    return { ...silentTextConsole(true), region: () => digest(`region:${reads++}`) }
  }
  const answered = await runTextRow(RESET_ROW, unstable(), `\x1b]10;${START}\x07`)
  expect(answered.refused).toEqual([expect.stringContaining("no picture shows default text from before")])
  const silent = await runTextRow(RESET_ROW, unstable())
  expect(silent.refused).toEqual([])
})

test.each(["extensions.osc30001-color-stack-push", "modes.deccolm", "extensions.iterm2-images"])(
  "#44175: %s, which runs after the text-colour rows, names a refused picture and never reads as an ordinary gap",
  async (id) => {
    const read = ALL_PROBES.find((entry) => entry.id === id)?.term
    if (!read) throw new Error(`${id} has no term arm`)
    const run = async (refusal: string | undefined, runCaptureKind: "pixels" | "text-cells") =>
      read({
        ...source(silentTextConsole(true), "pixels", () => ""),
        capture: undefined,
        queryMode: async () => null,
        queryWithSentinelOutcome: async () => ({ match: null, reason: "sentinel", raw: "", rawBase64: "" }),
        captureGeometryRefusal: refusal,
        runCaptureKind,
      } as unknown as TermProbeSource)
    await expect(run("text color left behind", "pixels")).rejects.toMatchObject({
      name: "FrameUnavailable",
      message: expect.stringContaining("text color left behind"),
    })
    // Without a refusal, and on a text run, the row keeps its own open result.
    for (const open of [await run(undefined, "pixels"), await run("text color left behind", "text-cells")])
      expect(open.observation?.outcome).not.toBe("unsupported")
  },
)

/** A console that answers no colour question and shows its cursor in the colour OSC 12 set. */
function silentCursorConsole(
  reset: "works" | "ignored" | "third",
  takes: boolean | "goes away" = true,
  initialColour = "default",
) {
  let shown = true
  let cell = ""
  let colour = initialColour
  const writes: string[] = []
  return {
    writes,
    requests: [] as CaptureRequest[],
    write(text: string) {
      writes.push(text)
      if (text.startsWith("\x1b[48;2;")) cell = "drawn"
      else if (text.startsWith(" ")) cell = ""
      for (const [piece, asked] of text.matchAll(/\x1b\[\?25[hl]|\x1b\]12;rgb:([0-9a-f/]+)\x07|\x1b\]112\x07/g)) {
        if (piece.startsWith("\x1b[?25")) shown = piece.endsWith("h")
        else if (asked && takes === "goes away") shown = false
        else if (asked) colour = takes ? asked : colour
        else if (reset !== "ignored") colour = reset === "works" ? initialColour : "third"
      }
    },
    witness: () => digest(`cursor:${shown ? colour : `hidden${cell}`}`),
    region: () => digest("canvas"),
  }
}

async function runCursorRow(
  reset: "works" | "ignored" | "third",
  insideMultiplexer = false,
  id = "extensions.osc112-reset-cursor",
  takes: boolean | "goes away" = true,
  later?: () => string,
  initialColour = "default",
) {
  const read = ALL_PROBES.find((entry) => entry.id === id)?.term
  if (!read) throw new Error(`${id} has no term arm`)
  const ctx = source(
    { ...silentCursorConsole(reset, takes, initialColour), later } as never,
    "pixels",
    () => "\x1b[?62;22c",
  )
  const { capture, queryWithSentinelOutcome } = ctx
  return read(
    Object.assign(ctx, {
      disposableTerminal: true as const,
      insideMultiplexer,
      queryCursorPosition: async () => ({ row: 2, col: 3 }),
      queryWithSentinelOutcome: async (...args: Parameters<typeof queryWithSentinelOutcome>) => {
        const outcome = await queryWithSentinelOutcome(...args)
        return outcome.match
          ? outcome
          : { ...outcome, reason: "sentinel" as const, sentinel: { atMs: 3, graceMs: 250 } }
      },
      capture: async (request: CaptureRequest) => ({
        ...(await capture!(request)),
        regionRectangle: { x: 16, y: 20, width: 8, height: 20 },
      }),
    }),
  )
}

test.each([
  ["works", "supported"],
  ["ignored", "unsupported"],
] as const)("#44175: a cursor colour whose OSC 112 %s reads %s from the pictures", async (reset, status) => {
  const result = await runCursorRow(reset)
  expect(result.tests).toEqual([expect.objectContaining({ id: "reset", status })])
  expect(result.observation?.outcome).toBe(status)
})

test("a kept cursor colour in a picture without the text written after OSC 112 decides nothing", async () => {
  const result = await runCursorRow("ignored", false, undefined, true, () => digest("nothing"))
  expect(result.tests).toBeUndefined()
  expect(result.notTested?.noObservable).toContain("OSC 112 left the cursor colour changed")
})

test.each([
  ["a third cursor colour", "third", false],
  ["a kept cursor colour inside a multiplexer", "ignored", true],
] as const)("#44175: %s after OSC 112 decides nothing", async (_name, reset, insideMultiplexer) => {
  const result = await runCursorRow(reset, insideMultiplexer)
  expect(result.tests).toBeUndefined()
  expect(result.notTested?.noObservable).toContain("OSC 112 left the cursor colour changed")
})

/** Piece 122 pt 1: OSC 12 is query-only (same rule as OSC 10 & 11); silence after set grades fenced-silence (Unsupported in collector) without pictures. */
test.each([
  ["takes the colour visually", true, "works", false],
  ["takes the colour visually and ignores OSC 112", true, "ignored", false],
  ["ignores the colour", false, "works", false],
] as const)(
  "OSC 12 without an answer grades fenced-silence by query_reply on a console that %s",
  async (_name, takes, reset, mux) => {
    const result = await runCursorRow(reset, mux, "extensions.osc12-cursor-color", takes)
    expect(result.pass).toBe(false)
    expect(result.observation).toMatchObject({
      outcome: "inconclusive",
      reason: "fenced-silence",
      assertionType: "query_reply",
    })
    expect(result.observation?.frames).toBeUndefined()
  },
)

/** The background in the painted cells: OSC 11 sets it, OSC 111 puts it back or doesn't. */
test.each([
  ["puts it back", true, true, "supported"],
  ["leaves it", false, true, "unsupported"],
  ["leaves it, in a picture without the text written after it", false, false, undefined],
] as const)("OSC 111 without an answer to OSC 11 %s", async (_name, reset, shown, status) => {
  const model = silentTextConsole(reset)
  const { write } = model
  const sent: string[] = []
  // A sample in the color of the window's background shows no difference from one without a color.
  const region = () => {
    let background = "default"
    let sample: string | undefined
    let shows = "nothing"
    for (const [piece, color] of sent
      .join("")
      .matchAll(/\x1b\]111\x07|\x1b\]11;rgb|\x1b\[48;2;([\d;]+)m|\x1b\[0m|XX/g)) {
      if (piece === "\x1b]11;rgb") background = "18;52;86"
      else if (piece === "\x1b]111\x07") background = reset ? "default" : background
      else if (piece === "XX") shows = sample ?? background
      else sample = color
    }
    return digest(`region:${shows}`)
  }
  // The empty cells have the window's background too.
  const later = () => digest(`${shown ? laterCells(model.writes) : "nothing"} on ${model.text()}`)
  model.write = (text) => {
    sent.push(text)
    write(
      text
        .replaceAll("\x1b]11;", "\x1b]10;")
        .replaceAll("\x1b]111\x07", "\x1b]110\x07")
        .replaceAll(/48;2;(?:18;52;86|192;64;32)m/g, "38;5;12m"),
    )
  }
  const { result, refused } = await runTextRow("extensions.osc111-reset-bg", { ...model, later, region })
  expect(result.tests).toEqual(status && [{ id: "reset", status, assertionRefs: [0] }])
  if (!status) expect(result.notTested?.noObservable).toMatch(/^Open: OSC 11/)
  // Every picture may show the color this test sets, and no other test's picture may.
  expect(model.requests.every(({ otherBackground }) => String(otherBackground) === "18,52,86")).toBe(true)
  expect(refused).toEqual(reset ? [] : [expect.stringContaining("set the background color")])
})

// #34529 Piece 128 B4 (Warp OSC 104): when OSC 4 paints a distinct third ink colour (matching neither seed nor the SGR
// 12 reference), colourOnlyMismatch returns outcome "unsupported" with "the target paints a third colour". That proves
// OSC 4 changed the colour, so OSC 104 must NOT return NO_COLOUR_TO_RESET and instead must grade the reset.
test.each([
  ["works", true, true, "supported"],
  ["ignored", true, false, "unsupported"],
  ["set ignored (stays seed colour)", false, false, "untestable"],
] as const)(
  "Piece 128 B4: OSC 104 third-colour setup proceeds to grade reset (%s -> %s)",
  async (_label, setWorks, resetWorks, expectedStatus) => {
    const read = ALL_PROBES.find((entry) => entry.id === PALETTE_ROW)?.term
    if (!read) throw new Error(`${PALETTE_ROW} has no term arm`)
    const palette = new Map<number, string>()
    let ink = "#585858"
    let painted = "#585858"
    let paints = 0
    const coverage = new Uint8Array(64).fill(200)
    const token =
      /\x1b\]4;(\d+);(rgb:[0-9a-f]{1,4}\/[0-9a-f]{1,4}\/[0-9a-f]{1,4})\x07|\x1b\]104(?:;\d+)?\x07|\x1b\[38;5;(\d+)m|\x1b\[0m|XX/g
    const writes: string[] = []
    const model = {
      writes,
      requests: [] as CaptureRequest[],
      write(text: string) {
        writes.push(text)
        for (const [whole, entry, colour, sgrIndex] of text.matchAll(token)) {
          if (entry !== undefined && colour !== undefined) {
            if (setWorks) palette.set(Number(entry), colour === REFERENCE ? "#123456" : colour)
          } else if (whole.startsWith("\x1b]104")) {
            if (resetWorks) palette.delete(240)
          } else if (sgrIndex !== undefined) {
            const idx = Number(sgrIndex)
            ink = idx === 12 ? "#c1e3fe" : (palette.get(idx) ?? "#585858")
          } else if (whole === "\x1b[0m") {
            ink = "#585858"
          } else {
            painted = ink
          }
        }
        if (text.includes("XX")) paints += 1
        if (/\x1b\[\d+;\d+H[ 0-9]$/.test(text)) paints += 1
      },
      witness: () => digest(`witness:${paints}`),
      region: () => digest(`region:${painted}`),
    }
    const base = source(model, "pixels", () => "")
    const baseQuery = base.queryWithSentinelOutcome!
    const baseCapture = base.capture!
    const result = await read({
      ...base,
      queryWithSentinelOutcome: async (sequence: string, pattern?: RegExp) => {
        const outcome = await baseQuery(sequence, pattern)
        return outcome.raw === "" ? { ...outcome, reason: "sentinel" as const } : outcome
      },
      capture: async (request: CaptureRequest) => {
        const frame = await baseCapture(request)
        const single =
          request.cells !== undefined &&
          request.cells.top === request.cells.bottom &&
          request.cells.left === request.cells.right
        return single
          ? frame
          : {
              ...frame,
              rendering: {
                background: "#050505",
                inkColour: painted,
                inkCount: 116,
                contrast: painted === "#c1e3fe" ? 249 : 81,
                coverage,
              },
            }
      },
    })
    if (expectedStatus === "untestable") {
      expect(result.observation).toBeUndefined()
      expect(result.tests).toEqual([expect.objectContaining({ id: "declared-untestable", status: "untestable" })])
    } else {
      expect(result.observation?.outcome).toBe(expectedStatus)
      expect(result.tests).toEqual([expect.objectContaining({ id: "reset", status: expectedStatus })])
      expect(result.note ?? "").not.toContain(NO_COLOUR_TO_RESET)
    }
  },
)

// #34529 Piece 128 B5 (conhost OSC 112): if the cursor already starts at #123456 from an earlier OSC 12 run,
// sending rgb:12/34/56 matches the baseline; the probe must try fallback rgb:c0/40/20 before concluding no change.
test.each([
  ["works", "supported"],
  ["ignored", "unsupported"],
] as const)(
  "Piece 128 B5: OSC 112 with cursor already at #123456 tries fallback #c04020 and grades reset (%s -> %s)",
  async (reset, expectedOutcome) => {
    const result = await runCursorRow(reset, false, "extensions.osc112-reset-cursor", true, undefined, "12/34/56")
    expect(result.observation?.outcome).toBe(expectedOutcome)
    expect(result.tests).toEqual([expect.objectContaining({ id: "reset", status: expectedOutcome })])
  },
)

test("Piece 128 B5 negative guard: OSC 112 still declares Untestable when both #123456 and #c04020 leave cursor unchanged", async () => {
  const result = await runCursorRow("works", false, "extensions.osc112-reset-cursor", false, undefined, "12/34/56")
  expect(result.observation).toBeUndefined()
  expect(result.tests).toEqual([
    expect.objectContaining({
      id: "declared-untestable",
      status: "untestable",
      reason: expect.stringContaining(NO_COLOUR_TO_RESET),
    }),
  ])
})
