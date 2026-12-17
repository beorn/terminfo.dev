/**
 * @failure An OSC colour reset row decides from an unchanged query although the query can be answered by
 *   something other than the program under test: a painted set the program's own cells show ignored is
 *   published as Untestable, and one the app applied only to its panes as Unsupported. The painted cells
 *   decide when they can; without them the row stays To do.
 * @level l1
 * @consumer extensions.osc110-reset-fg (colorResetAppProbe) on a pixel arm and on a text arm.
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

function source(model: ReturnType<typeof paintedTerminal>, kind: "pixels" | "text-cells"): TermProbeSource {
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
      void pattern
      const raw = `\x1b]10;${START}\x07`
      return { match: reply.exec(raw), reason: "reply", raw, rawBase64: btoa(raw) }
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

test("a query answered elsewhere with painted cells that did nothing is Unsupported with nothing to reset", async () => {
  const read = ALL_PROBES.find((entry) => entry.id === RESET_ROW)?.term
  if (!read) throw new Error(`${RESET_ROW} has no term arm`)
  const model = paintedTerminal(false)
  const result = await read(source(model, "pixels"))
  expect(result.tests).toBeUndefined()
  expect(result.observation).toEqual(
    expect.objectContaining({ outcome: "unsupported", note: expect.stringContaining(NO_COLOUR_TO_RESET) }),
  )
  expect(result.assertions).toEqual([expect.objectContaining({ kind: "negative" })])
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

test.each(["app", "library"] as const)(
  "a third colour after OSC 110 gives no result in a query-only %s",
  async (kind) => {
    const probe = ALL_PROBES.find((entry) => entry.id === RESET_ROW)
    if (!probe?.term || !probe.lib) throw new Error(`${RESET_ROW} requires app and library callbacks`)
    const seed = "rgb:aa/bb/cc"
    const third = "rgb:12/34/56"
    let colour = START
    const write = (sequence: string) => {
      if (sequence === "\x1b]110\x07") colour = third
      if (sequence === `\x1b]10;${seed}\x07`) colour = seed
      if (sequence === `\x1b]10;${START}\x07`) colour = START
    }
    const respond = () => `\x1b]10;${colour}\x07`
    const result =
      kind === "app"
        ? await probe.term({
            ...source(paintedTerminal(false), "text-cells"),
            write,
            queryWithSentinelOutcome: async () => {
              const raw = respond()
              return { match: reply.exec(raw), reason: "reply", raw, rawBase64: btoa(raw) }
            },
          })
        : await probe.lib({ ...inertLibProbeSource(), feed: write, feedCapture: respond })
    expect(result.observation?.outcome).not.toBe("unsupported")
    expect(result.tests ?? []).toContainEqual(expect.objectContaining({ status: "probe-todo" }))
  },
)
