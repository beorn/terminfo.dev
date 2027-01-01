/**
 * @failure Image rows (extensions.sixel, extensions.iterm2-images, extensions.kitty-graphics.unicode-placeholders)
 *   or erase.el-with-attrs stay open on an app colour-space/shade shift, accept a single colour without the second
 *   colour control, accept an app that prints image bytes as text, accept a tie, or turn a mismatch into a No (#34529 Piece 33).
 * @level l1
 * @consumer Real ALL_PROBES term callbacks + run-parser parseObservation.
 * @testonly none
 */
import { createHash } from "node:crypto"
import { afterEach, describe, expect, test, vi } from "vitest"
import { parseObservation } from "../../run-parser/src/observations.ts"
import { ALL_PROBES } from "./index.ts"
import { KITTY_REGION } from "./kitty-capture.ts"
import { checkNearestSolidColor } from "./nearest-solid-color.ts"
import type {
  CaptureRenderingAxes,
  CaptureRequest,
  ObservationFrame,
  ProbeCallbackResult,
  TermProbeSource,
} from "./types.ts"

afterEach(() => {
  vi.useRealTimers()
})

const sha = (tag: string) => `sha256:${createHash("sha256").update(tag).digest("hex")}`

function solidAxes(hex: string): CaptureRenderingAxes {
  return { background: hex, inkColour: hex, inkCount: 0, contrast: 0 }
}

function textAxes(bg: string, ink = "#e6e6e6", inkCount = 24): CaptureRenderingAxes {
  return { background: bg, inkColour: ink, inkCount, contrast: 190 }
}

function verifyWithRunParser(featureId: string, result: ProbeCallbackResult, writes: readonly string[]): void {
  expect(result.observation, result.note).toBeDefined()
  const obs = result.observation!
  const assertions = (result.assertions ?? []).map((a) => ({ ...a, featureId, rawReplyRef: featureId }))
  const screenshotRefs = [...new Set((obs.frames ?? []).map((f) => f.ref))]
  const rawTrace = JSON.stringify({ writes, queries: [], events: [] })
  const parsed = parseObservation(
    { ...obs, featureId, rawReplyRef: featureId },
    "piece33-test",
    new Set([featureId]),
    { [featureId]: rawTrace },
    assertions as never,
    screenshotRefs,
    [],
  )
  expect(parsed.outcome).toBe(obs.outcome)
}

