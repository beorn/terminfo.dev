/**
 * @failure Piece 130 regressions: positive OSC 4/10/11/12/21/104/110/111/112 replies skip picture verification when
 *   calibrated pixel capture is available, fail to try a second colour on baseline match, fail to surface visual
 *   contradictions, fail to run made-up reset persistence for OSC 110/111 inside multiplexers, or regress query-only
 *   runs without captureGeometry.
 * @level l1
 * @consumer Piece 130 (#34529) — color-by-picture verification across text color, background, palette, cursor, and OSC 21.
 * @testonly none
 */
import { createHash } from "node:crypto"
import { describe, expect, test } from "vitest"
import { ALL_PROBES } from "./index.ts"
import type { CaptureRequest, ObservationFrame, TermProbeSource } from "./types.ts"
import { evidenceFacts, evidenceSentences } from "../../../docs/data/evidence-messages.ts"
import { testedMethodOf } from "../../../docs/.vitepress/theme/card-explain.ts"

const UNDECIDED_PICTURE_NOTE = "The picture check did not settle this color; the result stays on the app's answer."

const digest = (seed: string) => `sha256:${createHash("sha256").update(seed).digest("hex")}`

const CALIBRATED_GEOMETRY = {
  geometry: { cellWidth: 8, cellHeight: 20, textWidth: 640, textHeight: 480 },
  source: "calibrated test geometry",
}

function laterCells(writes: readonly string[]): string {
  const sent = writes.join("")
  return digest(`later:${sent.lastIndexOf("NEW") > sent.lastIndexOf("\x1b[2J")}`)
}

