/**
 * @failure xterm grades extensions.font-ligatures as No when it fell back to DejaVu Sans Mono instead of rendering
 *   JetBrains Mono, or fails to run the "0gQ1&" shape proof (#34529 Piece 86 C).
 * @level l1
 * @consumer Linux xterm ligature shape verifier through unified.ts runProbeBatch and serve.ts.
 */
import { createHash } from "node:crypto"
import { expect, test, vi } from "vitest"
import { inkMaskFromString, MACOS_LIGATURE_FONT, type InkMask } from "./darwin-font-ligatures.ts"
import {
  createLinuxXtermLigatureVerifier,
  parseLinuxXtermLigatureFont,
  renderLinuxFingerprintCells,
} from "./linux-font-ligatures.ts"
import * as disposableReceipt from "./disposable-receipt.ts"
import * as terminalOwnership from "./owned-terminal.ts"
import { runProbeBatch } from "./probes/unified.ts"

const SHA = createHash("sha256").update("jetbrains-mono-2.304").digest("hex")

function makeReceipt(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    proofState: "source-capable",
    requestedFamily: "JetBrains Mono",
    sample: "!= -> => <= ==",
    source: { path: "/nix/store/jb/JetBrainsMono-Regular.ttf", sha256: SHA },
    usualMono: { family: "DejaVu Sans Mono", path: "/nix/store/dv/DejaVuSansMono.ttf" },
    launch: {
      args: ["-name", "terminfo-xterm-container-daemon", "-u8", "-fa", "JetBrains Mono", "-fs", "16"],
      path: "/out/font-source/face.ttf",
      matched: "/out/font-source/face.ttf",
    },
    ...overrides,
  })
}

// 8x10 distinct ink bitmaps for "0gQ1&": JetBrains Mono vs DejaVu Sans Mono vs unrelated fallback.
const JB_BITS = [
  "00000000001111000100001001001010010100100110001001000010001111000000000000000000",
  "00000000001111000100001001000010001111100000001000000010011111000000000000000000",
  "00000000001111000100001001000010010000100100101000111100000001100000000000000000",
  "00000000000110000011100000001000000010000000100000001000001111100000000000000000",
  "00000000001110000100010000111000010010100100010000111010000000000000000000000000",
]
const DV_BITS = [
  "00000000011111100100001001000010010000100100001001000010011111100000000000000000",
  "00000000001111000100001000111100010000000011110001000010001111000000000000000000",
  "00000000011111100100001001000010010000100100001001111110000110000000110000000000",
  "00000000000010000001100000101000000010000000100000001000000010000000000000000000",
  "00000000001100000100100001001000001101000100100001000110001110010000000000000000",
]
const OTHER_BITS = JB_BITS.map(() => "11111111111111110000000000000000111111111111111100000000000000000000000000000000")

function masksToStripRgba(masks: readonly InkMask[]): Uint8Array {
  const cellW = masks[0]!.width
  const cellH = masks[0]!.height
  const stripW = cellW * masks.length
  const out = new Uint8Array(stripW * cellH * 4)
  for (let i = 0; i < masks.length; i++) {
    const mask = masks[i]!
    for (let y = 0; y < cellH; y++) {
      for (let x = 0; x < cellW; x++) {
        const o = (y * stripW + i * cellW + x) * 4
        const v = mask.bits[y * cellW + x] ? 255 : 0
        out[o] = v
        out[o + 1] = v
        out[o + 2] = v
        out[o + 3] = 255
      }
    }
  }
  return out
}

const jbMasks = JB_BITS.map((b) => inkMaskFromString(b, 8, 10))
const dvMasks = DV_BITS.map((b) => inkMaskFromString(b, 8, 10))
const otherMasks = OTHER_BITS.map((b) => inkMaskFromString(b, 8, 10))

test("parseLinuxXtermLigatureFont accepts valid source-capable -fa JetBrains Mono receipt and rejects defective ones", () => {
  const parsed = parseLinuxXtermLigatureFont(makeReceipt())
  expect(parsed).toEqual({
    family: "JetBrains Mono",
    qualifiedLabel: `JetBrains Mono (${SHA})`,
    fontPath: "/nix/store/jb/JetBrainsMono-Regular.ttf",
    sha256: SHA,
    usualMonoPath: "/nix/store/dv/DejaVuSansMono.ttf",
  })
  expect(parseLinuxXtermLigatureFont(makeReceipt({ proofState: "inconclusive" }))).toBeUndefined()
  expect(
    parseLinuxXtermLigatureFont(
      makeReceipt({
        launch: { args: ["-u8"], path: "/out/font-source/face.ttf", matched: "/out/font-source/face.ttf" },
      }),
    ),
  ).toBeUndefined()
  expect(parseLinuxXtermLigatureFont(makeReceipt({ usualMono: null }))).toBeUndefined()
  expect(
    parseLinuxXtermLigatureFont(
      makeReceipt({ usualMono: { family: "DejaVu Sans Mono", path: "/nix/store/jb/JetBrainsMono-Regular.ttf" } }),
    ),
  ).toBeUndefined()
})

