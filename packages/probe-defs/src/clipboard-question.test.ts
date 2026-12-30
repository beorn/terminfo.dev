/**
 * @failure A Mac app that stays silent on a clipboard read stays without a result although no question appeared, or is
 *   called Unsupported while a question waits for a person.
 * @level l1
 * @consumer extensions.osc52-read on Mac apps without a written-down default.
 * @testonly none
 */
import { createHash } from "node:crypto"
import { expect, test } from "vitest"
import { parseObservationFrames } from "../../run-parser/src/observations.ts"
import { ALL_PROBES } from "./index.ts"
import type { CaptureRequest, ObservationFrame, TermProbeSource } from "./types.ts"

const digest = (seed: string) => `sha256:${createHash("sha256").update(seed).digest("hex")}`
const DA1 = "\x1b[?62;22c"

type Answer = "silent" | "question in the window" | "question in its own window" | "text"

function app(answer: Answer, more: Partial<TermProbeSource> = {}, fixture: object = {}) {
  let clipboard = "baseline"
  let asked = false
  let taken = 0
  const writes: string[] = []
  const capture = async (request: CaptureRequest): Promise<ObservationFrame> => {
    if (asked && answer === "question in its own window") throw new Error("found 2 candidates")
    taken += 1
    const shown = digest(asked && answer === "question in the window" ? "a question" : "an empty screen")
    return {
      role: request.role,
      label: request.label,
      capturedAt: taken,
      ref: digest(`${request.label}#${taken}`),
      regionDigest: shown,
      pixelsDigest: shown,
    }
  }
  const source = {
    kind: "live",
    now: () => Date.now(),
    randomUUID: () => globalThis.crypto.randomUUID(),
    cols: 80,
    rows: 24,
    write: (bytes: string) => writes.push(bytes),
    queryCursorPosition: async () => ({ row: 1, col: 1 }),
    inputMechanism: "CGEvent",
    captureKind: "pixels",
    captureGeometry: {
      geometry: { cellWidth: 8, cellHeight: 20, textWidth: 640, textHeight: 480 },
      source: "calibrated",
    },
    capture,
    withClipboardFixture: async (work: Parameters<NonNullable<TermProbeSource["withClipboardFixture"]>>[0]) =>
      work({
        baseline: "baseline",
        readText: async () => clipboard,
        writeText: async (text: string) => {
          clipboard = text
        },
        ...fixture,
      }),
    queryWithSentinelOutcome: async (_: string, pattern: RegExp) => {
      asked = true
      const raw = (answer === "text" ? `\x1b]52;c;${btoa(clipboard)}\x07` : "") + DA1
      const match = pattern.exec(raw)
      return match
        ? { raw, rawBase64: btoa(raw), match: [...match], reason: "reply" }
        : { raw, rawBase64: btoa(raw), match: null, reason: "sentinel", sentinel: { atMs: 3, graceMs: 250 } }
    },
    ...more,
  } as unknown as TermProbeSource
  const definition = ALL_PROBES.find((entry) => entry.id === "extensions.osc52-read")!
  // The collector refuses the grid to a test that doesn't declare it.
  if (!definition.termNeedsGeometry) {
    Object.defineProperty(source, "rows", {
      get: () => {
        throw new Error("undeclared terminal geometry")
      },
    })
  }
  const read = definition.term!
  return { read: () => read(source), writes, taken: () => taken }
}

test("silence with the same picture before and after is Unsupported, and the cursor is shown again", async () => {
  const terminal = app("silent")
  const result = await terminal.read()
  const { observation } = result
  expect(observation).toMatchObject({ outcome: "unsupported", assertionType: "screenshot" })
  // Mac run 52830752643 lost its whole record: the reader of a run takes pictures only from a "screenshot" result.
  const refs = observation!.frames!.map(({ ref }) => ref)
  expect(
    parseObservationFrames(
      observation!.frames,
      "run.json",
      "extensions.osc52-read",
      refs,
      [],
      observation!.screenshotRef,
      observation!.assertionType,
    ),
  ).toHaveLength(2)
  expect(terminal.writes.join("")).toMatch(/\x1b\[\?25l[^]*\x1b\[\?25h/)
})

test("a question inside the window leaves the row open, with a picture", async () => {
  const result = await app("question in the window").read()
  expect(result.observation?.outcome).toBe("inconclusive")
  expect(result.observation?.screenshotRef).toBeTruthy()
})

test("a question in a window of its own ends the row by name", async () => {
  await expect(app("question in its own window").read()).rejects.toThrow("found 2 candidates")
})

test("an answer with the text is Supported and needs no second look", async () => {
  const terminal = app("text")
  expect((await terminal.read()).observation?.outcome).toBe("supported")
  expect(terminal.taken()).toBe(2)
})

test.each([
  ["another system", { inputMechanism: "XTEST" }, {}],
  ["a run that reads only text", { captureKind: "text-cells" as const }, {}],
  ["an app known to ask", {}, { readDefault: { posture: "ask", source: "its manual" } }],
])("silence on %s decides nothing here", async (_, more, fixture) => {
  expect((await app("silent", more, fixture).read()).observation?.outcome).not.toBe("unsupported")
})