function makeTextColourHarness(options: {
  readonly kind: "fg" | "bg" | "palette" | "osc21"
  readonly setWorks: boolean
  readonly resetWorks: boolean
  readonly baselineColour?: "default" | "12/34/56"
  readonly insideMultiplexer?: boolean
  readonly calibrated?: boolean
  readonly disposable?: boolean
  readonly unstableSetup2?: boolean
}) {
  const startRgb = options.baselineColour === "12/34/56" ? "rgb:1212/3434/5656" : "rgb:1010/2020/3030"
  let repliedRgb = startRgb
  const initialPainted = options.baselineColour === "12/34/56" ? "12/34/56" : "default"
  let paintedColour = initialPainted
  let activeSgr: string | null = null
  let paintedCell = initialPainted
  let paints = 0
  const writes: string[] = []
  const requests: CaptureRequest[] = []
  const refused: string[] = []

  const normalize16 = (rgb: string) =>
    rgb.replace(/^rgb:([0-9a-f]{2})\/([0-9a-f]{2})\/([0-9a-f]{2})$/i, "rgb:$1$1/$2$2/$3$3")

  const token =
    /\x1b\[(?:38;5;(\d+)|48;2;(\d+;\d+;\d+)|0)m|\x1b\]21;foreground=(rgb:[^\x07\x1b]+)\x1b\\|\x1b\](4;(\d+)|10|11);(rgb:[^\x07\x1b]+)\x07|\x1b\](104(?:;\d+)?|110|111)\x07|XX/g

  const write = (text: string) => {
    writes.push(text)
    for (const match of text.matchAll(token)) {
      const [whole, fgIdx, bgRgb, osc21Rgb, oscSlot, palIdx, oscRgb, resetSlot] = match
      if (whole === "\x1b[0m") {
        activeSgr = null
      } else if (fgIdx !== undefined) {
        activeSgr = fgIdx === "240" ? null : `sgr-fg-${fgIdx}`
      } else if (bgRgb !== undefined) {
        activeSgr = `sgr-bg-${bgRgb}`
      } else if (osc21Rgb !== undefined && options.kind === "osc21") {
        repliedRgb = normalize16(osc21Rgb)
        if (options.setWorks) {
          paintedColour = osc21Rgb === startRgb ? initialPainted : osc21Rgb.replace(/^rgb:/i, "")
        }
      } else if (oscSlot !== undefined && oscRgb !== undefined) {
        if (options.kind === "palette" && oscSlot.startsWith("4;")) {
          if (palIdx === "0") repliedRgb = normalize16(oscRgb)
          if (palIdx === "240" && options.setWorks) paintedColour = oscRgb.replace(/^rgb:/i, "")
        } else if (options.kind === "fg" && oscSlot === "10") {
          repliedRgb = normalize16(oscRgb)
          if (options.setWorks) {
            paintedColour = oscRgb === startRgb ? initialPainted : oscRgb.replace(/^rgb:/i, "")
          }
        } else if (options.kind === "bg" && oscSlot === "11") {
          repliedRgb = normalize16(oscRgb)
          if (options.setWorks) {
            paintedColour = oscRgb === startRgb ? initialPainted : oscRgb.replace(/^rgb:/i, "")
          }
        }
      } else if (resetSlot !== undefined) {
        if (options.kind === "palette" && resetSlot.startsWith("104")) {
          if (resetSlot === "104;0") repliedRgb = startRgb
          if (resetSlot === "104;240" && options.resetWorks) paintedColour = initialPainted
        } else if ((options.kind === "fg" || options.kind === "osc21") && resetSlot === "110") {
          repliedRgb = startRgb
          if (options.resetWorks) paintedColour = initialPainted
        } else if (options.kind === "bg" && resetSlot === "111") {
          repliedRgb = startRgb
          if (options.resetWorks) paintedColour = initialPainted
        }
      } else if (whole === "XX") {
        paintedCell = activeSgr ?? paintedColour
      }
    }
    if (/\x1b\[\d+;\d+H[ 0-9]$/.test(text)) paints += 1
    if (text.includes("XX")) paints += 1
  }

  let taken = 0
  const capture = async (request: CaptureRequest): Promise<ObservationFrame> => {
    requests.push(request)
    taken += 1
    const single =
      request.cells !== undefined &&
      request.cells.top === request.cells.bottom &&
      request.cells.left === request.cells.right
    const destabilize =
      options.unstableSetup2 === true &&
      !single &&
      writes.some((w) => w.includes("rgb:12/34/56")) &&
      (request.role === "control" || writes.some((w) => w.includes("rgb:c0/40/20"))) &&
      !writes.some((w) => w.includes("NEW"))
    const cellState =
      paintedCell === "12/34/56"
        ? options.kind === "bg"
          ? "sgr-bg-18;52;86"
          : "osc-123456"
        : paintedCell === "c0/40/20"
          ? options.kind === "bg"
            ? "sgr-bg-192;64;32"
            : "osc-c04020"
          : paintedCell
    return {
      role: request.role,
      label: request.label,
      capturedAt: taken,
      ref: digest(`${request.label}#${taken}`),
      regionDigest: single
        ? digest(`witness:${paints}`)
        : destabilize
          ? digest(`unstable:${taken}`)
          : digest(`region:${cellState}`),
      pixelsDigest: digest(`window:${single ? paints : destabilize ? taken : cellState}`),
      ...(request.controlCells && { controlRegionDigest: laterCells(writes) }),
    }
  }

  const ctx = {
    kind: "live",
    now: () => Date.now(),
    cols: 80,
    rows: 24,
    write,
    disposableTerminal: options.disposable ?? true,
    insideMultiplexer: options.insideMultiplexer ?? false,
    captureKind: "pixels" as const,
    capture,
    refuseLaterCaptures: (reason: string) => {
      refused.push(reason)
    },
    ...(options.calibrated !== false && { captureGeometry: CALIBRATED_GEOMETRY }),
    queryCursorPosition: async () => null,
    measureRenderedWidth: async () => ({ kind: "no-reply", step: "sample" }) as const,
    query: async () => null,
    queryWithSentinel: async () => null,
    queryOutcome: async () => ({ match: null, reason: "timeout", raw: "", rawBase64: "" }),
    queryWithSentinelOutcome: async (sequence: string, pattern?: RegExp) => {
      if (sequence === "\x1b]21;foreground=?\x1b\\") {
        const raw = `\x1b]21;foreground=${repliedRgb}\x1b\\`
        return { match: (pattern ?? /.*/).exec(raw), reason: "reply", raw, rawBase64: btoa(raw) }
      }
      const queryMatch = /^\x1b\](4;0|10|11);\?\x07$/.exec(sequence)
      if (queryMatch) {
        const raw = `\x1b]${queryMatch[1]};${repliedRgb}\x07`
        return { match: (pattern ?? /.*/).exec(raw), reason: "reply", raw, rawBase64: btoa(raw) }
      }
      return { match: null, reason: "sentinel", raw: "", rawBase64: "" }
    },
  } as unknown as TermProbeSource

  return { ctx, writes, requests, refused }
}

