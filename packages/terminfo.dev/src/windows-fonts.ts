/**
 * Whether Windows has a font family, read from the machine's own font list before a test draws a conclusion from
 * letters that stay the same (#34529). Windows keeps that list in the registry: one line per face, with the file it
 * comes from. A line whose file is gone doesn't count.
 */
import { execFile, spawnSync } from "node:child_process"
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, win32 } from "node:path"
import { promisify } from "node:util"
import {
  compareFontFingerprint,
  inkMaskFromString,
  MACOS_LIGATURE_FONT,
  MAX_SAME_FONT_DISTANCE,
  MIN_FONT_MARGIN,
  sliceCellInkMasks,
  type FontMatchVerdict,
  type FontTemplateEntry,
  type FontTemplateSource,
} from "./darwin-font-ligatures.ts"

const execFileAsync = promisify(execFile)

const FONT_LIST = "SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Fonts"

export interface WindowsFontOs {
  /** What `reg query` prints for one key, or undefined when it failed. */
  registry(key: string): string | undefined
  exists(path: string): boolean
  /** The Windows folder; the list names its files relative to `Fonts` in it. */
  readonly root: string
}

/** `installed` is undefined when the list could not be read or has only a similar name. `basis` says what was found. */
export interface InstalledFontReading {
  readonly installed: boolean | undefined
  readonly basis: string
}

const root = process.env.SystemRoot ?? "C:\\Windows"
const system: WindowsFontOs = {
  root,
  exists: existsSync,
  registry(key) {
    const read = spawnSync(win32.join(root, "System32", "reg.exe"), ["query", key], {
      encoding: "utf8",
      // It never touches the console the test is drawing in.
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 5000,
      windowsHide: true,
    })
    return read.status === 0 ? read.stdout : undefined
  },
}

/** One line per face: `Courier New (TrueType)    REG_SZ    cour.ttf`. A collection names its families with `&`. */
function faces(list: string) {
  return [...list.matchAll(/^[ \t]+(\S.*?)[ \t]+REG_(?:EXPAND_)?SZ[ \t]+(\S.*?)[ \t]*\r?$/gmu)].map(
    ([, name, file]) => ({
      names: name!.replace(/ \((?:TrueType|OpenType)\)$/u, "").split(" & "),
      file: file!,
    }),
  )
}

export function readInstalledFont(family: string, os: WindowsFontOs = system): InstalledFontReading {
  const machine = os.registry(`HKLM\\${FONT_LIST}`)
  const listed = machine === undefined ? [] : faces(machine)
  if (listed.length === 0) return { installed: undefined, basis: "the machine's font list could not be read" }
  // Fonts that one user installed; most accounts have no such key.
  const all = [...listed, ...faces(os.registry(`HKCU\\${FONT_LIST}`) ?? "")]
  const wanted = family.toLowerCase()
  const face = all.find(({ names }) => names.some((name) => name.toLowerCase() === wanted))
  if (face) {
    const file = win32.isAbsolute(face.file) ? face.file : win32.join(os.root, "Fonts", face.file)
    const installed = os.exists(file)
    return {
      installed,
      basis: `${family} is listed as ${face.file}, and that file ${installed ? "exists" : "is gone"}`,
    }
  }
  const similar = all.find(({ names }) => names.some((name) => name.toLowerCase().startsWith(`${wanted} `)))
  if (similar) return { installed: undefined, basis: `only ${similar.names.join(" & ")} is listed, not ${family}` }
  return { installed: false, basis: `none of the ${all.length} listed faces is ${family}` }
}

/** Pinned ligature font for hosted classic Windows console runs (#34529 Piece 74). */
export const WINDOWS_LIGATURE_FONT = {
  family: MACOS_LIGATURE_FONT.family,
  version: MACOS_LIGATURE_FONT.version,
  license: MACOS_LIGATURE_FONT.license,
  zipUrl: MACOS_LIGATURE_FONT.zipUrl,
  zipSha256: MACOS_LIGATURE_FONT.zipSha256,
  ttfRelativePath: MACOS_LIGATURE_FONT.ttfRelativePath,
  fingerprint: MACOS_LIGATURE_FONT.fingerprint,
  sample: "!= -> => <= ==",
} as const

