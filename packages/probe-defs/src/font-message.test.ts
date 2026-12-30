/**
 * @failure A terminal that ignores the font message reads Supported, or one that changes its letters reads Unsupported,
 *   or a picture that could not have shown other letters decides the row.
 * @level l1
 * @consumer extensions.osc710-font-normal on apps whose window is photographed.
 * @testonly none
 */
import { createHash } from "node:crypto"
import { expect, test } from "vitest"
import { ALL_PROBES } from "./index.ts"
import type { CaptureRequest, ObservationFrame, TermProbeSource } from "./types.ts"

const digest = (seed: string) => `sha256:${createHash("sha256").update(seed).digest("hex")}`
const TEXT = "WiMgWiMg"

/** Letters keep the font and weight in force when they are drawn, as on a real screen. */
function app(
  options: {
    obeys?: string[]
    showsBold?: boolean
    forgets?: boolean
    late?: boolean
    more?: Partial<TermProbeSource>
  } = {},
) {
  const { obeys = [], showsBold = true, forgets = false, late = false, more = {} } = options
  let font = "default"
  let asked = false
  let bold = false
  let drawn = ""
  let paints = 0
  const writes: string[] = []
  const refused: string[] = []
  const write = (text: string) => {
    writes.push(text)
    if (forgets) font = "default"
    if (late && asked && text.includes("\x1b[1m")) font = "late"
    asked ||= text.includes("]7110;")
    for (const [piece, code, name] of text.matchAll(/\x1b\]([0-9]+);([^\x07]*)\x07|\x1b\[1m|\x1b\[0m|WiMgWiMg/g)) {
      if (code !== undefined) font = obeys.includes(code) ? name! : font
      else if (piece === "\x1b[1m") bold = true
      else if (piece === "\x1b[0m") bold = false
      else drawn = `${font}/${bold && showsBold ? "bold" : "regular"}`
    }
    paints += 1
  }
  let taken = 0
  const capture = async (request: CaptureRequest): Promise<ObservationFrame> => {
    taken += 1
    const cells = request.cells
    const single = cells !== undefined && cells.top === cells.bottom && cells.left === cells.right
    const shown = single ? digest(`witness:${paints}`) : digest(`letters:${drawn}`)
    return {
      role: request.role,
      label: request.label,
      capturedAt: taken,
      ref: digest(`${request.label}#${taken}`),
      regionDigest: shown,
      pixelsDigest: digest(`window:${shown}`),
    }
  }
  const source = {
    kind: "live",
    now: () => Date.now(),
    cols: 80,
    rows: 24,
    write,
    queryCursorPosition: async () => null,
    queryWithSentinelOutcome: async (sequence: string) => {
      const reply = sequence === "\x1b[16t" ? ["6;20;8", "20", "8"] : ["4;480;640", "480", "640"]
      return { match: reply, reason: "reply", raw: sequence, rawBase64: "" }
    },
    captureKind: "pixels",
    capture,
    inputMechanism: "CGEvent",
    refuseLaterCaptures: (reason: string) => refused.push(reason),
    ...more,
  } as unknown as TermProbeSource
  const definition = ALL_PROBES.find((entry) => entry.id === "extensions.osc710-font-normal")!
  // The collector refuses the grid to a test that doesn't declare it.
  if (!definition.termNeedsGeometry) {
    Object.defineProperty(source, "rows", {
      get: () => {
        throw new Error("undeclared terminal geometry")
      },
    })
  }
  const read = definition.term!
  return { read: () => read(source), writes, refused }
}

test("a terminal that ignores the message is Unsupported, with both pictures kept", async () => {
  const terminal = app()
  const result = await terminal.read()
  expect(result.observation).toMatchObject({ outcome: "unsupported", assertionType: "screenshot" })
  expect(result.observation?.frames?.length).toBeGreaterThan(0)
  expect(terminal.writes.join("")).toContain(`\x1b]710;monospace\x07\x1b]710;Courier New\x07\x1b[0m\x1b[3;2H${TEXT}`)
  expect(terminal.refused).toEqual([])
})

test("a terminal that changes its letters is Supported, and no later picture of the run counts", async () => {
  const terminal = app({ obeys: ["710"] })
  const result = await terminal.read()
  expect(result.observation?.outcome).toBe("supported")
  expect(terminal.refused).toEqual(["extensions.osc710-font-normal changed the font and cannot put it back"])
})

test("Windows decides once it says the font is installed; letters that change need no such answer", async () => {
  const windows = { inputMechanism: "SendInput" }
  const same = await app({ more: { ...windows, installedFont: async (family) => family === "Courier New" } }).read()
  expect(same.observation?.outcome).toBe("unsupported")
  const missing = { ...windows, installedFont: async () => false }
  expect((await app({ more: missing }).read()).note).toContain("Courier New isn't installed here")
  expect((await app({ obeys: ["710"], more: missing }).read()).observation?.outcome).toBe("supported")
})

test.each([
  ["the made-up command changes the letters too", { obeys: ["710", "7110"] }],
  ["any command changes the letters until the next text", { obeys: ["710", "7110"], forgets: true }],
  ["the letters change by themselves between the two comparisons", { late: true }],
  ["bold text looks like normal text, so other letters might not show either", { showsBold: false }],
  ["another program draws around a multiplexer", { more: { insideMultiplexer: true as const } }],
  ["the fonts may not be installed", { more: { inputMechanism: "XTEST" } }],
  [
    "Windows says the font isn't installed",
    { more: { inputMechanism: "SendInput", installedFont: async () => false } },
  ],
  ["nobody knows whether Windows has the font", { more: { inputMechanism: "SendInput" } }],
  ["only text is read, no picture", { more: { captureKind: "text-cells" as const } }],
])("no answer when %s", async (_, options) => {
  const result = await app(options).read()
  expect(result.observation?.outcome).not.toBe("supported")
  expect(result.observation?.outcome).not.toBe("unsupported")
  expect(result.pass).toBe(false)
})