function makeCursorHarness(options: {
  readonly setWorks: boolean
  readonly resetWorks: boolean
  readonly baselineColour?: "default" | "c0/40/20" | "12/34/56"
  readonly insideMultiplexer?: boolean
  readonly calibrated?: boolean
}) {
  const startRgb =
    options.baselineColour === "c0/40/20"
      ? "rgb:c0c0/4040/2020"
      : options.baselineColour === "12/34/56"
        ? "rgb:1212/3434/5656"
        : "rgb:2020/2020/2020"
  let repliedRgb = startRgb
  const initialVisual = options.baselineColour ?? "default"
  let visualColour = initialVisual
  let visible = true
  let drawnCell: string | null = null
  const writes: string[] = []
  const requests: CaptureRequest[] = []
  const refused: string[] = []

  const normalize16 = (rgb: string) =>
    rgb.replace(/^rgb:([0-9a-f]{2})\/([0-9a-f]{2})\/([0-9a-f]{2})$/i, "rgb:$1$1/$2$2/$3$3")

  const write = (text: string) => {
    writes.push(text)
    if (text.includes("\x1b[?25l")) visible = false
    if (text.includes("\x1b[?25h")) visible = true
    if (text.includes("\x1b[48;2;192;64;32m")) drawnCell = "drawn-c04020"
    else if (text.includes(" \x1b[2;3H")) drawnCell = null
    for (const m of text.matchAll(/\x1b\]12;(rgb:[^\x07\x1b]+)\x07|\x1b\]112\x07/g)) {
      if (m[0] === "\x1b]112\x07") {
        repliedRgb = startRgb
        if (options.resetWorks) visualColour = initialVisual
      } else if (m[1]) {
        repliedRgb = normalize16(m[1])
        if (options.setWorks) {
          visualColour = m[1] === startRgb ? initialVisual : m[1].replace(/^rgb:/i, "")
        }
      }
    }
  }

  let taken = 0
  const capture = async (request: CaptureRequest): Promise<ObservationFrame> => {
    requests.push(request)
    taken += 1
    const state = drawnCell ?? (visible ? `cursor:${visualColour}` : "hidden")
    return {
      role: request.role,
      label: request.label,
      capturedAt: taken,
      ref: digest(`${request.label}#${taken}`),
      regionDigest: digest(state),
      pixelsDigest: digest(`win:${state}`),
      regionRectangle: { x: 16, y: 20, width: 8, height: 20 },
      ...(request.controlCells && { controlRegionDigest: laterCells(writes) }),
    }
  }

  const ctx = {
    kind: "live",
    now: () => Date.now(),
    cols: 80,
    rows: 24,
    write,
    disposableTerminal: true as const,
    insideMultiplexer: options.insideMultiplexer ?? false,
    captureKind: "pixels" as const,
    capture,
    refuseLaterCaptures: (reason: string) => {
      refused.push(reason)
    },
    ...(options.calibrated !== false && { captureGeometry: CALIBRATED_GEOMETRY }),
    queryCursorPosition: async () => ({ row: 2, col: 3 }),
    measureRenderedWidth: async () => ({ kind: "no-reply", step: "sample" }) as const,
    query: async () => null,
    queryWithSentinel: async () => null,
    queryOutcome: async () => ({ match: null, reason: "timeout", raw: "", rawBase64: "" }),
    queryWithSentinelOutcome: async (sequence: string, pattern?: RegExp) => {
      if (sequence === "\x1b]12;?\x07") {
        const raw = `\x1b]12;${repliedRgb}\x07`
        return { match: (pattern ?? /.*/).exec(raw), reason: "reply", raw, rawBase64: btoa(raw) }
      }
      return { match: null, reason: "sentinel", raw: "", rawBase64: "" }
    },
  } as unknown as TermProbeSource

  return { ctx, writes, requests, refused }
}