/** Minimal pixel-capturing harness for region-readback probes (`sixel`, `iterm2-images`, `erase.el-with-attrs`). */
async function runRegionProbe(
  featureId: "extensions.sixel" | "extensions.iterm2-images" | "erase.el-with-attrs",
  renderScreen: (
    written: string,
    sentinelGlyph: string,
  ) => { readonly regionTag: string; readonly axes: CaptureRenderingAxes },
) {
  const probe = ALL_PROBES.find((entry) => entry.id === featureId)
  if (!probe?.term) throw new Error(`${featureId} probe missing`)
  const writes: string[] = []
  let buffer = ""
  let sentinel = ""
  let shot = 0
  let clock = 1_700_000_000_000

  const source = {
    kind: "live" as const,
    rows: 24,
    cols: 80,
    now: () => (clock += 50),
    randomUUID: () => "00000000-0000-4000-8000-000000000000",
    captureGeometry: {
      geometry: { cellWidth: 7, cellHeight: 15, textWidth: 560, textHeight: 360 },
      source: "measured by complete raster calibration" as const,
    },
    write: (text: string) => {
      writes.push(text)
      if (text.includes("\x1b[2J")) {
        buffer = text
        sentinel = ""
      } else {
        buffer += text
      }
      // Track the last witness glyph written to the sentinel cell (1-char digit or space after CUP).
      const m = /\x1b\[\d+;\d+H([0-9A-Za-z ])$/.exec(text)
      if (m) sentinel = m[1]!
    },
    query: async () => null,
    queryOutcome: async () => ({ raw: "", rawBase64: "", match: null, reason: "timeout" as const }),
    queryWithSentinel: async () => null,
    queryWithSentinelOutcome: async () => ({ raw: "", rawBase64: "", match: null, reason: "timeout" as const }),
    queryCursorPosition: async () => ({ row: 1, col: 1 }),
    queryMode: async () => null,
    measureRenderedWidth: async () => null,
    capture: async (req: CaptureRequest): Promise<ObservationFrame> => {
      shot++
      const isWitness =
        req.label.includes("baseline") || req.label.includes("paint witness") || req.label.includes("return")
      const rect = req.cells
        ? {
            x: 10 + (req.cells.left - 1) * 7,
            y: 39 + (req.cells.top - 1) * 15,
            width: (req.cells.right - req.cells.left + 1) * 7,
            height: (req.cells.bottom - req.cells.top + 1) * 15,
          }
        : { x: 10, y: 39, width: 7, height: 15 }
      if (isWitness) {
        const wTag = `witness:${sentinel}:${req.cells?.top}:${req.cells?.left}`
        const ref = sha(`frame:${shot}:${wTag}`)
        return {
          kind: "pixels",
          role: req.role,
          label: req.label,
          capturedAt: clock,
          ref,
          sourceRef: ref,
          pixelsDigest: sha(`whole:${wTag}`),
          regionDigest: sha(wTag),
          regionRectangle: rect,
          rendering: sentinel.trim() ? textAxes("#fafafa", "#181818", 12) : solidAxes("#fafafa"),
        }
      }
      const { regionTag, axes } = renderScreen(buffer, sentinel)
      const ref = sha(`frame:${shot}:${regionTag}`)
      return {
        kind: "pixels",
        role: req.role,
        label: req.label,
        capturedAt: clock,
        ref,
        sourceRef: ref,
        pixelsDigest: sha(`whole:${regionTag}`),
        regionDigest: sha(regionTag),
        regionRectangle: rect,
        rendering: axes,
      }
    },
  }

  const result = await probe.term(source as unknown as TermProbeSource)
  return { result, writes }
}

describe("Piece 33: nearest solid-colour rule for images and erase.el-with-attrs", () => {
  test("tie on squared RGB distance stays open (strictly smaller required)", () => {
    // #7f0080 vs #ff0000: (128)^2 + 0 + (128)^2 = 32768; vs #0000ff: (127)^2 + 0 + (127)^2 = 32258.
    // Exact tie: #800080 vs #ff0000: 127^2 + 128^2 = 32513; vs #0000ff: 128^2 + 127^2 = 32513.
    const tie = checkNearestSolidColor({
      foundAxes: solidAxes("#800080"),
      expectedLabel: "red",
      expectedAxes: solidAxes("#ff0000"),
      competitors: [
        { label: "blue", color: "#0000ff" },
        { label: "seed", color: "#fafafa" },
      ],
      mustDifferFrom: ["#fafafa"],
    })
    expect(tie.ok).toBe(false)
    expect(tie.reason).toContain("tied")
  })

  test("extensions.sixel: colour-shifted red (#ff2500) + blue (#0018ff) passes by nearest; exact stays exact; single-colour stays open; bytes-as-text fails", async () => {
    // 1. iTerm2 colour-space shift: Sixel red -> #ff2500 (ref #ff0000), Sixel blue -> #0018ff (ref #0000ff).
    const shifted = await runRegionProbe("extensions.sixel", (buf) => {
      if (buf.includes("\x1bP0;1;0q") && buf.includes("#0;2;100;0;0"))
        return { regionTag: "sixel-red-shifted", axes: solidAxes("#ff2500") }
      if (buf.includes("\x1bP0;1;0q") && buf.includes("#0;2;0;0;100"))
        return { regionTag: "sixel-blue-shifted", axes: solidAxes("#0018ff") }
      if (buf.includes("\x1b[48;2;255;0;0m")) return { regionTag: "sgr-red", axes: solidAxes("#ff0000") }
      if (buf.includes("\x1b[48;2;0;0;255m")) return { regionTag: "sgr-blue", axes: solidAxes("#0000ff") }
      if (buf.includes("0;1;0q")) return { regionTag: "sixel-bytes-text", axes: textAxes("#fafafa", "#181818", 22) }
      return { regionTag: "seed", axes: solidAxes("#fafafa") }
    })
    expect(shifted.result.pass).toBe(true)
    expect(shifted.result.observation?.outcome).toBe("supported")
    expect(shifted.result.criterionBranch).toBe("nearest-solid-color")
    const shiftedBody = JSON.parse(shifted.result.response!)
    expect(shiftedBody.colorDecision).toMatchObject({
      ok: true,
      decidedBy: "nearest",
      found: { red: "#ff2500", blue: "#0018ff" },
      references: { first: "#ff0000", second: "#0000ff", seed: "#fafafa", defaultBackground: "#fafafa" },
    })
    const sixelLabels = (shifted.result.observation?.frames ?? []).map((f) => f.label)
    expect(new Set(sixelLabels).size).toBe(sixelLabels.length)
    expect(sixelLabels).toContain("extensions.sixel: post-sequence target")
    expect(sixelLabels).toContain("extensions.sixel: second image (blue): post-sequence target")
    verifyWithRunParser("extensions.sixel", shifted.result, shifted.writes)

    // 2. Exact match: red === #ff0000 -> exact Yes, never sends a blue sixel.
    const exact = await runRegionProbe("extensions.sixel", (buf) => {
      if (buf.includes("\x1bP0;1;0q") && buf.includes("#0;2;100;0;0"))
        return { regionTag: "sgr-red", axes: solidAxes("#ff0000") }
      if (buf.includes("\x1b[48;2;255;0;0m")) return { regionTag: "sgr-red", axes: solidAxes("#ff0000") }
      if (buf.includes("0;1;0q")) return { regionTag: "sixel-bytes-text", axes: textAxes("#fafafa", "#181818", 22) }
      return { regionTag: "seed", axes: solidAxes("#fafafa") }
    })
    expect(exact.result.observation?.outcome).toBe("supported")
    expect(exact.writes.some((w) => w.includes("#0;2;0;0;100"))).toBe(false)
    expect(JSON.parse(exact.result.response!).colorDecision.decidedBy).toBe("exact")

    // 3. Only one colour passes (blue paints the same red #ff2500) -> stays open, NEVER supported or unsupported.
    const onlyRed = await runRegionProbe("extensions.sixel", (buf) => {
      if (buf.includes("\x1bP0;1;0q")) return { regionTag: "sixel-red-shifted", axes: solidAxes("#ff2500") }
      if (buf.includes("\x1b[48;2;255;0;0m")) return { regionTag: "sgr-red", axes: solidAxes("#ff0000") }
      if (buf.includes("\x1b[48;2;0;0;255m")) return { regionTag: "sgr-blue", axes: solidAxes("#0000ff") }
      if (buf.includes("0;1;0q")) return { regionTag: "sixel-bytes-text", axes: textAxes("#fafafa", "#181818", 22) }
      return { regionTag: "seed", axes: solidAxes("#fafafa") }
    })
    expect(onlyRed.result.observation?.outcome).toBe("inconclusive")

    // 4. Rule f: an app that prints the image's bytes as text must still fail — both when matching `ignored`
    //    (Terminal.app exact No) AND even if the printed bytes differ slightly from `ignored` (stays open, never Yes).
    const printsBytesExact = await runRegionProbe("extensions.sixel", (buf) => {
      if (buf.includes("\x1b[48;2;255;0;0m")) return { regionTag: "sgr-red", axes: solidAxes("#ff0000") }
      if (buf.includes("0;1;0q")) return { regionTag: "printed-bytes", axes: textAxes("#212734", "#e6e6e6", 20) }
      return { regionTag: "seed", axes: solidAxes("#212734") }
    })
    expect(printsBytesExact.result.observation?.outcome).toBe("unsupported")

    const printsBytesDifferentText = await runRegionProbe("extensions.sixel", (buf) => {
      if (buf.includes("\x1bP0;1;0q"))
        return { regionTag: "printed-bytes-with-esc", axes: textAxes("#212734", "#ff2500", 20) }
      if (buf.includes("0;1;0q")) return { regionTag: "printed-bytes-plain", axes: textAxes("#212734", "#e6e6e6", 20) }
      if (buf.includes("\x1b[48;2;255;0;0m")) return { regionTag: "sgr-red", axes: solidAxes("#ff0000") }
      if (buf.includes("\x1b[48;2;0;0;255m")) return { regionTag: "sgr-blue", axes: solidAxes("#0000ff") }
      return { regionTag: "seed", axes: solidAxes("#212734") }
    })
    expect(printsBytesDifferentText.result.observation?.outcome).toBe("inconclusive")
  })

  test("extensions.iterm2-images: colour-shifted red + blue passes by nearest; bytes-as-text fails", async () => {
    const shifted = await runRegionProbe("extensions.iterm2-images", (buf) => {
      if (buf.includes("\x1b]1337;File=") && buf.includes("size=74:"))
        return { regionTag: "img-red-shifted", axes: solidAxes("#ff2500") }
      if (buf.includes("\x1b]1337;File=") && buf.includes("size=73:"))
        return { regionTag: "img-blue-shifted", axes: solidAxes("#0014ff") }
      if (buf.includes("\x1b[48;2;255;0;0m")) return { regionTag: "sgr-red", axes: solidAxes("#ff0000") }
      if (buf.includes("\x1b[48;2;0;0;255m")) return { regionTag: "sgr-blue", axes: solidAxes("#0000ff") }
      if (buf.includes("1337;File=")) return { regionTag: "img-bytes-text", axes: textAxes("#fafafa", "#181818", 30) }
      return { regionTag: "seed", axes: solidAxes("#fafafa") }
    })
    expect(shifted.result.pass).toBe(true)
    expect(shifted.result.observation?.outcome).toBe("supported")
    expect(JSON.parse(shifted.result.response!).colorDecision).toMatchObject({
      ok: true,
      decidedBy: "nearest",
      found: { red: "#ff2500", blue: "#0014ff" },
    })
    const iterm2Labels = (shifted.result.observation?.frames ?? []).map((f) => f.label)
    expect(new Set(iterm2Labels).size).toBe(iterm2Labels.length)
    expect(iterm2Labels).toContain("extensions.iterm2-images: second image (blue): post-sequence target")
    verifyWithRunParser("extensions.iterm2-images", shifted.result, shifted.writes)

    // Rule f: app printing OSC 1337 payload bytes as text stays unsupported.
    const bytesAsText = await runRegionProbe("extensions.iterm2-images", (buf) => {
      if (buf.includes("\x1b[48;2;255;0;0m")) return { regionTag: "sgr-red", axes: solidAxes("#ff0000") }
      if (buf.includes("1337;File=")) return { regionTag: "osc1337-text", axes: textAxes("#212734", "#e6e6e6", 35) }
      return { regionTag: "seed", axes: solidAxes("#212734") }
    })
    expect(bytesAsText.result.observation?.outcome).toBe("unsupported")
  })

  test("extensions.kitty-graphics.unicode-placeholders: iTerm2 and cmux colour-shifted ordinary control passes by nearest while placeholder === ordinary stays exact", async () => {
    const runKittyPlaceholders = async (cfg: {
      readonly bg: string
      readonly firstImage: string
      readonly firstSgr: string
      readonly secondImage: string
      readonly secondSgr: string
      readonly placeholderDiffers?: boolean
    }) => {
      vi.useFakeTimers()
      const probe = ALL_PROBES.find((entry) => entry.id === "extensions.kitty-graphics.unicode-placeholders")!
      const writes: string[] = []
      let state: "blank" | "placeholders" | "first-image" | "second-image" | "first-sgr" | "second-sgr" = "blank"
      let hasVirtual = false
      let lastTransfer: "first" | "second" = "first"
      let shots = 0
      const source = {
        kind: "live" as const,
        rows: 24,
        cols: 80,
        now: () => Date.now(),
        randomUUID: () => "00000a00-0000-4000-8000-000000000000",
        captureGeometry: { geometry: { cellWidth: 8, cellHeight: 17, textWidth: 640, textHeight: 408 } },
        write: (text: string) => {
          writes.push(text)
          if (text.includes("\x1b[2J")) state = "blank"
          if (text.includes("a=d")) hasVirtual = false
          if (text.includes("a=t,")) lastTransfer = text.includes("AMAA") ? "first" : "second"
          if (text.includes("\u{10eeee}")) state = "placeholders"
          if (text.includes("\x1b[48;2;0;192;0m")) state = "first-sgr"
          if (text.includes("\x1b[48;2;0;0;192m")) state = "second-sgr"
        },
        queryWithSentinelOutcome: async (sent: string, pattern: RegExp) => {
          writes.push(sent)
          if (sent.includes("U=1")) hasVirtual = true
          if (sent.includes("a=p")) state = lastTransfer === "first" ? "first-image" : "second-image"
          const placementNumber = /I=(\d+)/.exec(sent)?.[1]
          const id = placementNumber ? `7,I=${placementNumber}` : (/i=(\d+)/.exec(sent)?.[1] ?? "1")
          const raw = `\x1b_Gi=${id};OK\x1b\\\x1b[?62c`
          return { match: pattern.exec(raw), raw, rawBase64: btoa(raw), reason: "reply" as const }
        },
        input: { injectKey: async () => {} },
        readInput: async (pattern: RegExp, _t: number, inject: () => Promise<void>) => {
          await inject()
          return pattern.exec("a")
        },
        capture: async ({ role, label, cells }: CaptureRequest): Promise<ObservationFrame> => {
          shots++
          const isGuard = cells!.left !== KITTY_REGION.left
          const rect = { x: (cells!.left - 1) * 8, y: (cells!.top - 1) * 17, width: 16, height: 34 }
          const ref = sha(`kitty-shot:${shots}`)
          if (isGuard) {
            return {
              kind: "pixels",
              role,
              label,
              ref,
              sourceRef: ref,
              capturedAt: Date.now(),
              pixelsDigest: sha("guard"),
              regionDigest: sha("guard"),
              regionRectangle: rect,
              rendering: textAxes(cfg.bg, "#222222", 30),
            }
          }
          let color = cfg.bg
          let tag = `solid:${cfg.bg}`
          if (state === "placeholders" && hasVirtual) {
            color = cfg.placeholderDiffers ? "#00b000" : cfg.firstImage
            tag = `solid:${color}`
          } else if (state === "first-image") {
            color = cfg.firstImage
            tag = `solid:${color}`
          } else if (state === "second-image") {
            color = cfg.secondImage
            tag = `solid:${color}`
          } else if (state === "first-sgr") {
            color = cfg.firstSgr
            tag = `solid:${color}`
          } else if (state === "second-sgr") {
            color = cfg.secondSgr
            tag = `solid:${color}`
          }
          return {
            kind: "pixels",
            role,
            label,
            ref,
            sourceRef: ref,
            capturedAt: Date.now(),
            pixelsDigest: sha(`whole:${tag}`),
            regionDigest: sha(tag),
            regionRectangle: rect,
            rendering: solidAxes(color),
          }
        },
      }
      const [result] = await Promise.all([probe.term!(source as unknown as TermProbeSource), vi.runAllTimersAsync()])
      return { result, writes }
    }

    // 1. iTerm2 shift (#00c000 vs SGR #00c400): passes Yes.
    const iterm = await runKittyPlaceholders({
      bg: "#fafafa",
      firstImage: "#00c000",
      firstSgr: "#00c400",
      secondImage: "#0000c0",
      secondSgr: "#0000c4",
    })
    expect(iterm.result.observation?.outcome).toBe("supported")
    expect(JSON.parse(iterm.result.response!).ordinaryControl).toMatchObject({
      ok: true,
      decidedBy: "nearest",
      found: { first: "#00c000", second: "#0000c0" },
    })
    verifyWithRunParser("extensions.kitty-graphics.unicode-placeholders", iterm.result, iterm.writes)

    // 2. cmux shift (#00c400 vs SGR #00c000): passes Yes.
    const cmux = await runKittyPlaceholders({
      bg: "#feffff",
      firstImage: "#00c400",
      firstSgr: "#00c000",
      secondImage: "#0000c4",
      secondSgr: "#0000c0",
    })
    expect(cmux.result.observation?.outcome).toBe("supported")

    // 3. Placeholder != ordinary (even though ordinary passes nearest): row stays open (placeholder stays exact!).
    const mismatchPlaceholder = await runKittyPlaceholders({
      bg: "#fafafa",
      firstImage: "#00c000",
      firstSgr: "#00c400",
      secondImage: "#0000c0",
      secondSgr: "#0000c4",
      placeholderDiffers: true,
    })
    expect(mismatchPlaceholder.result.observation?.outcome).toBe("inconclusive")
    expect(mismatchPlaceholder.result.observation?.note).toContain("not pixel-identical to the ordinary placement")
  })

  test("erase.el-with-attrs: Terminal.app shade (#68a46e vs #6caa71, default #212734) passes with in-run default-EL control; exact hits skip it; bad control or wrong shade stays open", async () => {
    // 1. Terminal.app: erased #68a46e, setBg #6caa71, defaultBg #212734, default-EL -> #212734.
    const terminal = await runRegionProbe("erase.el-with-attrs", (buf) => {
      if (buf.includes("\x1b[42m\x1b[0K")) return { regionTag: "erased-green-shade", axes: solidAxes("#68a46e") }
      if (buf.includes("\x1b[0m\x1b[0K")) return { regionTag: "default-bg", axes: solidAxes("#212734") }
      if (buf.includes("\x1b[42mXXXXX")) return { regionTag: "seed-green-X", axes: textAxes("#6caa71", "#e6e6e6", 235) }
      if (buf.includes("\x1b[42m ")) return { regionTag: "written-green-spaces", axes: solidAxes("#6caa71") }
      return { regionTag: "default-bg", axes: solidAxes("#212734") }
    })
    expect(terminal.result.pass).toBe(true)
    expect(terminal.result.observation?.outcome).toBe("supported")
    expect(terminal.result.criterionBranch).toBe("nearest-solid-color")
    const termBody = JSON.parse(terminal.result.response!)
    expect(termBody.colorDecision).toMatchObject({
      ok: true,
      decidedBy: "nearest",
      found: "#68a46e",
      references: { setBackground: "#6caa71", defaultBackground: "#212734", defaultCommandAfter: "#212734" },
      distances: { setBackground: 61, defaultBackground: 24030 },
    })
    verifyWithRunParser("erase.el-with-attrs", terminal.result, terminal.writes)

    // 2. Exact hit (iTerm2 #00c200): passes exact, never runs default-EL (\x1b[0m\x1b[0K).
    const itermExact = await runRegionProbe("erase.el-with-attrs", (buf) => {
      if (buf.includes("\x1b[42m\x1b[0K") || buf.includes("\x1b[42m ")) {
        return { regionTag: "written-green-spaces", axes: solidAxes("#00c200") }
      }
      if (buf.includes("\x1b[42mXXXXX")) return { regionTag: "seed-green-X", axes: textAxes("#00c200", "#101010", 220) }
      return { regionTag: "default-bg", axes: solidAxes("#fafafa") }
    })
    expect(itermExact.result.observation?.outcome).toBe("supported")
    expect(itermExact.writes.some((w) => w.includes("\x1b[0m\x1b[0K"))).toBe(false)
    expect(JSON.parse(itermExact.result.response!).colorDecision).toMatchObject({
      decidedBy: "exact",
      found: "#00c200",
    })

    // 3. Same command WITHOUT set background does NOT give default background -> stays open (never supported/unsupported).
    const badDefaultEl = await runRegionProbe("erase.el-with-attrs", (buf) => {
      if (buf.includes("\x1b[42m\x1b[0K") || buf.includes("\x1b[0m\x1b[0K")) {
        return { regionTag: "always-erased-green", axes: solidAxes("#68a46e") }
      }
      if (buf.includes("\x1b[42mXXXXX")) return { regionTag: "seed-green-X", axes: textAxes("#6caa71", "#e6e6e6", 235) }
      if (buf.includes("\x1b[42m ")) return { regionTag: "written-green-spaces", axes: solidAxes("#6caa71") }
      return { regionTag: "default-bg", axes: solidAxes("#212734") }
    })
    expect(badDefaultEl.result.observation?.outcome).toBe("inconclusive")

    // 4. Erased shade nearer to default bg (#252b38) than to set bg (#6caa71) -> stays open, NEVER a No!
    const nearerDefault = await runRegionProbe("erase.el-with-attrs", (buf) => {
      if (buf.includes("\x1b[42m\x1b[0K")) return { regionTag: "erased-near-default", axes: solidAxes("#252b38") }
      if (buf.includes("\x1b[0m\x1b[0K")) return { regionTag: "default-bg", axes: solidAxes("#212734") }
      if (buf.includes("\x1b[42mXXXXX")) return { regionTag: "seed-green-X", axes: textAxes("#6caa71", "#e6e6e6", 235) }
      if (buf.includes("\x1b[42m ")) return { regionTag: "written-green-spaces", axes: solidAxes("#6caa71") }
      return { regionTag: "default-bg", axes: solidAxes("#212734") }
    })
    expect(nearerDefault.result.observation?.outcome).toBe("inconclusive")
  })
})
