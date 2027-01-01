/**
 * @failure Letters that stay the same count as a No although Windows doesn't have the font, or nobody could tell.
 * @level l0
 * @consumer The OSC 710 font test on a Windows terminal.
 */
import { createHash } from "node:crypto"
import { existsSync } from "node:fs"
import { tmpdir } from "node:os"
import { PassThrough } from "node:stream"
import { afterEach, expect, test, vi } from "vitest"
import { ligatureFontNote } from "../../../docs/data/non-default-setting.ts"
import * as terminalOwnership from "./owned-terminal.ts"
import { runProbeBatch } from "./probes/unified.ts"
import {
  createWindowsFontLigatureVerifier,
  isHostedGitHubWindows,
  readInstalledFont,
  WINDOWS_FONT_CONTROL_SCRIPT,
  WINDOWS_LIGATURE_FONT,
  type WindowsFontControl,
  type WindowsFontOs,
} from "./windows-fonts.ts"

afterEach(() => {
  vi.restoreAllMocks()
})

const MACHINE = [
  "",
  "HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Fonts",
  "    Arial (TrueType)    REG_SZ    arial.ttf",
  "    Cambria & Cambria Math (TrueType)    REG_SZ    cambria.ttc",
  "    Cascadia Mono Regular (TrueType)    REG_SZ    CascadiaMono.ttf",
  "    Courier New (TrueType)    REG_SZ    cour.ttf",
  "    Courier New Bold (TrueType)    REG_SZ    courbd.ttf",
  "",
].join("\r\n")

const fonts = (over: { machine?: string; user?: string; gone?: string } = {}) => {
  const looked: string[] = []
  const os: WindowsFontOs = {
    root: "C:\\Windows",
    registry: (key) => (key.startsWith("HKLM\\") ? ("machine" in over ? over.machine : MACHINE) : over.user),
    exists: (path) => {
      looked.push(path)
      return path !== over.gone
    },
  }
  return { looked, read: (family: string) => readInstalledFont(family, os) }
}

test("a listed font whose file is there is installed", () => {
  const { read, looked } = fonts()
  expect(read("Courier New")).toEqual({
    installed: true,
    basis: "Courier New is listed as cour.ttf, and that file exists",
  })
  expect(looked).toEqual(["C:\\Windows\\Fonts\\cour.ttf"])
  expect(read("courier new").installed).toBe(true)
  expect(read("Cambria Math").installed).toBe(true)
})

test("a font of one user is found by its full path", () => {
  const file = "C:\\Users\\me\\AppData\\Local\\Microsoft\\Windows\\Fonts\\Mine.otf"
  const { read, looked } = fonts({ user: `\r\n    Mine (OpenType)    REG_SZ    ${file}\r\n` })
  expect(read("Mine").installed).toBe(true)
  expect(looked).toEqual([file])
})

test("a font that isn't listed, or whose file is gone, is not installed", () => {
  expect(fonts().read("Menlo")).toEqual({ installed: false, basis: "none of the 5 listed faces is Menlo" })
  expect(fonts({ gone: "C:\\Windows\\Fonts\\cour.ttf" }).read("Courier New")).toEqual({
    installed: false,
    basis: "Courier New is listed as cour.ttf, and that file is gone",
  })
})

test("nothing is claimed when the list can't be read, is empty, or has only a longer name", () => {
  for (const machine of [undefined, "", "ERROR: Access is denied.\r\n"]) {
    expect(
      fonts({ machine, user: "    Courier New (TrueType)    REG_SZ    cour.ttf\r\n" }).read("Courier New"),
    ).toEqual({
      installed: undefined,
      basis: "the machine's font list could not be read",
    })
  }
  expect(fonts().read("Cascadia Mono")).toEqual({
    installed: undefined,
    basis: "only Cascadia Mono Regular is listed, not Cascadia Mono",
  })
})

test.skipIf(process.platform === "win32")("a computer without that list answers that it couldn't read it", () => {
  expect(readInstalledFont("Courier New").installed).toBeUndefined()
})

const WIN_FONT_SHA = "c".repeat(64)
const WIN_HOSTED_ENV = { GITHUB_ACTIONS: "true", RUNNER_ENVIRONMENT: "github-hosted" }

function makeMask(w: number, h: number, fn: (x: number, y: number) => boolean): string {
  let out = ""
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) out += fn(x, y) ? "1" : "0"
  }
  return out
}