/** Usual classic Windows console fonts compared against JetBrains Mono in shape verification. */
export const USUAL_WINDOWS_CONSOLE_FONTS = ["Consolas", "Lucida Console", "Courier New", "Cascadia Mono"] as const
export const REQUIRED_WINDOWS_CONSOLE_FONTS = ["Consolas", "Lucida Console", "Courier New"] as const

/** True only on a disposable GitHub-hosted Windows runner, never on a kept machine. */
export function isHostedGitHubWindows(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): boolean {
  return platform === "win32" && env.GITHUB_ACTIONS === "true" && env.RUNNER_ENVIRONMENT === "github-hosted"
}

export interface WindowsFontControl {
  readonly sha256: string
  readonly family: string
  readonly sample: string
  readonly cellWidth: number
  readonly cellHeight: number
  readonly ligaturesProven: boolean
  readonly bitmapShaOn: string
  readonly bitmapShaOff: string
  readonly fingerprint: string
  readonly templates: Record<
    string,
    {
      readonly familyName: string
      readonly source: "supplied file" | "installed"
      readonly sha256?: string
      readonly cells: string[]
      readonly smoothedCells?: string[]
    }
  >
  readonly missingCandidates: string[]
}

export interface WindowsFontVerificationResult {
  readonly font: string
  readonly qualified: boolean
  readonly qualifiedLigatureFont?: string
  readonly reason: string
  readonly proof: {
    readonly font: string
    readonly ttfSha256: string
    readonly windowsFont: Omit<WindowsFontControl, "templates"> & {
      readonly candidateFonts: string[]
      readonly fontSources: Record<string, FontTemplateSource>
    }
    readonly shapeMatch: FontMatchVerdict
  }
}

export type WindowsFontRunner = (
  file: string,
  args: readonly string[],
  env: NodeJS.ProcessEnv,
) => Promise<{ readonly stdout: string; readonly stderr: string }>

export interface WindowsFontLigatureVerifier {
  readonly fontFamily: string
  readonly verify: (args: {
    readonly rgba: Uint8Array
    readonly stripWidth: number
    readonly cellWidth: number
    readonly cellHeight: number
  }) => Promise<WindowsFontVerificationResult>
}

/**
 * Self-contained PowerShell 5.1 + C# 5 helper that verifies the pinned JetBrains Mono TTF's SHA-256,
 * proves its OpenType ligature shaping via WPF DirectWrite (ContextualAlternates/StandardLigatures on vs off),
 * and renders GDI thin + ClearType "0gQ1&" ink masks matching conhost.exe's GdiEngine.
 */
