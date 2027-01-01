/**
 * Tests for Piece 46 Step 2: Kitty graphics with lowercase `i=` when uppercase `I=` is silent and `a=q,i=31` answers OK.
 *
 * Verifies:
 * - `transmit` and `display` use lowercase `i=` and grade Yes ONLY by captured pixels (matching independent SGR reference
 *   twice, distinct from blank) — NEVER by `;OK` alone (missing capture, mismatched pixels, or transfer/placement error
 *   all stay Open);
 * - `animation` and `unicode-placeholders` pass prerequisite via lowercase `i=` and keep their full protocol-prescribed
 *   picture-only probes;
 * - Zero change to terminals that already answer `I=` or stay silent on both `I=` and `a=q,i=31`.
 */
import { describe, expect, it } from "vitest"
import { ALL_PROBES, isDeclaredUntestable, type TermProbeSource } from "./index.ts"
import { KITTY_ROW_IMAGES } from "./kitty-capture.ts"

const probeFor = (id: string) => ALL_PROBES.find((p) => p.id === id)!.term!

interface FakeKittyTermOpts {
  readonly answerUppercaseI?: boolean
  readonly answerQueryOk?: boolean
  readonly clientTransmitReply?: string
  readonly placementReply?: string
  readonly hasCapture?: boolean
  readonly renderMatchesSgr?: boolean
}