test("createLinuxXtermLigatureVerifier qualifies JetBrains Mono 0gQ1& and rejects DejaVu Sans Mono or unrelated fallback", async () => {
  const receipt = parseLinuxXtermLigatureFont(makeReceipt())!
  const verifier = createLinuxXtermLigatureVerifier(receipt, async (fontPath) =>
    fontPath === receipt.fontPath ? jbMasks : dvMasks,
  )

  const matchJb = await verifier.verify({
    rgba: masksToStripRgba(jbMasks),
    stripWidth: 40,
    cellWidth: 8,
    cellHeight: 10,
  })
  expect(matchJb.qualified).toBe(true)
  expect(matchJb.qualifiedLigatureFont).toBe(`JetBrains Mono (${SHA})`)

  const matchDv = await verifier.verify({
    rgba: masksToStripRgba(dvMasks),
    stripWidth: 40,
    cellWidth: 8,
    cellHeight: 10,
  })
  expect(matchDv.qualified).toBe(false)
  expect(matchDv.qualifiedLigatureFont).toBeUndefined()

  const matchOther = await verifier.verify({
    rgba: masksToStripRgba(otherMasks),
    stripWidth: 40,
    cellWidth: 8,
    cellHeight: 10,
  })
  expect(matchOther.qualified).toBe(false)
  expect(matchOther.qualifiedLigatureFont).toBeUndefined()
})

test("renderLinuxFingerprintCells calls magick for all 5 chars of 0gQ1& with +antialias / -antialias", async () => {
  const seenArgs: string[][] = []
  const fakeCell = Buffer.alloc(8 * 10 * 4)
  const masks = await renderLinuxFingerprintCells("/fake/font.ttf", 8, 10, false, async (args) => {
    seenArgs.push(args)
    return fakeCell
  })
  expect(masks).toHaveLength(MACOS_LIGATURE_FONT.fingerprint.length)
  expect(seenArgs.map((a) => a[a.indexOf("-annotate") + 2]).join("")).toBe("0gQ1&")
  expect(seenArgs.every((a) => a.includes("+antialias"))).toBe(true)

  seenArgs.length = 0
  await renderLinuxFingerprintCells("/fake/font.ttf", 8, 10, true, async (args) => {
    seenArgs.push(args)
    return fakeCell
  })
  expect(seenArgs.every((a) => a.includes("-antialias"))).toBe(true)
})

