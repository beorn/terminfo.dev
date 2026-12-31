import { createHash } from "node:crypto"
import { expect, test } from "vitest"
import { parseObservation } from "../../run-parser/src/observations.ts"
import { recordExecutedProbe } from "./helpers.ts"
import { ALL_PROBES } from "./index.ts"
import type { CaptureRequest, ObservationFrame, TermProbeSource } from "./types.ts"

const probe = ALL_PROBES.find((entry) => entry.id === "modes.reverse-video")!
const NO_PICTURE = "Open: this run has no picture that shows whether the screen was inverted."

function textArm(reply: string | null): TermProbeSource {
  const match = reply === null ? null : (/\x1b\[\?5;([0-9]+)\$y/.exec(reply) as RegExpExecArray | null)
  return {
    rows: 24,
    cols: 80,
    write: () => {},
    queryCursorPosition: async () => ({ row: 1, col: 1 }),
    query: async () => null,
    queryOutcome: async () => ({ match: null, reason: "timeout", raw: "", rawBase64: "" }),
    queryWithSentinel: async () => match,
    queryWithSentinelOutcome: async () => ({
      match,
      reason: match === null ? "timeout" : "reply",
      raw: reply ?? "",
      rawBase64: "",
    }),
    queryMode: async () => null,
    now: () => 0,
  } satisfies TermProbeSource
}

function pixelReverseVideoArm(options: {
  normalBg: string
  sgr7Bg: string
  decscnmOnBg: string
  decscnmOnInkCount?: number
  decscnmOffResets?: boolean
}): TermProbeSource {
  let decscnm = false
  let sgr7 = false
  let cropInverted = false
  let sentinelGlyph = " "
  let frameSeq = 0
  let clock = 1_700_000_000_000
  const digest = (s: string) => `sha256:${createHash("sha256").update(s).digest("hex")}`
  const write = (bytes: string) => {
    if (bytes.includes("\x1b[2J")) {
      sentinelGlyph = " "
      cropInverted = false
    }
    for (const [piece, params = "", final] of bytes.matchAll(/\x1b\[([?\d;]*)([A-Za-z])|[^\x1b]/g)) {
      if (final === undefined) {
        if (piece === " " && sgr7) cropInverted = true
      } else if (final === "m") {
        if (params === "" || params === "0") sgr7 = false
        else if (params === "7") sgr7 = true
      } else if (params === "?5" && final === "h") {
        decscnm = true
      } else if (params === "?5" && final === "l") {
        if (options.decscnmOffResets !== false) decscnm = false
      }
    }
    const m = /\x1b\[2;1H([^\x1b])$/.exec(bytes)
    if (m) sentinelGlyph = m[1]!
  }
  const capture = async ({ role, label, cells }: CaptureRequest): Promise<ObservationFrame> => {
    const isSentinel = cells?.top === 2
    const bg = decscnm ? options.decscnmOnBg : cropInverted && !isSentinel ? options.sgr7Bg : options.normalBg
    const inkCount = isSentinel
      ? sentinelGlyph === " "
        ? 0
        : 20
      : decscnm
        ? (options.decscnmOnInkCount ?? 0)
        : 0
    const payload = isSentinel ? `sentinel:${sentinelGlyph}:${bg}` : `crop:${bg}:ink=${inkCount}`
    const { top, left, bottom, right } = cells!
    return {
      role,
      label,
      capturedAt: ++frameSeq,
      ref: digest(`${frameSeq}:${payload}`),
      regionDigest: digest(payload),
      pixelsDigest: digest(payload),
      rendering: {
        background: bg,
        inkColour: inkCount > 0 ? "#ffffff" : bg,
        inkCount,
        contrast: inkCount > 0 ? 180 : 0,
      },
      regionRectangle: {
        x: (left - 1) * 8,
        y: (top - 1) * 16,
        width: (right - left + 1) * 8,
        height: (bottom - top + 1) * 16,
      },
    }
  }
  return {
    ...textArm(null),
    write,
    now: () => (clock += 50),
    capture,
    captureGeometry: {
      geometry: { cellWidth: 8, cellHeight: 16, textWidth: 640, textHeight: 384 },
      source: "fixture",
    },
  } satisfies TermProbeSource
}

function grade(result: Awaited<ReturnType<NonNullable<typeof probe.term>>>) {
  const featureId = "modes.reverse-video"
  const own = { featureId, rawReplyRef: featureId }
  const assertions = (result.assertions ?? []).map((entry) => ({ ...entry, ...own }))
  const frameRefs = (result.observation?.frames ?? []).map((f) => f.ref)
  const parsed = parseObservation(
    { ...result.observation!, ...own },
    "run",
    new Set([featureId]),
    { [featureId]: result.response! },
    assertions,
    frameRefs,
    [],
  )
  const row = recordExecutedProbe({
    ...own,
    attempt: { scope: "probe", startedAt: "2026-12-31T09:10:00.000Z" },
    observation: { ...result.observation!, ...own },
    assertions,
    tests: result.tests,
  })
  return { parsed, row }
}

test("a DECRPM reply that says the mode is recognized never decides alone: no picture is To do", async () => {
  const result = await probe.term!(textArm("\x1b[?5;1$y"))
  expect(result.tests?.[0]).toMatchObject({ id: "criterion", status: "probe-todo", reason: NO_PICTURE })
  expect(result.observation?.outcome).not.toBe("supported")
})

test("a DECRPM reply that the mode cannot be set never decides alone either", async () => {
  const result = await probe.term!(textArm("\x1b[?5;4$y"))
  expect(result.tests?.[0]).toMatchObject({ id: "criterion", status: "probe-todo", reason: NO_PICTURE })
  expect(result.observation?.outcome).not.toBe("unsupported")
})

test("a silent reply with no picture is To do, not invalid", async () => {
  const result = await probe.term!(textArm(null))
  expect(result.tests?.[0]).toMatchObject({ id: "criterion", status: "probe-todo", reason: NO_PICTURE })
})

test("Piece 33 nearest-colour rule grades Yes for Terminal.app shade (#e6e6e6 vs SGR 7 #dcdcdd on #212734) when mode 5 off returns normal", async () => {
  const result = await probe.term!(
    pixelReverseVideoArm({ normalBg: "#212734", sgr7Bg: "#dcdcdd", decscnmOnBg: "#e6e6e6" }),
  )
  const { parsed, row } = grade(result)
  expect(parsed).toMatchObject({ outcome: "supported", assertionType: "screenshot" })
  expect(row.status).toBe("supported")
  expect(result.criterionBranch).toBe("nearest-solid-color")
  expect(result.response).toContain('"decidedBy":"nearest"')
})

test("stays Open (never Yes or No) when mode 5 off does not return to normal", async () => {
  const result = await probe.term!(
    pixelReverseVideoArm({
      normalBg: "#212734",
      sgr7Bg: "#dcdcdd",
      decscnmOnBg: "#e6e6e6",
      decscnmOffResets: false,
    }),
  )
  const { row } = grade(result)
  expect(row.status).toBe("probe-todo")
})

test("stays Open (never Yes or No) when mode 5 on is nearer to normal, tied, or draws text", async () => {
  for (const opts of [
    { normalBg: "#212734", sgr7Bg: "#dcdcdd", decscnmOnBg: "#303644" },
    { normalBg: "#000000", sgr7Bg: "#ffffff", decscnmOnBg: "#808080", sgr7Tie: true },
    { normalBg: "#212734", sgr7Bg: "#dcdcdd", decscnmOnBg: "#e6e6e6", decscnmOnInkCount: 15 },
  ]) {
    const result = await probe.term!(
      pixelReverseVideoArm({
        normalBg: opts.normalBg,
        sgr7Bg: opts.sgr7Tie ? "#fefefe" : opts.sgr7Bg,
        decscnmOnBg: opts.sgr7Tie ? "#7f7f7f" : opts.decscnmOnBg,
        decscnmOnInkCount: opts.decscnmOnInkCount,
      }),
    )
    const { row } = grade(result)
    expect(row.status).toBe("probe-todo")
  }
})

test("keeps exact Yes and exact No untouched without invoking nearest-colour", async () => {
  const exactYes = await probe.term!(
    pixelReverseVideoArm({ normalBg: "#212734", sgr7Bg: "#dcdcdd", decscnmOnBg: "#dcdcdd" }),
  )
  expect(grade(exactYes).row.status).toBe("supported")
  expect(exactYes.criterionBranch).not.toBe("nearest-solid-color")

  const exactNo = await probe.term!(
    pixelReverseVideoArm({ normalBg: "#212734", sgr7Bg: "#dcdcdd", decscnmOnBg: "#212734" }),
  )
  expect(grade(exactNo).row.status).toBe("unsupported")
  expect(exactNo.criterionBranch).not.toBe("nearest-solid-color")
})