describe("Piece 130: color picture checks after positive query replies", () => {
  test.each([
    ["extensions.osc10-fg-color", "fg"],
    ["extensions.osc11-bg-color", "bg"],
    ["extensions.osc4-palette", "palette"],
    ["extensions.osc21-kitty-color", "osc21"],
  ] as const)(
    "%s confirms by screenshot after positive reply, retries second colour on #123456 baseline, and flags visual contradiction as unsupported",
    async (featureId, kind) => {
      const probe = ALL_PROBES.find((p) => p.id === featureId)!

      // 1. Picture confirms set -> Supported (screenshot)
      const ok = makeTextColourHarness({ kind, setWorks: true, resetWorks: true })
      const okRes = await probe.term!(ok.ctx)
      expect(okRes.observation?.outcome).toBe("supported")
      expect(okRes.observation?.assertionType).toBe("screenshot")
      expect(ok.requests.length).toBeGreaterThan(0)

      // 2. Baseline already #123456 -> fallback #c04020 confirms -> Supported (screenshot)
      // (For bg, #123456 equals the 48;2;18;52;86 reference itself, so only fg/palette/osc21 have a distinct SGR 12 control.)
      if (kind !== "bg") {
        const fb = makeTextColourHarness({ kind, setWorks: true, resetWorks: true, baselineColour: "12/34/56" })
        const fbRes = await probe.term!(fb.ctx)
        expect(fbRes.observation?.outcome).toBe("supported")
        expect(fbRes.observation?.assertionType).toBe("screenshot")
        expect(fb.writes.some((w) => w.includes("rgb:c0/40/20"))).toBe(true)
      }

      // 3. Picture contradicts reply (neither #123456 nor #c04020 changed pixels) -> Unsupported (screenshot)
      const bad = makeTextColourHarness({ kind, setWorks: false, resetWorks: true })
      const badRes = await probe.term!(bad.ctx)
      expect(badRes.observation?.outcome).toBe("unsupported")
      expect(badRes.observation?.assertionType).toBe("screenshot")
      expect(badRes.note).toContain("neither #123456 nor #c04020")

      // 4. Without calibrated captureGeometry, keeps query_reply Supported with 0 captures
      const noCal = makeTextColourHarness({ kind, setWorks: false, resetWorks: true, calibrated: false })
      const noCalRes = await probe.term!(noCal.ctx)
      expect(noCalRes.observation?.outcome).toBe("supported")
      expect(noCalRes.observation?.assertionType).toBe("query_reply")
      expect(noCal.requests).toHaveLength(0)

      // 5. Undecided second picture keeps query_reply Supported, keeps pictureFrames, and card does not claim a picture
      const und = makeTextColourHarness({ kind, setWorks: false, resetWorks: true, unstableSetup2: true })
      const undRes = await probe.term!(und.ctx)
      expect(undRes.pass).toBe(true)
      expect(undRes.observation?.outcome).toBe("supported")
      expect(undRes.observation?.assertionType).toBe("query_reply")
      expect(undRes.observation?.frames).toBeUndefined()
      expect(undRes.observation?.screenshotRef).toBeUndefined()
      expect(undRes.note).toBe(UNDECIDED_PICTURE_NOTE)
      const undCallback = JSON.parse(undRes.response ?? "{}")
      expect(undCallback.pictureUndecided).toBe(UNDECIDED_PICTURE_NOTE)
      expect(Array.isArray(undCallback.pictureFrames) && undCallback.pictureFrames.length).toBeGreaterThan(0)
      const sampleQuery =
        kind === "osc21"
          ? { sequence: "\x1b]21;foreground=?\x1b\\", match: ["\x1b]21;foreground=rgb:1010/2020/3030\x1b\\"] }
          : kind === "palette"
            ? { sequence: "\x1b]4;0;?\x07", match: ["\x1b]4;0;rgb:1010/2020/3030\x07"] }
            : kind === "bg"
              ? { sequence: "\x1b]11;?\x07", match: ["\x1b]11;rgb:1010/2020/3030\x07"] }
              : { sequence: "\x1b]10;?\x07", match: ["\x1b]10;rgb:1010/2020/3030\x07"] }
      const undFacts = evidenceFacts({
        runId: "test-run",
        os: "linux",
        featureId,
        subjectKind: "term",
        subjectId: "xterm",
        status: "supported",
        assertionType: "query_reply",
        writes: [],
        queries: [sampleQuery],
        callback: undCallback,
        exchangeExtra: { captures: [{ label: "undecided" }] },
        frameKinds: [],
        assertions: undRes.assertions ?? [],
      })
      expect(undFacts.kind).toBe("byte-reply")
      expect(evidenceSentences(featureId, undFacts).join(" ")).not.toMatch(/screenshot|picture/i)
      expect(testedMethodOf("query_reply", "term", { steps: [] })).toBe("reply")

      // 6. Card rendering accepts both Supported and Unsupported screenshot contradictions
      for (const [status, res] of [
        ["supported", okRes],
        ["unsupported", badRes],
      ] as const) {
        const facts = evidenceFacts({
          runId: "test-run",
          os: "linux",
          featureId,
          subjectKind: "term",
          subjectId: "xterm",
          status,
          assertionType: "screenshot",
          writes: [],
          queries: [],
          callback: JSON.parse(res.response ?? "{}"),
          exchangeExtra: {},
          frameKinds: [],
          assertions: res.assertions ?? [],
        })
        expect(evidenceSentences(featureId, facts).length).toBeGreaterThan(0)
      }
    },
  )

  test.each([
    ["extensions.osc104-reset-palette", "palette"],
    ["extensions.osc110-reset-fg", "fg"],
    ["extensions.osc111-reset-bg", "bg"],
  ] as const)(
    "%s verifies positive reset reply by screenshot, flags kept colour as unsupported, and supports mux made-up persistence",
    async (featureId, kind) => {
      const probe = ALL_PROBES.find((p) => p.id === featureId)!

      // 1. Direct app confirm -> Supported (screenshot)
      const ok = makeTextColourHarness({ kind, setWorks: true, resetWorks: true })
      const okRes = await probe.term!(ok.ctx)
      expect(okRes.observation?.outcome).toBe("supported")
      expect(okRes.observation?.assertionType).toBe("screenshot")

      // 2. Direct app contradiction (reply claims reset, picture keeps set colour) -> Unsupported (screenshot)
      const kept = makeTextColourHarness({ kind, setWorks: true, resetWorks: false })
      const keptRes = await probe.term!(kept.ctx)
      expect(keptRes.observation?.outcome).toBe("unsupported")
      expect(keptRes.observation?.assertionType).toBe("screenshot")
      if (kind !== "palette") expect(kept.refused.length).toBeGreaterThan(0)

      // 3. Multiplexer confirm (madeUp persistence control now covers palette, fg, AND bg) -> Supported (screenshot)
      const muxOk = makeTextColourHarness({ kind, setWorks: true, resetWorks: true, insideMultiplexer: true })
      const muxRes = await probe.term!(muxOk.ctx)
      expect(muxRes.observation?.outcome).toBe("supported")
      expect(muxRes.observation?.assertionType).toBe("screenshot")

      // 4. Undecided pictures (no visible colour change to reset, or mux colour stayed) keep query_reply Supported
      for (const opts of [
        { kind, setWorks: false, resetWorks: true },
        { kind, setWorks: true, resetWorks: false, insideMultiplexer: true },
      ] as const) {
        const und = makeTextColourHarness(opts)
        const undRes = await probe.term!(und.ctx)
        expect(undRes.pass).toBe(true)
        expect(undRes.observation?.outcome).toBe("supported")
        expect(undRes.observation?.assertionType).toBe("query_reply")
        expect(undRes.observation?.frames).toBeUndefined()
        expect(undRes.observation?.screenshotRef).toBeUndefined()
        expect(undRes.note).toBe(UNDECIDED_PICTURE_NOTE)
        const undCallback = JSON.parse(undRes.response ?? "{}")
        expect(undCallback.pictureUndecided).toBe(UNDECIDED_PICTURE_NOTE)
        expect(Array.isArray(undCallback.pictureFrames) && undCallback.pictureFrames.length).toBeGreaterThan(0)
        const sampleQuery =
          kind === "palette"
            ? { sequence: "\x1b]4;0;?\x07", match: ["\x1b]4;0;rgb:1010/2020/3030\x07"] }
            : kind === "bg"
              ? { sequence: "\x1b]11;?\x07", match: ["\x1b]11;rgb:1010/2020/3030\x07"] }
              : { sequence: "\x1b]10;?\x07", match: ["\x1b]10;rgb:1010/2020/3030\x07"] }
        const undFacts = evidenceFacts({
          runId: "test-run",
          os: "linux",
          featureId,
          subjectKind: "term",
          subjectId: "xterm",
          status: "supported",
          assertionType: "query_reply",
          writes: [],
          queries: [sampleQuery],
          callback: undCallback,
          exchangeExtra: { captures: [{ label: "undecided" }] },
          frameKinds: [],
          assertions: undRes.assertions ?? [],
        })
        expect(undFacts.kind).toBe("byte-reply")
        expect(evidenceSentences(featureId, undFacts).join(" ")).not.toMatch(/screenshot|picture/i)
      }

      // 5. Without calibrated captureGeometry -> keeps query_reply Supported with 0 captures
      const noCal = makeTextColourHarness({ kind, setWorks: false, resetWorks: false, calibrated: false })
      const noCalRes = await probe.term!(noCal.ctx)
      expect(noCalRes.observation?.outcome).toBe("supported")
      expect(noCalRes.observation?.assertionType).toBe("query_reply")
      expect(noCal.requests).toHaveLength(0)
    },
  )

  test("extensions.osc12-cursor-color and extensions.osc112-reset-cursor verify positive replies by picture and handle fallback colour + card rendering", async () => {
    const osc12 = ALL_PROBES.find((p) => p.id === "extensions.osc12-cursor-color")!
    const osc112 = ALL_PROBES.find((p) => p.id === "extensions.osc112-reset-cursor")!

    // OSC 12 confirm, fallback on #c04020 baseline, and visual contradiction
    const c12Ok = makeCursorHarness({ setWorks: true, resetWorks: true })
    const c12OkRes = await osc12.term!(c12Ok.ctx)
    expect(c12OkRes.observation?.outcome).toBe("supported")
    expect(c12OkRes.observation?.assertionType).toBe("screenshot")
    expect(c12OkRes.note).toContain("confirmed by picture and query reply")

    const c12Fb = makeCursorHarness({ setWorks: true, resetWorks: true, baselineColour: "c0/40/20" })
    const c12FbRes = await osc12.term!(c12Fb.ctx)
    expect(c12FbRes.observation?.outcome).toBe("supported")
    expect(c12FbRes.observation?.assertionType).toBe("screenshot")
    expect(c12Fb.writes.some((w) => w.includes("rgb:12/34/56"))).toBe(true)

    const c12Bad = makeCursorHarness({ setWorks: false, resetWorks: true })
    const c12BadRes = await osc12.term!(c12Bad.ctx)
    expect(c12BadRes.observation?.outcome).toBe("unsupported")
    expect(c12BadRes.observation?.assertionType).toBe("screenshot")
    expect(c12BadRes.note).toContain("neither #c04020 nor #123456")

    // OSC 12 undecided inside multiplexer (unchanged cursor, no color control) keeps query_reply Supported
    const c12Mux = makeCursorHarness({ setWorks: false, resetWorks: true, insideMultiplexer: true })
    const c12MuxRes = await osc12.term!(c12Mux.ctx)
    expect(c12MuxRes.pass).toBe(true)
    expect(c12MuxRes.observation?.outcome).toBe("supported")
    expect(c12MuxRes.observation?.assertionType).toBe("query_reply")
    expect(c12MuxRes.observation?.frames).toBeUndefined()
    expect(c12MuxRes.observation?.screenshotRef).toBeUndefined()
    expect(c12MuxRes.note).toBe(UNDECIDED_PICTURE_NOTE)
    const c12MuxCb = JSON.parse(c12MuxRes.response ?? "{}")
    expect(c12MuxCb.pictureUndecided).toBe(UNDECIDED_PICTURE_NOTE)
    expect(c12MuxCb.pictureReason).toContain("no control shows another color here")
    expect(Array.isArray(c12MuxCb.pictureFrames) && c12MuxCb.pictureFrames.length).toBeGreaterThan(0)
    const c12UndFacts = evidenceFacts({
      runId: "test-run",
      os: "linux",
      featureId: "extensions.osc12-cursor-color",
      subjectKind: "term",
      subjectId: "tmux",
      status: "supported",
      assertionType: "query_reply",
      writes: [],
      queries: [{ sequence: "\x1b]12;?\x07", match: ["\x1b]12;rgb:2020/2020/2020\x07"] }],
      callback: c12MuxCb,
      exchangeExtra: { captures: [{ label: "undecided" }] },
      frameKinds: [],
      assertions: c12MuxRes.assertions ?? [],
    })
    expect(c12UndFacts.kind).toBe("byte-reply")
    expect(evidenceSentences("extensions.osc12-cursor-color", c12UndFacts).join(" ")).not.toMatch(/screenshot|picture/i)

    // OSC 112 confirm, fallback on #123456 baseline (including evidenceFacts card check), and visual contradiction
    const c112Ok = makeCursorHarness({ setWorks: true, resetWorks: true, baselineColour: "12/34/56" })
    const c112OkRes = await osc112.term!(c112Ok.ctx)
    expect(c112OkRes.observation?.outcome).toBe("supported")
    expect(c112OkRes.observation?.assertionType).toBe("screenshot")
    const c112Facts = evidenceFacts({
      runId: "test-run",
      os: "linux",
      featureId: "extensions.osc112-reset-cursor",
      subjectKind: "term",
      subjectId: "xterm",
      status: "supported",
      assertionType: "screenshot",
      writes: [],
      queries: [],
      callback: JSON.parse(c112OkRes.response ?? "{}"),
      exchangeExtra: {},
      frameKinds: [],
      assertions: c112OkRes.assertions ?? [],
    })
    expect(evidenceSentences("extensions.osc112-reset-cursor", c112Facts).join(" ")).toContain("OSC 112 restored")

    const c112Bad = makeCursorHarness({ setWorks: true, resetWorks: false })
    const c112BadRes = await osc112.term!(c112Bad.ctx)
    expect(c112BadRes.observation?.outcome).toBe("unsupported")
    expect(c112BadRes.observation?.assertionType).toBe("screenshot")

    // OSC 112 undecided (set ignored / mux colour stayed) keeps query_reply Supported and card claims no picture
    for (const opts of [
      { setWorks: false, resetWorks: true },
      { setWorks: true, resetWorks: false, insideMultiplexer: true },
    ] as const) {
      const c112Und = makeCursorHarness(opts)
      const c112UndRes = await osc112.term!(c112Und.ctx)
      expect(c112UndRes.pass).toBe(true)
      expect(c112UndRes.observation?.outcome).toBe("supported")
      expect(c112UndRes.observation?.assertionType).toBe("query_reply")
      expect(c112UndRes.observation?.frames).toBeUndefined()
      expect(c112UndRes.observation?.screenshotRef).toBeUndefined()
      expect(c112UndRes.note).toBe(UNDECIDED_PICTURE_NOTE)
      const c112UndCb = JSON.parse(c112UndRes.response ?? "{}")
      expect(c112UndCb.pictureUndecided).toBe(UNDECIDED_PICTURE_NOTE)
      expect(Array.isArray(c112UndCb.pictureFrames) && c112UndCb.pictureFrames.length).toBeGreaterThan(0)
      const c112UndFacts = evidenceFacts({
        runId: "test-run",
        os: "linux",
        featureId: "extensions.osc112-reset-cursor",
        subjectKind: "term",
        subjectId: "tmux",
        status: "supported",
        assertionType: "query_reply",
        writes: [],
        queries: [{ sequence: "\x1b]12;?\x07", match: ["\x1b]12;rgb:2020/2020/2020\x07"] }],
        callback: c112UndCb,
        exchangeExtra: { captures: [{ label: "undecided" }] },
        frameKinds: [],
        assertions: c112UndRes.assertions ?? [],
      })
      expect(c112UndFacts.kind).toBe("byte-reply")
      expect(evidenceSentences("extensions.osc112-reset-cursor", c112UndFacts).join(" ")).not.toMatch(
        /screenshot|picture/i,
      )
    }

    // Without captureGeometry -> query_reply Supported with 0 captures
    const c12NoCal = makeCursorHarness({ setWorks: false, resetWorks: false, calibrated: false })
    expect((await osc12.term!(c12NoCal.ctx)).observation?.assertionType).toBe("query_reply")
    expect(c12NoCal.requests).toHaveLength(0)
    const c112NoCal = makeCursorHarness({ setWorks: false, resetWorks: false, calibrated: false })
    expect((await osc112.term!(c112NoCal.ctx)).observation?.assertionType).toBe("query_reply")
    expect(c112NoCal.requests).toHaveLength(0)
  })
})