test("real caller (runProbeBatch) grades xterm candidate No as unsupported only when 0gQ1& proves JetBrains Mono, else Open", async () => {
  const receipt = parseLinuxXtermLigatureFont(makeReceipt())!
  const verifier = createLinuxXtermLigatureVerifier(receipt, async (fontPath) =>
    fontPath === receipt.fontPath ? jbMasks : dvMasks,
  )

  async function runXtermLigatures(capturedMasks: readonly InkMask[]) {
    vi.stubEnv("TERMINFO_DISPOSABLE_RECEIPT", "/fixture/disposable-receipt.json")
    vi.spyOn(disposableReceipt, "readDisposableReceipt").mockReturnValue({
      kind: "linux-container",
      declaredTarget: { kind: "app", id: "xterm", version: "414", os: "linux" },
    } as never)
    vi.spyOn(disposableReceipt, "bindReceiptToRun").mockImplementation(() => {})
    vi.spyOn(terminalOwnership, "ownedTerminalVerifiedFor").mockReturnValue(true)
    const pixelGeometry = { cellWidth: 8, cellHeight: 10, textWidth: 640, textHeight: 240 }
    const screen = new Map<string, string>()
    let cursorRow = 1
    let cursorCol = 1
    let refSeq = 0
    try {
      return await runProbeBatch({
        ids: ["extensions.font-ligatures"],
        captureRunId: "0123456789abcdef",
        subject: { kind: "term", id: "xterm", version: "414", os: "linux" },
        ownedTerminal: {
          clipboard: { assertOwned: async () => {}, profile: "default", withClipboardFixture: async () => ({}) },
          geometryAtGrant: { status: "measured", rows: 24, cols: 80, source: "stty" },
          readGeometry: async () => ({ status: "measured", rows: 24, cols: 80, source: "stty" }),
          geometrySource: "stty",
          summary: "{}",
        } as never,
        linuxLigatureFont: {
          family: verifier.fontFamily,
          verify: async ({ cellWidth, cellHeight }) =>
            verifier.verify({ rgba: masksToStripRgba(capturedMasks), stripWidth: 40, cellWidth, cellHeight }),
        },
        prepareCapture: async ({ source }) => {
          source.captureGeometry = {
            geometry: pixelGeometry,
            basis: "test",
            origin: { x: 0, y: 0 },
            calibrationId: "cal-1",
          } as never
        },
        capture: async (req) => {
          refSeq++
          const cells = req.cells ?? { top: 1, left: 1, bottom: 24, right: 80 }
          const chars: string[] = []
          for (let r = cells.top; r <= cells.bottom; r++) {
            for (let c = cells.left; c <= cells.right; c++) chars.push(screen.get(`${r}:${c}`) ?? " ")
          }
          const digest = `sha256:${createHash("sha256").update(chars.join("|")).digest("hex")}`
          return {
            frame: {
              kind: "pixels",
              role: req.role,
              label: req.label,
              ref: `sha256:${refSeq.toString(16).padStart(64, "0")}`,
              capturedAt: refSeq,
              pixelsDigest: digest,
              regionDigest: digest,
              regionRectangle: {
                x: (cells.left - 1) * 8,
                y: (cells.top - 1) * 10,
                width: (cells.right - cells.left + 1) * 8,
                height: (cells.bottom - cells.top + 1) * 10,
              },
            },
            trace: { captureCommand: "test" },
          } as never
        },
        out: {
          write: (s: string) => {
            if (s.includes("\x1b[14t"))
              queueMicrotask(() => process.stdin.emit("data", Buffer.from("\x1b[4;240;640t\x1b[?62;c")))
            else if (s.includes("\x1b[16t"))
              queueMicrotask(() => process.stdin.emit("data", Buffer.from("\x1b[6;10;8t\x1b[?62;c")))
            else if (s.includes("\x1b[18t"))
              queueMicrotask(() => process.stdin.emit("data", Buffer.from("\x1b[8;24;80t\x1b[?62;c")))
            else if (s.includes("\x1b]50;?"))
              queueMicrotask(() => process.stdin.emit("data", Buffer.from("\x1b[?62;c")))
            else if (s === "\x1b[5n") queueMicrotask(() => process.stdin.emit("data", Buffer.from("\x1b[0n")))
            else if (s.includes("\x1b[6n")) queueMicrotask(() => process.stdin.emit("data", Buffer.from("\x1b[2;1R")))
            let i = 0
            while (i < s.length) {
              if (s.startsWith("\x1b[2J", i)) {
                screen.clear()
                i += 4
              } else if (s[i] === "\x1b" && s[i + 1] === "[") {
                const end = s.slice(i + 2).search(/[A-Za-z]/)
                if (end < 0) break
                const cmd = s[i + 2 + end]
                const params = s.slice(i + 2, i + 2 + end)
                if (cmd === "H") {
                  const [r, c] = params.split(";").map((n) => (n ? Number(n) : 1))
                  cursorRow = r || 1
                  cursorCol = c || 1
                }
                i += 3 + end
              } else if (s[i] === "\x1b" && s[i + 1] === "]") {
                const bel = s.indexOf("\x07", i)
                i = bel >= 0 ? bel + 1 : s.length
              } else {
                screen.set(`${cursorRow}:${cursorCol}`, s[i]!)
                cursorCol += 1
                i += 1
              }
            }
            return true
          },
        } as never,
      })
    } finally {
      vi.restoreAllMocks()
      vi.unstubAllEnvs()
    }
  }

  const jbBatch = await runXtermLigatures(jbMasks)
  const jbRow = jbBatch.results.find((r) => r.featureId === "extensions.font-ligatures")
  expect(jbRow?.status).toBe("unsupported")
  expect(jbBatch.rawReplies["collector.linuxFontProof"]).toContain("JetBrains Mono")

  const dvBatch = await runXtermLigatures(dvMasks)
  const dvRow = dvBatch.results.find((r) => r.featureId === "extensions.font-ligatures")
  expect(dvRow?.status).toBe("probe-todo")
  expect(dvBatch.rawReplies["collector.linuxFontProof"]).toContain("DejaVu Sans Mono")
})