export const WINDOWS_FONT_CONTROL_SCRIPT = `
$ErrorActionPreference = 'Stop'
$ttfPath = $env:TERMINFO_WIN_FONT_TTF
$expectedSha = $env:TERMINFO_WIN_FONT_SHA256
$cellW = [int]$env:TERMINFO_WIN_FONT_CELL_W
$cellH = [int]$env:TERMINFO_WIN_FONT_CELL_H
Add-Type -ReferencedAssemblies @('PresentationCore', 'PresentationFramework', 'WindowsBase', 'System.Xaml') -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Documents;
using System.Windows.Media;
using System.Windows.Media.Imaging;

public static class TerminfoWinFontControl
{
    private const uint FR_PRIVATE = 0x10;
    private const uint ETO_OPAQUE = 0x0002;
    private const uint ETO_CLIPPED = 0x0004;
    private const int OPAQUE = 2;
    private const uint NONANTIALIASED_QUALITY = 3;
    private const uint CLEARTYPE_QUALITY = 5;
    private const uint FIXED_MODERN = 0x31;
    private const uint CLR_INVALID = 0xFFFFFFFFu;
    private static readonly IntPtr HGDI_ERROR = new IntPtr(-1);

    [StructLayout(LayoutKind.Sequential)]
    private struct BITMAPINFOHEADER
    {
        public uint biSize;
        public int biWidth;
        public int biHeight;
        public ushort biPlanes;
        public ushort biBitCount;
        public uint biCompression;
        public uint biSizeImage;
        public int biXPelsPerMeter;
        public int biYPelsPerMeter;
        public uint biClrUsed;
        public uint biClrImportant;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct BITMAPINFO
    {
        public BITMAPINFOHEADER bmiHeader;
        public uint bmiColors;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct RECT
    {
        public int left;
        public int top;
        public int right;
        public int bottom;
    }

    [DllImport("gdi32.dll", CharSet = CharSet.Unicode)]
    private static extern int AddFontResourceExW(string name, uint fl, IntPtr res);

    [DllImport("gdi32.dll", CharSet = CharSet.Unicode)]
    private static extern bool RemoveFontResourceExW(string name, uint fl, IntPtr res);

    [DllImport("gdi32.dll")]
    private static extern IntPtr CreateCompatibleDC(IntPtr hdc);

    [DllImport("gdi32.dll")]
    private static extern bool DeleteDC(IntPtr hdc);

    [DllImport("gdi32.dll")]
    private static extern IntPtr CreateDIBSection(IntPtr hdc, ref BITMAPINFO pbmi, uint usage, out IntPtr ppvBits, IntPtr hSection, uint offset);

    [DllImport("gdi32.dll")]
    private static extern IntPtr SelectObject(IntPtr hdc, IntPtr h);

    [DllImport("gdi32.dll")]
    private static extern bool DeleteObject(IntPtr ho);

    [DllImport("gdi32.dll", CharSet = CharSet.Unicode)]
    private static extern IntPtr CreateFontW(int cHeight, int cWidth, int cEscapement, int cOrientation, int cWeight, uint bItalic, uint bUnderline, uint bStrikeOut, uint iCharSet, uint iOutPrecision, uint iClipPrecision, uint iQuality, uint iPitchAndFamily, string pszFaceName);

    [DllImport("gdi32.dll", CharSet = CharSet.Unicode)]
    private static extern int GetTextFaceW(IntPtr hdc, int c, StringBuilder lpName);

    [DllImport("gdi32.dll")]
    private static extern uint SetTextColor(IntPtr hdc, uint color);

    [DllImport("gdi32.dll")]
    private static extern uint SetBkColor(IntPtr hdc, uint color);

    [DllImport("gdi32.dll")]
    private static extern int SetBkMode(IntPtr hdc, int mode);

    [DllImport("gdi32.dll", CharSet = CharSet.Unicode)]
    private static extern bool ExtTextOutW(IntPtr hdc, int x, int y, uint options, ref RECT lprect, string lpString, uint c, IntPtr lpDx);

    [DllImport("gdi32.dll")]
    private static extern bool GdiFlush();

    private static string HexSha256(byte[] data)
    {
        using (SHA256 sha = SHA256.Create())
        {
            byte[] hash = sha.ComputeHash(data);
            StringBuilder sb = new StringBuilder(hash.Length * 2);
            for (int i = 0; i < hash.Length; i++) sb.Append(hash[i].ToString("x2"));
            return sb.ToString();
        }
    }

    private static string RenderWpfLigatures(FontFamily ff, string sample, bool enableLigatures, out bool hasInk)
    {
        int w = 420;
        int h = 64;
        TextBlock tb = new TextBlock();
        tb.FontFamily = ff;
        tb.FontSize = 24.0;
        tb.Foreground = Brushes.White;
        tb.Background = Brushes.Black;
        tb.Text = sample;
        Typography.SetContextualAlternates(tb, enableLigatures);
        Typography.SetStandardLigatures(tb, enableLigatures);
        tb.Measure(new Size(w, h));
        tb.Arrange(new Rect(0, 0, w, h));
        tb.UpdateLayout();
        RenderTargetBitmap rtb = new RenderTargetBitmap(w, h, 96.0, 96.0, PixelFormats.Pbgra32);
        rtb.Render(tb);
        byte[] buf = new byte[w * h * 4];
        rtb.CopyPixels(buf, w * 4, 0);
        int ink = 0;
        for (int i = 0; i < buf.Length; i += 4)
        {
            if (buf[i] > 32 || buf[i + 1] > 32 || buf[i + 2] > 32) ink++;
        }
        hasInk = ink > 0;
        return HexSha256(buf);
    }

    private static string[] RenderGdiCells(string faceName, string fingerprint, int cellW, int cellH, uint quality, out string actualFace)
    {
        IntPtr hdc = CreateCompatibleDC(IntPtr.Zero);
        if (hdc == IntPtr.Zero) throw new InvalidOperationException("CreateCompatibleDC failed");
        IntPtr hbm = IntPtr.Zero;
        IntPtr oldBm = IntPtr.Zero;
        IntPtr hFont = IntPtr.Zero;
        IntPtr oldFont = IntPtr.Zero;
        Exception primaryError = null;
        try
        {
            BITMAPINFO bmi = new BITMAPINFO();
            bmi.bmiHeader.biSize = (uint)Marshal.SizeOf(typeof(BITMAPINFOHEADER));
            bmi.bmiHeader.biWidth = cellW;
            bmi.bmiHeader.biHeight = -cellH;
            bmi.bmiHeader.biPlanes = 1;
            bmi.bmiHeader.biBitCount = 32;
            bmi.bmiHeader.biCompression = 0;
            IntPtr bitsPtr;
            hbm = CreateDIBSection(hdc, ref bmi, 0, out bitsPtr, IntPtr.Zero, 0);
            if (hbm == IntPtr.Zero || bitsPtr == IntPtr.Zero) throw new InvalidOperationException("CreateDIBSection failed");
            oldBm = SelectObject(hdc, hbm);
            if (oldBm == IntPtr.Zero || oldBm == HGDI_ERROR)
            {
                oldBm = IntPtr.Zero;
                throw new InvalidOperationException("SelectObject(bitmap) failed");
            }
            hFont = CreateFontW(cellH, 0, 0, 0, 400, 0, 0, 0, 0, 0, 0, quality, FIXED_MODERN, faceName);
            if (hFont == IntPtr.Zero) throw new InvalidOperationException("CreateFontW failed");
            oldFont = SelectObject(hdc, hFont);
            if (oldFont == IntPtr.Zero || oldFont == HGDI_ERROR)
            {
                oldFont = IntPtr.Zero;
                throw new InvalidOperationException("SelectObject(font) failed");
            }
            StringBuilder faceBuf = new StringBuilder(128);
            if (GetTextFaceW(hdc, faceBuf.Capacity, faceBuf) <= 0)
            {
                throw new InvalidOperationException("GetTextFaceW failed");
            }
            actualFace = faceBuf.ToString();
            if (!string.Equals(actualFace, faceName, StringComparison.OrdinalIgnoreCase))
            {
                return null;
            }
            if (SetTextColor(hdc, 0x00FFFFFF) == CLR_INVALID) throw new InvalidOperationException("SetTextColor failed");
            if (SetBkColor(hdc, 0x00000000) == CLR_INVALID) throw new InvalidOperationException("SetBkColor failed");
            if (SetBkMode(hdc, OPAQUE) == 0) throw new InvalidOperationException("SetBkMode failed");
            RECT rect = new RECT { left = 0, top = 0, right = cellW, bottom = cellH };
            int pixelCount = cellW * cellH;
            byte[] raw = new byte[pixelCount * 4];
            byte[] zeros = new byte[pixelCount * 4];
            string[] masks = new string[fingerprint.Length];
            for (int c = 0; c < fingerprint.Length; c++)
            {
                Marshal.Copy(zeros, 0, bitsPtr, zeros.Length);
                if (!ExtTextOutW(hdc, 0, 0, ETO_OPAQUE | ETO_CLIPPED, ref rect, fingerprint.Substring(c, 1), 1, IntPtr.Zero))
                {
                    throw new InvalidOperationException("ExtTextOutW failed");
                }
                if (!GdiFlush())
                {
                    throw new InvalidOperationException("GdiFlush failed");
                }
                Marshal.Copy(bitsPtr, raw, 0, raw.Length);
                double[] dists = new double[pixelCount];
                double maxDist = 0.0;
                for (int i = 0; i < pixelCount; i++)
                {
                    int o = i * 4;
                    double b = raw[o];
                    double g = raw[o + 1];
                    double r = raw[o + 2];
                    double d = Math.Sqrt(r * r + g * g + b * b);
                    dists[i] = d;
                    if (d > maxDist) maxDist = d;
                }
                char[] chars = new char[pixelCount];
                double cutoff = maxDist * 0.5;
                for (int i = 0; i < pixelCount; i++)
                {
                    chars[i] = (maxDist >= 20.0 && dists[i] >= cutoff) ? '1' : '0';
                }
                masks[c] = new string(chars);
            }
            return masks;
        }
        catch (Exception ex)
        {
            primaryError = ex;
            throw;
        }
        finally
        {
            List<string> cleanupErrors = new List<string>();
            if (oldFont != IntPtr.Zero)
            {
                IntPtr restoredFont = SelectObject(hdc, oldFont);
                if (restoredFont == IntPtr.Zero || restoredFont == HGDI_ERROR) cleanupErrors.Add("SelectObject(restore font) failed");
            }
            if (hFont != IntPtr.Zero && !DeleteObject(hFont)) cleanupErrors.Add("DeleteObject(font) failed");
            if (oldBm != IntPtr.Zero)
            {
                IntPtr restoredBm = SelectObject(hdc, oldBm);
                if (restoredBm == IntPtr.Zero || restoredBm == HGDI_ERROR) cleanupErrors.Add("SelectObject(restore bitmap) failed");
            }
            if (hbm != IntPtr.Zero && !DeleteObject(hbm)) cleanupErrors.Add("DeleteObject(bitmap) failed");
            if (!DeleteDC(hdc)) cleanupErrors.Add("DeleteDC failed");
            if (cleanupErrors.Count > 0)
            {
                string cleanupMsg = string.Join("; ", cleanupErrors.ToArray());
                if (primaryError != null)
                {
                    throw new InvalidOperationException(primaryError.Message + "; GDI cleanup failed: " + cleanupMsg, primaryError);
                }
                throw new InvalidOperationException("GDI cleanup failed: " + cleanupMsg);
            }
        }
    }

    public static Dictionary<string, object> Run(string ttfPath, string expectedSha, int cellW, int cellH)
    {
        if (!File.Exists(ttfPath)) throw new InvalidOperationException("Pinned ligature font TTF file is missing");
        string actualSha = HexSha256(File.ReadAllBytes(ttfPath));
        if (!string.Equals(actualSha, expectedSha, StringComparison.OrdinalIgnoreCase))
        {
            throw new InvalidOperationException("SHA-256 mismatch: expected " + expectedSha + ", got " + actualSha);
        }
        string family = "JetBrains Mono";
        string sample = "!= -> => <= ==";
        string fingerprint = "0gQ1&";
        string dir = Path.GetDirectoryName(Path.GetFullPath(ttfPath));
        if (!dir.EndsWith(Path.DirectorySeparatorChar.ToString())) dir += Path.DirectorySeparatorChar;
        FontFamily wpfFamily = new FontFamily(new Uri(dir, UriKind.Absolute), "./#" + family);
        bool hasInkOn;
        bool hasInkOff;
        string shaOn = RenderWpfLigatures(wpfFamily, sample, true, out hasInkOn);
        string shaOff = RenderWpfLigatures(wpfFamily, sample, false, out hasInkOff);
        bool ligaturesProven = hasInkOn && hasInkOff && !string.Equals(shaOn, shaOff, StringComparison.Ordinal);

        int added = AddFontResourceExW(ttfPath, FR_PRIVATE, IntPtr.Zero);
        if (added <= 0) throw new InvalidOperationException("AddFontResourceExW failed for pinned ligature font");
        Dictionary<string, object> templates = new Dictionary<string, object>();
        List<string> missing = new List<string>();
        Exception fontPrimaryError = null;
        try
        {
            string[] candidates = new string[] { family, "Consolas", "Lucida Console", "Courier New", "Cascadia Mono" };
            for (int i = 0; i < candidates.Length; i++)
            {
                string name = candidates[i];
                string actualThin;
                string[] thin = RenderGdiCells(name, fingerprint, cellW, cellH, NONANTIALIASED_QUALITY, out actualThin);
                if (thin == null)
                {
                    missing.Add(name);
                    continue;
                }
                string actualSmooth;
                string[] smooth = RenderGdiCells(name, fingerprint, cellW, cellH, CLEARTYPE_QUALITY, out actualSmooth);
                Dictionary<string, object> entry = new Dictionary<string, object>();
                entry["familyName"] = actualThin;
                entry["source"] = (i == 0) ? "supplied file" : "installed";
                if (i == 0) entry["sha256"] = actualSha;
                entry["cells"] = thin;
                if (smooth != null) entry["smoothedCells"] = smooth;
                templates[name] = entry;
            }
        }
        catch (Exception ex)
        {
            fontPrimaryError = ex;
            throw;
        }
        finally
        {
            if (!RemoveFontResourceExW(ttfPath, FR_PRIVATE, IntPtr.Zero))
            {
                if (fontPrimaryError != null)
                {
                    throw new InvalidOperationException(fontPrimaryError.Message + "; RemoveFontResourceExW failed", fontPrimaryError);
                }
                throw new InvalidOperationException("RemoveFontResourceExW failed");
            }
        }

        Dictionary<string, object> result = new Dictionary<string, object>();
        result["sha256"] = actualSha;
        result["family"] = family;
        result["sample"] = sample;
        result["cellWidth"] = cellW;
        result["cellHeight"] = cellH;
        result["ligaturesProven"] = ligaturesProven;
        result["bitmapShaOn"] = shaOn;
        result["bitmapShaOff"] = shaOff;
        result["fingerprint"] = fingerprint;
        result["templates"] = templates;
        result["missingCandidates"] = missing;
        return result;
    }
}
'@
$res = [TerminfoWinFontControl]::Run($ttfPath, $expectedSha, $cellW, $cellH)
$res | ConvertTo-Json -Depth 6 -Compress
`