function makeFontCells(seed: number, w = 8, h = 16): string[] {
  return [0, 1, 2, 3, 4].map((glyph) =>
    makeMask(w, h, (x, y) => {
      if (x === 0 || x === w - 1 || y < 2 || y >= h - 2) return false
      if (seed === 0) return (x + y + glyph) % 3 === 0 || x === 2 + (glyph % 3)
      if (seed === 1) return (x * 2 + y + glyph) % 4 === 0 || y === 4 + glyph
      if (seed === 2) return Math.abs(x - 3) + Math.abs(y - 7 - (glyph % 2)) <= 3
      return (x + glyph) % 2 === 0 && (y + glyph) % 2 === 0
    }),
  )
}

function masksToRgbaStrip(cells: readonly string[], cw = 8, ch = 16): Uint8Array {
  const stripW = cw * cells.length
  const out = new Uint8Array(stripW * ch * 4)
  for (let i = 0; i < stripW * ch; i++) {
    out[i * 4] = 12
    out[i * 4 + 1] = 12
    out[i * 4 + 2] = 12
    out[i * 4 + 3] = 255
  }
  for (let c = 0; c < cells.length; c++) {
    const bits = cells[c]!
    for (let y = 0; y < ch; y++) {
      for (let x = 0; x < cw; x++) {
        if (bits[y * cw + x] === "1") {
          const o = (y * stripW + c * cw + x) * 4
          out[o] = 240
          out[o + 1] = 240
          out[o + 2] = 240
          out[o + 3] = 255
        }
      }
    }
  }
  return out
}

function windowsFontControlFixture(overrides: Partial<WindowsFontControl> = {}): WindowsFontControl {
  const jb = makeFontCells(0)
  const consolas = makeFontCells(1)
  const lucida = makeFontCells(2)
  const courier = makeFontCells(3)
  return {
    sha256: WIN_FONT_SHA,
    family: WINDOWS_LIGATURE_FONT.family,
    sample: WINDOWS_LIGATURE_FONT.sample,
    cellWidth: 8,
    cellHeight: 16,
    ligaturesProven: true,
    bitmapShaOn: "1".repeat(64),
    bitmapShaOff: "2".repeat(64),
    fingerprint: WINDOWS_LIGATURE_FONT.fingerprint,
    templates: {
      "JetBrains Mono": {
        familyName: "JetBrains Mono",
        source: "supplied file",
        sha256: WIN_FONT_SHA,
        cells: jb,
        smoothedCells: jb,
      },
      Consolas: { familyName: "Consolas", source: "installed", cells: consolas, smoothedCells: consolas },
      "Lucida Console": { familyName: "Lucida Console", source: "installed", cells: lucida, smoothedCells: lucida },
      "Courier New": { familyName: "Courier New", source: "installed", cells: courier, smoothedCells: courier },
    },
    missingCandidates: ["Cascadia Mono"],
    ...overrides,
  }
}

test("Windows ligature font verifier runs only on hosted GitHub Windows runners for conhost", () => {
  expect(isHostedGitHubWindows(WIN_HOSTED_ENV, "win32")).toBe(true)
  expect(isHostedGitHubWindows(WIN_HOSTED_ENV, "darwin")).toBe(false)
  expect(isHostedGitHubWindows({}, "win32")).toBe(false)
  expect(
    createWindowsFontLigatureVerifier({
      ttfPath: "C:\\font.ttf",
      expectedSha256: WIN_FONT_SHA,
      appId: "conhost",
      platform: "win32",
      env: {},
    }),
  ).toMatchObject({ status: "refused", reason: expect.stringMatching(/kept machine/) })
  expect(
    createWindowsFontLigatureVerifier({
      ttfPath: "C:\\font.ttf",
      expectedSha256: WIN_FONT_SHA,
      appId: "windows-terminal",
      platform: "win32",
      env: WIN_HOSTED_ENV,
    }),
  ).toMatchObject({ status: "refused", reason: expect.stringMatching(/conhost/) })
  expect(
    createWindowsFontLigatureVerifier({
      ttfPath: "C:\\font.ttf",
      expectedSha256: "not-a-sha",
      appId: "conhost",
      platform: "win32",
      env: WIN_HOSTED_ENV,
    }),
  ).toMatchObject({ status: "refused", reason: expect.stringMatching(/SHA-256/) })
})

