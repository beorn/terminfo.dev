/**
 * @failure cursor.shape reads Invalid in Kitty. Kitty blinks for every odd cursor style, made-up ones too, so the
 *   cursor was missing from the picture of the made-up style (run 25db1cdde63591f3491bda044e9dc42b, #44173).
 * @level l1
 * @consumer cursor.shape app arm
 * @testonly none
 */
import { createHash } from "node:crypto"
import { expect, test } from "vitest"
import { cursorProbes } from "./cursor.ts"
import type { CaptureRequest, ObservationFrame, TermProbeSource } from "./types.ts"

/** Kitty 0.51.1 (screen.c, screen_set_cursor): odd styles blink, and a style above 6 takes the shape from the settings. */
function kitty(configuredShape: string): TermProbeSource {
  let [style, shown, taken] = [2, true, 0]
  const digest = (content: string) => `sha256:${createHash("sha256").update(content).digest("hex")}`
  const capture = async ({ role, label }: CaptureRequest): Promise<ObservationFrame> => {
    const shape = style > 6 ? configuredShape : ["block", "underline", "bar"][Math.ceil(style / 2) - 1]!
    // Each picture is taken at the worst moment: a blinking cursor is off.
    const seen = digest(shown && style % 2 === 0 ? shape : "no cursor")
    const regionRectangle = { x: 16, y: 16, width: 8, height: 16 }
    return {
      role,
      label,
      capturedAt: ++taken,
      ref: digest(`${taken}`),
      regionDigest: seen,
      pixelsDigest: seen,
      regionRectangle,
    }
  }
  return {
    now: () => Date.now(),
    capture,
    captureGeometry: {
      geometry: { cellWidth: 8, cellHeight: 16, textWidth: 640, textHeight: 384 },
      source: "fixture",
    },
    input: { injectKey: async () => {} },
    readInput: async (pattern: RegExp) => pattern.exec("a"),
    queryCursorPosition: async () => ({ row: 2, col: 3 }),
    queryWithSentinelOutcome: async (_: string, pattern: RegExp) => ({
      match: pattern.exec("\x1bP1$r6 q\x1b\\"),
      reason: "reply",
    }),
    write: (bytes: string) => {
      for (const [, param, final] of bytes.matchAll(/\x1b\[(\??\d+)( q|[hl])/g)) {
        if (final === " q") style = Number(param)
        else if (param === "?25") shown = final === "h"
      }
    },
  } as unknown as TermProbeSource
}

test.each([
  ["block", "supported", /^Observed steady bar pixels distinct from steady block and underline, and the same in both bar pictures/],
  ["bar", "probe-invalid", /^Made-up cursor style \d+ changed the steady block/],
])("the made-up style is a steady cursor in Kitty's configured shape (%s): %s", async (shape, status, reason) => {
  const result = await cursorProbes.find((probe) => probe.id === "cursor.shape")!.term!(kitty(shape))
  expect(result.tests).toEqual([
    expect.objectContaining({ id: "capture", status: "supported" }),
    expect.objectContaining({ id: "review", status, reason: expect.stringMatching(reason) }),
  ])
})

/**
 * A window the test draws itself: each picture's cursor-cell pixels are what the test says they are, keyed by the
 * picture the probe asks for. `keys` says whether the run has the keyboard at all, or a key press that throws the way
 * a window without one does on the Mac.
 */
function window(
  pictures: Readonly<Record<string, string>>,
  keys: "readback" | "none" | "throws" = "readback",
  onCapture?: (request: CaptureRequest) => void,
): TermProbeSource {
  const digest = (content: string) => `sha256:${createHash("sha256").update(content).digest("hex")}`
  let taken = 0
  const which = (label: string) =>
    /again/i.test(label) ? "barAgain"
    : /made-up/i.test(label) ? "madeUp"
    : /hidden/i.test(label) ? "hidden"
    : /bar/i.test(label) ? "bar"
    : /underline/i.test(label) ? "underline"
    : "block"
  const capture = async (request: CaptureRequest): Promise<ObservationFrame> => {
    onCapture?.(request)
    const { role, label } = request
    // The bar is photographed twice; a window that did not change shows the same bar both times.
    const picture = pictures[which(label)] ?? (which(label) === "barAgain" ? pictures.bar : undefined)
    if (picture === undefined) throw new Error(`the test named no picture for "${label}"`)
    const seen = digest(picture)
    return { role, label, capturedAt: ++taken, ref: digest(`${taken}`), regionDigest: seen, pixelsDigest: seen,
      regionRectangle: { x: 16, y: 16, width: 8, height: 16 } }
  }
  const keyboard =
    keys === "readback" ? { input: { injectKey: async () => {} }, readInput: async (pattern: RegExp) => pattern.exec("a") }
    : keys === "throws" ? { input: { injectKey: async () => { throw new Error("the window had no keyboard") } },
        readInput: async (_: RegExp, __: number, inject: () => Promise<void>) => { await inject(); return null } }
    : {}
  return {
    now: () => Date.now(),
    capture,
    captureGeometry: { geometry: { cellWidth: 8, cellHeight: 16, textWidth: 640, textHeight: 384 }, source: "fixture" },
    ...keyboard,
    queryCursorPosition: async () => ({ row: 2, col: 3 }),
    queryWithSentinelOutcome: async (_: string, pattern: RegExp) => ({ match: pattern.exec("\x1bP1$r6 q\x1b\\"), reason: "reply" }),
    write: () => {},
  } as unknown as TermProbeSource
}

const review = async (source: TermProbeSource) => {
  const result = await cursorProbes.find((probe) => probe.id === "cursor.shape")!.term!(source)
  return result.tests!.find((one) => one.id === "review")!
}
/** Four shapes that differ, the made-up style drawn as the block, and a hidden cursor none of them looks like. */
const distinct = { block: "block", bar: "bar", underline: "underline", madeUp: "block", hidden: "hidden" }

test("the picture covers the cursor's cell and the cell to its left, where Ghostty and cmux draw the bar", async () => {
  const regions = new Set<string>()
  await review(
    window(distinct, "none", (request) => {
      if (request.cells !== undefined) regions.add(JSON.stringify(request.cells))
    }),
  )
  expect([...regions]).toEqual([JSON.stringify({ top: 2, left: 2, bottom: 2, right: 3 })])
})

test("a run with no keys says supported when the shapes differ and the made-up style did not change the block", async () => {
  expect(await review(window(distinct, "none"))).toEqual(
    expect.objectContaining({ status: "supported", reason: expect.stringMatching(/^Observed steady bar pixels distinct/) }),
  )
})

test("with no keys and every shape alike, the plain answer is no result, naming the keyboard", async () => {
  const alike = { block: "same", bar: "same", underline: "same", madeUp: "same", hidden: "hidden" }
  expect(await review(window(alike, "none"))).toEqual(
    expect.objectContaining({ status: "probe-todo", reason: expect.stringMatching(/nothing shows that the window had the keyboard/) }),
  )
})

test("the key is read back and the bar looks like the block: unsupported", async () => {
  expect(await review(window({ ...distinct, bar: "block" }))).toEqual(
    expect.objectContaining({ status: "unsupported", reason: expect.stringMatching(/drew no bar/) }),
  )
})

test("with no keys, a bar that looks like the hidden cursor is no result, never supported", async () => {
  expect(await review(window({ ...distinct, bar: "hidden" }, "none"))).toEqual(
    expect.objectContaining({ status: "probe-todo", reason: expect.stringMatching(/One picture shows no cursor/) }),
  )
})

test("two pictures of the bar that differ: no result, because something else changed the cell", async () => {
  expect(await review(window({ ...distinct, barAgain: "bar-changed" }))).toEqual(
    expect.objectContaining({ status: "probe-todo", reason: expect.stringMatching(/Two pictures of the bar differ/) }),
  )
})

test.each(["readback", "none"] as const)("the made-up style changes the block: probe-invalid (%s)", async (keys) => {
  expect(await review(window({ ...distinct, madeUp: "block-changed" }, keys))).toEqual(
    expect.objectContaining({ status: "probe-invalid", reason: expect.stringMatching(/changed the steady block/) }),
  )
})

test("a key press that throws does not end the run: the four shapes still say supported", async () => {
  expect(await review(window(distinct, "throws"))).toEqual(
    expect.objectContaining({ status: "supported" }),
  )
})