function redactFontHelperPaths(text: string, knownPaths: readonly string[]): string {
  let out = text
  for (const path of knownPaths) {
    if (path) out = out.split(path).join("<redacted-path>")
  }
  return out
    .replace(/[A-Za-z]:\\[^\s'"`,;()]+/g, "<redacted-path>")
    .replace(/\\\\[^\s'"`,;()]+/g, "<redacted-path>")
    .replace(/(^|[\s'"(])\/(?:tmp|var|Users|home|private)[^\s'"`,;)]*/g, "$1<redacted-path>")
}

function readFsErrorCode(error: unknown): string {
  if (error && typeof error === "object" && "code" in error) {
    const code = (error as { readonly code?: unknown }).code
    if (typeof code === "string" && code.length > 0) return code
  }
  return error instanceof Error ? error.name : "UNKNOWN"
}

export interface WindowsFontTempFs {
  readonly mkdtempSync: (prefix: string) => string
  readonly writeFileSync: (path: string, data: string, encoding: BufferEncoding) => void
  readonly rmSync: (path: string, options: { readonly recursive: true; readonly force: true }) => void
}

export function createWindowsFontLigatureVerifier(options: {
  readonly ttfPath: string | undefined
  readonly expectedSha256: string | undefined
  readonly appId: string
  readonly platform?: NodeJS.Platform
  readonly env?: NodeJS.ProcessEnv
  readonly run?: WindowsFontRunner
  readonly fsOps?: Partial<WindowsFontTempFs>
}):
  | { readonly status: "ready"; readonly verifier: WindowsFontLigatureVerifier }
  | { readonly status: "refused"; readonly reason: string } {
  if (!isHostedGitHubWindows(options.env, options.platform)) {
    return {
      status: "refused",
      reason:
        "Windows ligature font setup runs only on a disposable GitHub-hosted Windows runner, never on a kept machine",
    }
  }
  if (options.appId !== "conhost") {
    return {
      status: "refused",
      reason: `Windows ligature font verifier is scoped to conhost, not ${options.appId}`,
    }
  }
  if (!options.ttfPath || !options.expectedSha256 || !/^[a-f0-9]{64}$/i.test(options.expectedSha256)) {
    return {
      status: "refused",
      reason: "Windows ligature font file path or pinned SHA-256 is absent",
    }
  }
  const ttfPath = options.ttfPath
  const expectedSha256 = options.expectedSha256.toLowerCase()
  const runner: WindowsFontRunner =
    options.run ??
    ((file, args, env) =>
      execFileAsync(file, [...args], {
        env,
        timeout: 30_000,
        maxBuffer: 4 * 1024 * 1024,
        windowsHide: true,
      }))
  const tempFs: WindowsFontTempFs = {
    mkdtempSync: options.fsOps?.mkdtempSync ?? mkdtempSync,
    writeFileSync: options.fsOps?.writeFileSync ?? writeFileSync,
    rmSync: options.fsOps?.rmSync ?? rmSync,
  }
  return {
    status: "ready",
    verifier: {
      fontFamily: WINDOWS_LIGATURE_FONT.family,
      verify: async ({ rgba, stripWidth, cellWidth, cellHeight }) => {
        const helperEnv: NodeJS.ProcessEnv = {
          ...(options.env ?? process.env),
          TERMINFO_WIN_FONT_TTF: ttfPath,
          TERMINFO_WIN_FONT_SHA256: expectedSha256,
          TERMINFO_WIN_FONT_CELL_W: String(cellWidth),
          TERMINFO_WIN_FONT_CELL_H: String(cellHeight),
        }
        // Write helper to os.tmpdir() (outside the uploaded artifacts dir) so -File avoids the 32,767-char Win32 limit.
        let tempDir: string
        try {
          tempDir = tempFs.mkdtempSync(join(tmpdir(), "terminfo-win-font-"))
        } catch (error) {
          throw new Error(
            `Windows font-control helper failed during create temp directory (code ${readFsErrorCode(error)})`,
          )
        }
        const scriptPath = join(tempDir, "font-control.ps1")
        let stdout = ""
        let primaryError: Error | null = null
        let cleanupFailure: string | null = null
        try {
          try {
            tempFs.writeFileSync(scriptPath, WINDOWS_FONT_CONTROL_SCRIPT, "utf8")
          } catch (error) {
            throw new Error(
              `Windows font-control helper failed during write helper script (code ${readFsErrorCode(error)})`,
            )
          }
          try {
            const ran = await runner(
              "powershell.exe",
              ["-STA", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", scriptPath],
              helperEnv,
            )
            stdout = ran.stdout
          } catch (error) {
            const raw = error instanceof Error ? error.message : String(error)
            throw new Error(
              `Windows font-control helper failed: ${redactFontHelperPaths(raw, [ttfPath, scriptPath, tempDir])}`,
            )
          }
        } catch (error) {
          primaryError = error instanceof Error ? error : new Error(String(error))
        } finally {
          try {
            tempFs.rmSync(tempDir, { recursive: true, force: true })
          } catch (rmError) {
            cleanupFailure = `remove temp directory (code ${readFsErrorCode(rmError)})`
          }
        }
        if (primaryError && cleanupFailure) {
          throw new Error(`${primaryError.message}; cleanup failed during ${cleanupFailure}`, {
            cause: primaryError,
          })
        }
        if (primaryError) throw primaryError
        if (cleanupFailure) {
          throw new Error(`Windows font-control helper failed during ${cleanupFailure}`)
        }
        const parsed = JSON.parse(stdout) as WindowsFontControl & { readonly ttfPath?: string }
        if (parsed.sha256.toLowerCase() !== expectedSha256) {
          throw new Error(`Windows font-control SHA-256 mismatch: expected ${expectedSha256}, got ${parsed.sha256}`)
        }
        const count = WINDOWS_LIGATURE_FONT.fingerprint.length
        const appCells = sliceCellInkMasks(rgba, stripWidth, cellWidth, cellHeight, count)
        const templates: Record<string, FontTemplateEntry> = {}
        const fontSources: Record<string, FontTemplateSource> = {}
        for (const [name, entry] of Object.entries(parsed.templates)) {
          if (entry.source === "supplied file") {
            if (!entry.sha256 || !/^[a-f0-9]{64}$/i.test(entry.sha256)) {
              throw new Error(`Windows font-control supplied file template for ${name} is missing its SHA-256`)
            }
            fontSources[name] = { source: "supplied file", sha256: entry.sha256.toLowerCase() }
          } else if (entry.source === "installed") {
            fontSources[name] = { source: "installed" }
          } else {
            throw new Error(
              `Windows font-control template for ${name} must record source "supplied file" or "installed"`,
            )
          }
          templates[name] = {
            thin: entry.cells.map((bits) => inkMaskFromString(bits, cellWidth, cellHeight)),
            ...(entry.smoothedCells
              ? { smoothed: entry.smoothedCells.map((bits) => inkMaskFromString(bits, cellWidth, cellHeight)) }
              : {}),
          }
        }
        const jbSource = fontSources[WINDOWS_LIGATURE_FONT.family]
        if (!jbSource || jbSource.source !== "supplied file" || jbSource.sha256 !== expectedSha256) {
          throw new Error(
            `Windows font-control ${WINDOWS_LIGATURE_FONT.family} must come from supplied file ${expectedSha256}`,
          )
        }
        const shapeMatch = compareFontFingerprint(appCells, templates, {
          targetFont: WINDOWS_LIGATURE_FONT.family,
          requiredUsualFonts: REQUIRED_WINDOWS_CONSOLE_FONTS,
          maxSameFontDistance: MAX_SAME_FONT_DISTANCE,
          minMargin: MIN_FONT_MARGIN,
        })
        const { templates: _dropped, ttfPath: _droppedPath, ...windowsFontSummary } = parsed
        const qualified = parsed.ligaturesProven && shapeMatch.qualified
        const reason = !parsed.ligaturesProven
          ? `DirectWrite did not shape "${parsed.sample}" into ligatures in ${parsed.family}`
          : shapeMatch.reason
        return {
          font: parsed.family,
          qualified,
          ...(qualified ? { qualifiedLigatureFont: `${parsed.family} (${parsed.sha256})` } : {}),
          reason,
          proof: {
            font: parsed.family,
            ttfSha256: parsed.sha256,
            windowsFont: { ...windowsFontSummary, candidateFonts: Object.keys(parsed.templates), fontSources },
            shapeMatch,
          },
        }
      },
    },
  }
}