test("Windows ligature font verifier qualifies JetBrains Mono by 0gQ1& shapes (0.32/0.08), uses temp -File cleaned in finally, and strips paths from proof and errors", async () => {
  const fixture = windowsFontControlFixture()
  const jbCells = fixture.templates["JetBrains Mono"]!.cells
  const consolasCells = fixture.templates.Consolas!.cells
  const privateTtfPath = "C:\\Users\\runneradmin\\AppData\\Local\\Temp\\ligature-font\\JetBrainsMono-Regular.ttf"
  const seenScriptPaths: string[] = []

  const makeVerifier = (control: WindowsFontControl & { readonly ttfPath?: string }) => {
    const res = createWindowsFontLigatureVerifier({
      ttfPath: privateTtfPath,
      expectedSha256: WIN_FONT_SHA,
      appId: "conhost",
      platform: "win32",
      env: WIN_HOSTED_ENV,
      run: async (_file, args, env) => {
        expect(args).toContain("-STA")
        expect(args).toContain("-File")
        expect(args).not.toContain("-EncodedCommand")
        const fileIdx = args.indexOf("-File")
        const scriptPath = args[fileIdx + 1]!
        expect(scriptPath.startsWith(tmpdir())).toBe(true)
        expect(existsSync(scriptPath)).toBe(true)
        seenScriptPaths.push(scriptPath)
        expect(env.TERMINFO_WIN_FONT_SHA256).toBe(WIN_FONT_SHA)
        return { stdout: JSON.stringify(control), stderr: "" }
      },
    })
    if (res.status !== "ready") throw new Error(res.reason)
    return res.verifier
  }

  // Even if the helper JSON carried ttfPath, it must never enter the public proof.
  const verified = await makeVerifier({ ...fixture, ttfPath: privateTtfPath }).verify({
    rgba: masksToRgbaStrip(jbCells),
    stripWidth: 40,
    cellWidth: 8,
    cellHeight: 16,
  })
  expect(existsSync(seenScriptPaths.at(-1)!)).toBe(false)
  expect(verified.qualified).toBe(true)
  expect(verified.qualifiedLigatureFont).toBe(`JetBrains Mono (${WIN_FONT_SHA})`)
  expect(verified.proof.shapeMatch.closestFont).toBe("JetBrains Mono")
  expect(verified.proof.shapeMatch.margin).toBeGreaterThanOrEqual(0.08)
  expect("ttfPath" in verified.proof.windowsFont).toBe(false)
  expect(JSON.stringify(verified.proof)).not.toContain("runneradmin")
  expect(JSON.stringify(verified.proof)).not.toContain("JetBrainsMono-Regular.ttf")
  expect(ligatureFontNote(verified.qualifiedLigatureFont, "extensions.font-ligatures")).toBe(
    "Measured with JetBrains Mono, a font with ligatures.",
  )

  // Helper errors naming filesystem paths are redacted and temp -File is still cleaned up.
  let failedScriptPath = ""
  const failing = createWindowsFontLigatureVerifier({
    ttfPath: privateTtfPath,
    expectedSha256: WIN_FONT_SHA,
    appId: "conhost",
    platform: "win32",
    env: WIN_HOSTED_ENV,
    run: async (_file, args) => {
      failedScriptPath = args[args.indexOf("-File") + 1]!
      expect(existsSync(failedScriptPath)).toBe(true)
      throw new Error(`FileNotFoundException: Could not find ${privateTtfPath} at ${failedScriptPath}`)
    },
  })
  if (failing.status !== "ready") throw new Error(failing.reason)
  await expect(
    failing.verifier.verify({ rgba: masksToRgbaStrip(jbCells), stripWidth: 40, cellWidth: 8, cellHeight: 16 }),
  ).rejects.toThrow(/Windows font-control helper failed:.*<redacted-path>/)
  await expect(
    failing.verifier.verify({ rgba: masksToRgbaStrip(jbCells), stripWidth: 40, cellWidth: 8, cellHeight: 16 }),
  ).rejects.not.toThrow(/runneradmin|JetBrainsMono-Regular\.ttf|font-control\.ps1/)
  expect(existsSync(failedScriptPath)).toBe(false)

  // Console falls back to Consolas -> must NOT qualify (row stays open).
  const fallback = await makeVerifier(fixture).verify({
    rgba: masksToRgbaStrip(consolasCells),
    stripWidth: 40,
    cellWidth: 8,
    cellHeight: 16,
  })
  expect(fallback.qualified).toBe(false)
  expect(fallback.qualifiedLigatureFont).toBeUndefined()
  expect(fallback.proof.shapeMatch.closestFont).toBe("Consolas")

  // Unproven ligature shaping -> must NOT qualify.
  const unshaped = await makeVerifier(windowsFontControlFixture({ ligaturesProven: false })).verify({
    rgba: masksToRgbaStrip(jbCells),
    stripWidth: 40,
    cellWidth: 8,
    cellHeight: 16,
  })
  expect(unshaped.qualified).toBe(false)
  expect(unshaped.reason).toContain("DirectWrite did not shape")

  // SHA-256 mismatch -> throws loudly.
  await expect(
    makeVerifier(windowsFontControlFixture({ sha256: "d".repeat(64) })).verify({
      rgba: masksToRgbaStrip(jbCells),
      stripWidth: 40,
      cellWidth: 8,
      cellHeight: 16,
    }),
  ).rejects.toThrow(/SHA-256 mismatch/)
})