function makeFakeTerm(opts: FakeKittyTermOpts = {}) {
  const writes: string[] = []
  let activeColor: string | null = null
  let placedColor: string | null = null
  let storedColor: string | null = null
  let sgrColor: string | null = null
  let frameSeq = 0

  const handleSeq = (seq: string): { raw: string; match: RegExpMatchArray | null; reason: "reply" | "sentinel" } => {
    writes.push(seq)
    if (seq.includes("a=q") && seq.includes("i=31")) {
      if (opts.answerQueryOk) {
        const raw = "\x1b_Gi=31;OK\x1b\\\x1b[?1;2c"
        return { raw, match: /\x1b_Gi=31;([^\x1b]+)\x1b\\/.exec(raw), reason: "reply" }
      }
      return { raw: "\x1b[?1;2c", match: null, reason: "sentinel" }
    }
    const upperI = /I=(\d+)/.exec(seq)
    if (upperI) {
      if (opts.answerUppercaseI) {
        const raw = `\x1b_Gi=42,I=${upperI[1]};OK\x1b\\\x1b[?1;2c`
        return { raw, match: new RegExp(`\\x1b_G([^;\\x1b]*);([^\\x1b]+)\\x1b\\\\`).exec(raw), reason: "reply" }
      }
      return { raw: "\x1b[?1;2c", match: null, reason: "sentinel" }
    }
    const lowerI = /a=([tp]),[^;\x1b]*i=(\d+)/.exec(seq) ?? /i=(\d+),[^;\x1b]*a=([tp])/.exec(seq)
    if (lowerI) {
      const action = lowerI[1] === "t" || lowerI[1] === "p" ? lowerI[1] : lowerI[2]!
      const id = lowerI[1] === "t" || lowerI[1] === "p" ? lowerI[2]! : lowerI[1]!
      if (action === "t") {
        const payload = seq.split(";")[1]?.split("\x1b")[0] ?? ""
        const bytes = Buffer.from(payload, "base64")
        storedColor = bytes.length >= 3 ? `${bytes[0]},${bytes[1]},${bytes[2]}` : "unknown"
        const replyMsg = opts.clientTransmitReply ?? "OK"
        const raw = `\x1b_Gi=${id};${replyMsg}\x1b\\\x1b[?1;2c`
        return { raw, match: new RegExp(`\\x1b_G(i=${id});(${replyMsg})\\x1b\\\\`).exec(raw), reason: "reply" }
      }
      if (action === "p") {
        placedColor = (opts.renderMatchesSgr ?? true) ? storedColor : "wrong-pixels"
        const replyMsg = opts.placementReply ?? "OK"
        const raw = `\x1b_Gi=${id};${replyMsg}\x1b\\\x1b[?1;2c`
        return { raw, match: new RegExp(`\\x1b_G(i=${id});(${replyMsg})\\x1b\\\\`).exec(raw), reason: "reply" }
      }
    }
    return { raw: "\x1b[?1;2c", match: null, reason: "sentinel" }
  }

  let uuidIdx = 0
  const ctx: TermProbeSource = {
    rows: 24,
    cols: 80,
    now: () => Date.now(),
    randomUUID: () => `${String(++uuidIdx).padStart(8, "0")}-0000-4000-8000-000000000000`,
    write: (text: string) => {
      writes.push(text)
      if (text.includes("\x1b[2J")) {
        sgrColor = null
        placedColor = null
      }
      if (text.includes("a=d,d=i")) placedColor = null
      if (text.includes("a=d,d=I")) {
        placedColor = null
        storedColor = null
      }
      const bg = /\x1b\[48;2;(\d+);(\d+);(\d+)m/.exec(text)
      if (bg) sgrColor = `${bg[1]},${bg[2]},${bg[3]}`
      activeColor = placedColor ?? sgrColor ?? "blank"
    },
    query: async () => "",
    queryCursorPosition: async () => ({ row: 1, col: 1 }),
    queryWithSentinelOutcome: async (seq, pattern) => {
      const res = handleSeq(seq)
      const matched = pattern.exec(res.raw)
      return {
        raw: res.raw,
        rawBase64: Buffer.from(res.raw).toString("base64"),
        match: matched,
        reason: matched ? "reply" : "sentinel",
        sentinel: { atMs: 1, graceMs: 250 },
      }
    },
    ...(opts.hasCapture
      ? {
          captureKind: "pixels" as const,
          captureGeometry: {
            geometry: { cellWidth: 8, cellHeight: 16, textWidth: 640, textHeight: 384 },
            source: "fixture",
          },
          capture: async ({ role, label }) => {
            frameSeq += 1
            const color = placedColor ?? sgrColor ?? "blank"
            return {
              kind: "pixels" as const,
              role,
              label,
              capturedAt: frameSeq,
              ref: `frame-${frameSeq}`,
              regionDigest: `sha256:region:${color}`,
              pixelsDigest: `sha256:whole:${color}`,
            }
          },
        }
      : {}),
  } as unknown as TermProbeSource
  return { ctx, writes }
}

// @failure Warp-style client-id (i=) Kitty graphics stays open, grades Yes from OK without pictures, or breaks standing I= / silent apps.
// @consumer extensions.ts kittyImageTransferProbe and kittyPixelPrerequisite.
describe("Piece 46 Step 2: Kitty graphics with lowercase i= fallback (Warp)", () => {
  it.each(["extensions.kitty-graphics.transmit", "extensions.kitty-graphics.display"] as const)(
    "%s uses lowercase i= when I= is silent and a=q,i=31 answers OK, grading Yes strictly by captured pixels",
    async (id) => {
      const { ctx, writes } = makeFakeTerm({
        answerUppercaseI: false,
        answerQueryOk: true,
        hasCapture: true,
        renderMatchesSgr: true,
      })
      const result = await probeFor(id)(ctx)
      expect(result.pass).toBe(true)
      expect(result.observation?.outcome).toBe("supported")
      expect(result.observation?.assertionType).toBe("screenshot")
      expect(writes.some((w) => w.includes("a=t,i="))).toBe(true)
      expect(writes.some((w) => w.includes("a=p,i="))).toBe(true)
      // Verify the row used its own unique colour.
      const rgb = KITTY_ROW_IMAGES[id].image.join(",")
      expect(result.response).toContain(`sha256:region:${rgb}`)
    },
  )

  it.each(["extensions.kitty-graphics.transmit", "extensions.kitty-graphics.display"] as const)(
    "%s NEVER grades Yes from OK alone when capture is absent, pixels mismatch, or transmit/placement returns an error",
    async (id) => {
      // 1. OK replies without pixel capture -> stays Open (inconclusive), NEVER Yes
      const noCap = makeFakeTerm({ answerUppercaseI: false, answerQueryOk: true, hasCapture: false })
      const noCapRes = await probeFor(id)(noCap.ctx)
      expect(noCapRes.pass).toBe(false)
      expect(noCapRes.observation?.outcome).toBe("inconclusive")

      // 2. OK replies but rendered pixels do not match independent SGR reference -> stays Open
      const wrongPix = makeFakeTerm({
        answerUppercaseI: false,
        answerQueryOk: true,
        hasCapture: true,
        renderMatchesSgr: false,
      })
      const wrongPixRes = await probeFor(id)(wrongPix.ctx)
      expect(wrongPixRes.pass).toBe(false)
      expect(wrongPixRes.observation?.outcome).toBe("inconclusive")

      // 3. a=t,i= returns EINVAL -> stays Open even if pixels happened to match
      const badTx = makeFakeTerm({
        answerUppercaseI: false,
        answerQueryOk: true,
        hasCapture: true,
        clientTransmitReply: "EINVAL:bad",
      })
      const badTxRes = await probeFor(id)(badTx.ctx)
      expect(badTxRes.pass).toBe(false)
      expect(badTxRes.observation?.outcome).toBe("inconclusive")
    },
  )

  it("animation and unicode-placeholders pass prerequisite via lowercase i= and stay Open when pixel capture is absent", async () => {
    for (const id of ["extensions.kitty-graphics.animation", "extensions.kitty-graphics.unicode-placeholders"] as const) {
      const { ctx, writes } = makeFakeTerm({
        answerUppercaseI: false,
        answerQueryOk: true,
        hasCapture: false,
      })
      const res = await probeFor(id)(ctx)
      // Prerequisite succeeded via a=t,i=... and deleted the test allocation, then reached the pixel-capture check.
      expect(writes.some((w) => w.includes("a=t,f=24,s=1,v=1,t=d,i="))).toBe(true)
      expect(writes.some((w) => w.includes("a=d,d=I,i="))).toBe(true)
      expect(res.pass).toBe(false)
      expect(res.note).toMatch(/pixel capture/i)
    }
  })

  it("preserves standing behavior for apps that answer I= and apps silent on both I= and a=q,i=31", async () => {
    // App that answers uppercase I= (Kitty/Ghostty/WezTerm/iTerm2/cmux): never sends a=q,i=31 fallback
    const upper = makeFakeTerm({ answerUppercaseI: true, answerQueryOk: true, hasCapture: false })
    const upperTx = await probeFor("extensions.kitty-graphics.transmit")(upper.ctx)
    expect(upperTx.pass).toBe(true)
    expect(upper.writes.some((w) => w.includes("a=q"))).toBe(false)

    // Non-Kitty app silent on both I= and a=q,i=31 (Terminal.app/Alacritty/etc.): transmit fenced-silence, display Untestable
    const silent = makeFakeTerm({ answerUppercaseI: false, answerQueryOk: false, hasCapture: true })
    const silentTx = await probeFor("extensions.kitty-graphics.transmit")(silent.ctx)
    expect(silentTx.observation?.reason).toBe("fenced-silence")
    const silentDisp = await probeFor("extensions.kitty-graphics.display")(silent.ctx)
    expect(isDeclaredUntestable(silentDisp)).toBe(true)
  })
})