test("Piece 74 Part B through real runProbeBatch: verified JetBrains Mono grades conhost No with card note; fallback stays open", async () => {
  const fixture = windowsFontControlFixture()
  const jbStrip = masksToRgbaStrip(fixture.templates["JetBrains Mono"]!.cells)
  const consolasStrip = masksToRgbaStrip(fixture.templates.Consolas!.cells)
  const created = createWindowsFontLigatureVerifier({
    ttfPath: "C:\\runner\\ligature-font\\JetBrainsMono-Regular.ttf",
    expectedSha256: WIN_FONT_SHA,
    appId: "conhost",
    platform: "win32",
    env: WIN_HOSTED_ENV,
    run: async () => ({ stdout: JSON.stringify(fixture), stderr: "" }),
  })
  if (created.status !== "ready") throw new Error(created.reason)

  const runConhostLigatures = async (rendered: "jetbrains" | "consolas") => {
    vi.spyOn(terminalOwnership, "ownedTerminalVerifiedFor").mockReturnValue(true)
    const out = new PassThrough() as unknown as NodeJS.WriteStream
    const rawOutWrite = out.write.bind(out)
    const grid = new Map<string, string>()
    let curRow = 1
    let curCol = 1
    const handleOutput = (text: string) => {
      if (text.includes("\x1b[14t")) {
        queueMicrotask(() => process.stdin.emit("data", Buffer.from("\x1b[4;384;640t\x1b[?61;1c")))
      } else if (text.includes("\x1b[16t")) {
        queueMicrotask(() => process.stdin.emit("data", Buffer.from("\x1b[6;16;8t\x1b[?61;1c")))
      } else if (text.includes("\x1b[18t")) {
        queueMicrotask(() => process.stdin.emit("data", Buffer.from("\x1b[8;24;80t\x1b[?61;1c")))
      } else if (text.includes("\x1b]50;?")) {
        queueMicrotask(() => process.stdin.emit("data", Buffer.from("\x1b[?61;1c")))
      } else if (text === "\x1b[5n") {
        queueMicrotask(() => process.stdin.emit("data", Buffer.from("\x1b[0n")))
      }
      let i = 0
      while (i < text.length) {
        if (text.startsWith("\x1b[2J", i)) {
          grid.clear()
          i += 4
        } else if (text[i] === "\x1b" && text[i + 1] === "[") {
          const end = text.slice(i + 2).search(/[A-Za-z]/)
          if (end < 0) break
          const cmd = text[i + 2 + end]
          const params = text.slice(i + 2, i + 2 + end)
          if (cmd === "H") {
            const [r, c] = params.split(";").map((n) => (n ? Number(n) : 1))
            curRow = r || 1
            curCol = c || 1
          }
          i += 3 + end
        } else if (text[i] === "\x1b" && text[i + 1] === "]") {
          const bel = text.indexOf("\x07", i)
          i = bel >= 0 ? bel + 1 : text.length
        } else {
          grid.set(`${curRow},${curCol}`, text[i]!)
          curCol++
          i++
        }
      }
    }
    const origStdoutWrite = process.stdout.write
    out.write = ((chunk: string | Uint8Array, ...rest: unknown[]) => {
      handleOutput(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8"))
      return (rawOutWrite as (...args: unknown[]) => boolean)(chunk, ...rest)
    }) as typeof out.write
    process.stdout.write = ((chunk: string | Uint8Array) => {
      handleOutput(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8"))
      return true
    }) as typeof process.stdout.write
    const strips = new Map<string, Uint8Array>()
    let shotSeq = 0
    try {
      return await runProbeBatch({
        ids: ["extensions.font-ligatures"],
        subject: { kind: "term", id: "conhost", version: "10.0.26100.34029", os: "windows" },
        out,
        ownedTerminal: {
          kind: "disposable",
          appPid: 4242,
          hostedAppId: "conhost",
          geometryAtGrant: { status: "measured", rows: 24, cols: 80 },
          geometrySource: "fixture",
          summary: JSON.stringify({ kind: "windowsHosted", app: "conhost" }),
          readGeometry: async () => ({ status: "measured", rows: 24, cols: 80 }),
          dispose: async () => {},
        } as unknown as Parameters<typeof runProbeBatch>[0]["ownedTerminal"],
        capture: async (req) => {
          shotSeq++
          const r = req.cells ?? { top: 1, left: 1, bottom: 24, right: 80 }
          const chars: string[] = []
          for (let row = r.top; row <= r.bottom; row++) {
            for (let col = r.left; col <= r.right; col++) chars.push(grid.get(`${row},${col}`) ?? " ")
          }
          const cellText = chars.join("")
          const ref = `sha256:${createHash("sha256").update(`${shotSeq}:${cellText}`).digest("hex")}`
          if (req.label.includes("0gQ1&")) {
            strips.set(ref, rendered === "jetbrains" ? jbStrip : consolasStrip)
          }
          const rect = {
            x: (r.left - 1) * 8,
            y: (r.top - 1) * 16,
            width: (r.right - r.left + 1) * 8,
            height: (r.bottom - r.top + 1) * 16,
          }
          return {
            frame: {
              kind: "pixels" as const,
              role: req.role,
              label: req.label,
              ref,
              sourceRef: ref,
              capturedAt: Date.now(),
              pixelsDigest: `sha256:whole-${shotSeq}`,
              regionDigest: `sha256:${createHash("sha256").update(cellText).digest("hex")}`,
              regionRectangle: rect,
              cellCrop: {
                origin: { x: 0, y: 0 },
                cellWidth: 8,
                cellHeight: 16,
                region: r,
                rectangle: rect,
              },
            },
          }
        },
        captureGeometry: {
          source: "measured by complete raster calibration",
          geometry: { textWidth: 640, textHeight: 384, cellWidth: 8, cellHeight: 16 },
          sentinel: { form: "basic", rgb: [255, 0, 0] },
        },
        windowsLigatureFont: {
          family: created.verifier.fontFamily,
          verify: async ({ ref, cellWidth, cellHeight }) => {
            const rgba = strips.get(ref)
            if (!rgba) throw new Error(`missing fingerprint strip for ${ref}`)
            return created.verifier.verify({ rgba, stripWidth: 40, cellWidth, cellHeight })
          },
        },
      })
    } finally {
      process.stdout.write = origStdoutWrite
    }
  }

  const verifiedBatch = await runConhostLigatures("jetbrains")
  const verifiedRow = verifiedBatch.results.find((r) => r.featureId === "extensions.font-ligatures")
  expect(verifiedRow?.status).toBe("unsupported")
  const verifiedResponse = JSON.parse(verifiedBatch.rawReplies["extensions.font-ligatures.callbackResponse"] ?? "{}")
  expect(verifiedResponse.qualifiedLigatureFont).toBe(`JetBrains Mono (${WIN_FONT_SHA})`)
  expect(verifiedResponse.configuredLigatureFont).toBe("JetBrains Mono")
  expect(ligatureFontNote(verifiedResponse.qualifiedLigatureFont, "extensions.font-ligatures")).toBe(
    "Measured with JetBrains Mono, a font with ligatures.",
  )
  expect(JSON.parse(verifiedBatch.rawReplies["collector.windowsFontProof"] ?? "{}").shapeMatch.qualified).toBe(true)

  const fallbackBatch = await runConhostLigatures("consolas")
  const fallbackRow = fallbackBatch.results.find((r) => r.featureId === "extensions.font-ligatures")
  expect(fallbackRow?.status).toBe("probe-todo")
  expect(fallbackRow?.reason).toContain("Consolas")
  expect(JSON.parse(fallbackBatch.rawReplies["collector.windowsFontProof"] ?? "{}").shapeMatch.qualified).toBe(false)
}, 25_000)

test("WINDOWS_FONT_CONTROL_SCRIPT checks ExtTextOutW, flushes GDI before Marshal.Copy, checks SelectObject/Delete/RemoveFontResourceExW, and keeps primary errors", () => {
  expect(WINDOWS_FONT_CONTROL_SCRIPT).toContain("private static extern bool GdiFlush();")
  expect(WINDOWS_FONT_CONTROL_SCRIPT).toContain("if (!ExtTextOutW(")
  expect(WINDOWS_FONT_CONTROL_SCRIPT).toContain("if (!GdiFlush())")
  const extTextOutPos = WINDOWS_FONT_CONTROL_SCRIPT.indexOf("if (!ExtTextOutW(")
  const gdiFlushPos = WINDOWS_FONT_CONTROL_SCRIPT.indexOf("if (!GdiFlush())")
  const copyBitsPos = WINDOWS_FONT_CONTROL_SCRIPT.indexOf("Marshal.Copy(bitsPtr, raw, 0, raw.Length);")
  expect(extTextOutPos).toBeGreaterThan(-1)
  expect(gdiFlushPos).toBeGreaterThan(extTextOutPos)
  expect(copyBitsPos).toBeGreaterThan(gdiFlushPos)
  expect(WINDOWS_FONT_CONTROL_SCRIPT).toContain("oldBm == IntPtr.Zero || oldBm == HGDI_ERROR")
  expect(WINDOWS_FONT_CONTROL_SCRIPT).toContain("oldFont == IntPtr.Zero || oldFont == HGDI_ERROR")
  expect(WINDOWS_FONT_CONTROL_SCRIPT).toContain("restoredFont == IntPtr.Zero || restoredFont == HGDI_ERROR")
  expect(WINDOWS_FONT_CONTROL_SCRIPT).toContain("restoredBm == IntPtr.Zero || restoredBm == HGDI_ERROR")
  expect(WINDOWS_FONT_CONTROL_SCRIPT).toContain("!DeleteObject(hFont)")
  expect(WINDOWS_FONT_CONTROL_SCRIPT).toContain("!DeleteObject(hbm)")
  expect(WINDOWS_FONT_CONTROL_SCRIPT).toContain("!DeleteDC(hdc)")
  expect(WINDOWS_FONT_CONTROL_SCRIPT).toContain("if (!RemoveFontResourceExW(ttfPath, FR_PRIVATE, IntPtr.Zero))")
  expect(WINDOWS_FONT_CONTROL_SCRIPT).toContain('primaryError.Message + "; GDI cleanup failed: "')
  expect(WINDOWS_FONT_CONTROL_SCRIPT).toContain('fontPrimaryError.Message + "; RemoveFontResourceExW failed"')
})

test("Windows ligature font verifier temp-fs failures report only operation and error code (no path) and never mask primary errors", async () => {
  const fixture = windowsFontControlFixture()
  const jbStrip = masksToRgbaStrip(fixture.templates["JetBrains Mono"]!.cells)
  const secretTmp = "/private/runner-secret/terminfo-win-font-12345"
  const secretTtf = "C:\\Users\\runneradmin\\secret\\JetBrainsMono-Regular.ttf"
  const makeCodeError = (code: string, message: string): NodeJS.ErrnoException => {
    const err = new Error(message) as NodeJS.ErrnoException
    err.code = code
    return err
  }

  // 1. mkdtempSync fails -> operation + code, no path, rmSync not called.
  const rmOnMkdirFail = vi.fn()
  const mkFail = createWindowsFontLigatureVerifier({
    ttfPath: secretTtf,
    expectedSha256: WIN_FONT_SHA,
    appId: "conhost",
    platform: "win32",
    env: WIN_HOSTED_ENV,
    run: async () => ({ stdout: JSON.stringify(fixture), stderr: "" }),
    fsOps: {
      mkdtempSync: () => {
        throw makeCodeError("EACCES", `EACCES: permission denied, mkdtemp '${secretTmp}'`)
      },
      rmSync: rmOnMkdirFail,
    },
  })
  if (mkFail.status !== "ready") throw new Error(mkFail.reason)
  await expect(
    mkFail.verifier.verify({ rgba: jbStrip, stripWidth: 40, cellWidth: 8, cellHeight: 16 }),
  ).rejects.toThrow("Windows font-control helper failed during create temp directory (code EACCES)")
  await expect(
    mkFail.verifier.verify({ rgba: jbStrip, stripWidth: 40, cellWidth: 8, cellHeight: 16 }),
  ).rejects.not.toThrow(/runner-secret|terminfo-win-font|runneradmin/)
  expect(rmOnMkdirFail).not.toHaveBeenCalled()

  // 2. writeFileSync fails -> operation + code, no path, rmSync still cleans up.
  const rmOnWriteFail = vi.fn()
  const writeFail = createWindowsFontLigatureVerifier({
    ttfPath: secretTtf,
    expectedSha256: WIN_FONT_SHA,
    appId: "conhost",
    platform: "win32",
    env: WIN_HOSTED_ENV,
    run: async () => ({ stdout: JSON.stringify(fixture), stderr: "" }),
    fsOps: {
      mkdtempSync: () => secretTmp,
      writeFileSync: () => {
        throw makeCodeError("ENOSPC", `ENOSPC: no space left on device, open '${secretTmp}/font-control.ps1'`)
      },
      rmSync: rmOnWriteFail,
    },
  })
  if (writeFail.status !== "ready") throw new Error(writeFail.reason)
  await expect(
    writeFail.verifier.verify({ rgba: jbStrip, stripWidth: 40, cellWidth: 8, cellHeight: 16 }),
  ).rejects.toThrow("Windows font-control helper failed during write helper script (code ENOSPC)")
  expect(rmOnWriteFail).toHaveBeenCalledWith(secretTmp, { recursive: true, force: true })

  // 3. rmSync fails alone after runner succeeds -> operation + code, no path.
  const rmOnlyFail = createWindowsFontLigatureVerifier({
    ttfPath: secretTtf,
    expectedSha256: WIN_FONT_SHA,
    appId: "conhost",
    platform: "win32",
    env: WIN_HOSTED_ENV,
    run: async () => ({ stdout: JSON.stringify(fixture), stderr: "" }),
    fsOps: {
      mkdtempSync: () => secretTmp,
      writeFileSync: () => {},
      rmSync: () => {
        throw makeCodeError("EPERM", `EPERM: operation not permitted, unlink '${secretTmp}/font-control.ps1'`)
      },
    },
  })
  if (rmOnlyFail.status !== "ready") throw new Error(rmOnlyFail.reason)
  const rmErr = await rmOnlyFail.verifier
    .verify({ rgba: jbStrip, stripWidth: 40, cellWidth: 8, cellHeight: 16 })
    .catch((err: unknown) => err)
  expect(rmErr).toBeInstanceOf(Error)
  expect((rmErr as Error).message).toBe("Windows font-control helper failed during remove temp directory (code EPERM)")
  expect((rmErr as Error).message).not.toMatch(/runner-secret|terminfo-win-font|font-control\.ps1|runneradmin/)

  // 4. Both runner AND rmSync fail -> keep BOTH errors (primary not replaced), zero path leaked.
  const bothFail = createWindowsFontLigatureVerifier({
    ttfPath: secretTtf,
    expectedSha256: WIN_FONT_SHA,
    appId: "conhost",
    platform: "win32",
    env: WIN_HOSTED_ENV,
    run: async () => {
      throw new Error(`ExtTextOutW failed while reading ${secretTtf}`)
    },
    fsOps: {
      mkdtempSync: () => secretTmp,
      writeFileSync: () => {},
      rmSync: () => {
        throw makeCodeError("EBUSY", `EBUSY: resource busy or locked, rmdir '${secretTmp}'`)
      },
    },
  })
  if (bothFail.status !== "ready") throw new Error(bothFail.reason)
  const bothErr = await bothFail.verifier
    .verify({ rgba: jbStrip, stripWidth: 40, cellWidth: 8, cellHeight: 16 })
    .catch((err: unknown) => err)
  expect(bothErr).toBeInstanceOf(Error)
  expect((bothErr as Error).message).toContain("ExtTextOutW failed while reading <redacted-path>")
  expect((bothErr as Error).message).toContain("cleanup failed during remove temp directory (code EBUSY)")
  expect((bothErr as Error).message).not.toMatch(/runner-secret|terminfo-win-font|runneradmin|JetBrainsMono-Regular\.ttf/)
  expect((bothErr as Error & { cause?: Error }).cause?.message).toContain("ExtTextOutW failed")
})
