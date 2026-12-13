/**
 * The ONE parser for an app-launch receipt, and for the derived-source-tree artifact inside it.
 *
 * It is a separate module because TWO callers must share exactly this shape: `run-parser`, which
 * validates a run document before any evidence is selected, and the hosted apparatus producer
 * (`scripts/hosted-runner-receipt.ts`), which is fetched into an empty directory and run under Node's
 * type stripping before any checkout exists (@cto 2026-10-08, 28216). The two-file bootstrap cannot
 * resolve a workspace package, and a second copy of this parser is exactly the drift this extraction
 * exists to prevent - so this module imports ONLY node built-ins and type-only names.
 *
 * It also owns the ONE placeholder predicate (`PLACEHOLDER`), because both callers must refuse a
 * digest nothing measured with the same rule (27874), and a second copy of that rule is the same
 * drift this module exists to prevent.
 */
import { win32 } from "node:path"
import type {
  AppLaunchReceipt,
  AppSourceArtifact,
  DerivedSourceTreeArtifact,
  ProbeSubject,
  RunOrigin,
  WindowsMesaRendererReceipt,
} from "@terminfo/probe-defs"

const object = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value)
const nonempty = (value: unknown): value is string => typeof value === "string" && value.length > 0
function fail(path: string, message: string): never {
  throw new Error(`${path}: ${message}`)
}

/**
 * A path a retained receipt may carry: absolute, or the home-relative/estate-relative form
 * finalizeCollectedDraft writes once a person's home or the estate root is relativized (#44970).
 * Any `..` segment climbs and NUL is refused. Kept local, not imported from @terminfo/probe-defs,
 * because this module is fetched and run under bare Node with no workspace packages (28216).
 */
export function isRetainedPath(value: string): boolean {
  if (value.includes("\0") || value.split("/").includes("..")) return false
  return value.startsWith("/") || value === "~" || value.startsWith("~/") || value === "." || value.startsWith("./")
}
const asString = (value: unknown, path: string, name: string): string =>
  nonempty(value) ? value : fail(path, `missing ${name}`)

/** One repeated character at any length - what a hand writes when nothing was measured. The apparatus
 * derives a digest from real bytes, so a placeholder is refused BY NAME: admitting one is admitting a
 * receipt nothing derived (27874). */
export const PLACEHOLDER = /^(.)\1*$/

/**
 * The one non-stock launch a hosted Mac app carries (33601, @cto e2ce2090/5cffb5d6): the workflow's
 * alacritty case adds `-o window.padding.x=1 -o window.padding.y=1`, and the receipt states it here.
 */
export const MAC_ALACRITTY_LAUNCH_DEVIATION =
  "window padding explicitly set to 1 px on both axes instead of stock 0, to move cells away from the macOS shaded window edge"

/**
 * Mac Ghostty's one non-stock setting (#37667): the workflow sets `scrollbar = never` / `--scrollbar=never`
 * so macOS's overlay vertical scrollbar (default `system`) does not fade out in the 3 px strip beside the
 * witnessed grid during calibration renewals (runs 45269053904 and 45287200654); scrolling via keybind/AppleScript
 * is unchanged, and the receipt states the override here.
 */
export const MAC_GHOSTTY_LAUNCH_DEVIATION =
  "macOS overlay scrollbar turned off (--scrollbar=never / scrollbar = never) instead of stock system, so scrollbar fade-out beside the grid does not invalidate calibration renewals"

/**
 * Mac Warp's one non-stock setting (33000, @cto 6d29aed9/da23ce0a): the workflow's Warp preference step writes
 * SnackbarEnabled=false so the sticky command header does not cover grid rows 1-3, and the receipt states it here.
 */
export const MAC_WARP_LAUNCH_DEVIATION =
  "sticky command header turned off (Warp preference SnackbarEnabled=false) instead of stock on, so it does not cover the top grid rows the capture reads"

/**
 * #34899 (@cto REVISE 1, 2026-11-18): a run that reads Warp's block chrome leaves SnackbarEnabled at its stock value
 * instead of writing it false, so the sticky command header renders and the measured frame can carry the chrome an
 * A/B/C/D criterion reads. Nothing is written, so there is nothing to restore; the receipt states why this run differs
 * from every other Warp run, and the run's own calibration remains the only proof of which rows are readable.
 */
export const MAC_WARP_STOCK_HEADER_DEVIATION =
  "sticky command header left at its stock setting instead of turned off, for the prompt-mark block-chrome criterion; rows 1-3 may be covered and this run's own calibration is the only proof of what is readable"

/** Matches `alacritty <semver> (<rev>)` from `alacritty --version` stdout. */
export const ALACRITTY_VERSION_PATTERN =
  /^alacritty\s+([0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?)\b/i

/** Matches `mintty '3.8.3' ...` or `mintty 3.7.7 (...)` from `mintty --version` stdout. */
export const MINTTY_VERSION_PATTERN =
  /^mintty\s+'?([0-9]+\.[0-9]+(?:\.[0-9]+)?(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?)'?(?:\s|$)/i

/** The Mesa3D files the hosted Windows route places beside the app: a measured renderer is exactly this set. */
export const WINDOWS_MESA_RENDERER_DLLS: readonly string[] = ["opengl32.dll"]

/** A digest the apparatus derived from bytes: present, a sha256, and carrying real entropy. */
function measuredDigest(value: unknown, path: string, field: string): string {
  const digest = asString(value, path, field)
  if (!/^[a-f0-9]{64}$/.test(digest)) fail(path, `invalid ${field}`)
  if (PLACEHOLDER.test(digest)) {
    fail(path, `${field} is a placeholder: one repeated character, so no bytes were measured`)
  }
  return digest
}

/**
 * A DERIVED source artifact is honest only when the receipt names the proof: the upstream source at
 * `url`@`revision`, the tree hash nixpkgs pins for it (`narSri`, the trust root tying the tar to
 * upstream) and the derived tar's flat `sha256`, the one re-measured in the image (@cto 2026-10-06,
 * 27892). The key set is EXACT, so a missing revision and an unknown kind are both refused by name.
 */
export function parseDerivedSourceTree(
  value: Record<string, unknown>,
  path: string,
  field: string,
): DerivedSourceTreeArtifact {
  if (Object.keys(value).sort().join(",") !== "kind,narSri,revision,sha256,url") {
    fail(path, `invalid ${field} fields`)
  }
  const url = asString(value.url, path, `${field}.url`)
  let parsedUrl: URL
  try {
    parsedUrl = new URL(url)
  } catch {
    fail(path, `invalid ${field}.url`)
  }
  if (parsedUrl.protocol !== "https:") fail(path, `${field}.url must use HTTPS`)
  const revision = asString(value.revision, path, `${field}.revision`)
  const narSri = asString(value.narSri, path, `${field}.narSri`)
  if (!narSri.startsWith("sha256-")) fail(path, `invalid ${field}.narSri`)
  const sha256 = measuredDigest(value.sha256, path, `${field}.sha256`)
  return { kind: "derived-source-tree", url, revision, narSri, sha256 }
}

/** The one pre-persistence invocation transform; explicit sensitive indexes/values always win. */
export function transformInvocation(
  argv: readonly string[],
  declaredSensitive: readonly (number | string)[] = [],
): string[] {
  if (argv.length === 0 || !argv[0]) throw new Error("Invocation argv requires an invoked binary")
  const redacted = argv.map((value, index) =>
    declaredSensitive.includes(index) || declaredSensitive.includes(value) ? "[redacted]" : value,
  )
  const sensitiveName = /(token|secret|password|passwd|api-?key|credential|auth|bearer|session)/i
  for (const [index, argument] of argv.entries()) {
    if (index === 0) continue
    if (argument === "--") break
    if (argument === "-" || !argument.startsWith("-")) continue
    const equals = argument.indexOf("=")
    const name = (equals < 0 ? argument : argument.slice(0, equals)).replace(/^-+/, "")
    if (!sensitiveName.test(name)) continue
    if (equals >= 0) {
      if (redacted[index] !== "[redacted]") redacted[index] = argument.slice(0, equals + 1) + "[redacted]"
    } else {
      const next = argv[index + 1]
      if (next !== undefined && !next.startsWith("-")) redacted[index + 1] = "[redacted]"
    }
  }
  return redacted
}

function parseInvocation(value: unknown, path: string): string[] {
  if (!Array.isArray(value) || value.length === 0 || typeof value[0] !== "string" || value[0].length === 0) {
    fail(path, "appLaunch.argv must be a non-empty invocation array")
  }
  if (!value.every((argument): argument is string => typeof argument === "string")) {
    fail(path, "appLaunch.argv entries must be strings")
  }
  return [...value]
}

function parseCodeSignature(
  value: unknown,
  path: string,
): {
  identifier: string
  cdHash: string
  strictVerified: true
} {
  if (!object(value)) fail(path, "missing appLaunch.sourceArtifact.codeSignature")
  const identifier = asString(value.identifier, path, "appLaunch.codeSignature.identifier")
  const cdHash = asString(value.cdHash, path, "appLaunch.codeSignature.cdHash")
  if (!/^[a-f0-9]{40}$/.test(cdHash)) fail(path, "invalid appLaunch.sourceArtifact.codeSignature.cdHash")
  if (value.strictVerified !== true) {
    fail(path, "appLaunch.sourceArtifact.codeSignature.strictVerified must be true")
  }
  return { identifier, cdHash, strictVerified: true }
}

export function parseAppLaunchReceipt(
  value: unknown,
  originKind: RunOrigin["kind"],
  subjectKind: ProbeSubject["kind"],
  path: string,
): AppLaunchReceipt | undefined {
  if (value === undefined) return undefined
  if (originKind !== "collector" || subjectKind !== "term" || !object(value)) {
    fail(path, "appLaunch requires an app collector run")
  }
  const argv = value.argv === undefined ? undefined : parseInvocation(value.argv, path)
  if (Object.hasOwn(value, "platform") && value.platform !== "win32") {
    fail(path, "unknown appLaunch.platform")
  }
  if (value.platform === "win32") {
    const keys = Object.keys(value)
      .filter((key) => key !== "argv")
      .sort()
      .join(",")
    if (
      keys !== "executablePath,executableSha256,platform,productVersion,sourceArtifact" &&
      keys !== "executablePath,executableSha256,mesaRenderer,platform,productVersion,sourceArtifact"
    ) {
      fail(path, "invalid win32 appLaunch fields; Windows and bundle fields cannot be mixed")
    }
    const executablePath = asString(value.executablePath, path, "appLaunch.executablePath")
    if (!win32.isAbsolute(executablePath) || win32.parse(executablePath).root.length <= 1) {
      fail(path, "win32 appLaunch.executablePath must be absolute")
    }
    const productVersion = asString(value.productVersion, path, "appLaunch.productVersion")
    if (productVersion.trim().length === 0) fail(path, "missing appLaunch.productVersion")
    if (productVersion !== productVersion.trim() || /[\r\n]/.test(productVersion)) {
      fail(path, "appLaunch.productVersion has surrounding whitespace or a newline")
    }
    const executableSha256 = measuredDigest(value.executableSha256, path, "appLaunch.executableSha256")
    if (!object(value.sourceArtifact)) fail(path, "missing appLaunch.sourceArtifact")
    const sourceKind = value.sourceArtifact.kind
    if (sourceKind !== "portable-zip" && sourceKind !== "portable-exe" && sourceKind !== "preinstalled-exe") {
      fail(path, "win32 appLaunch.sourceArtifact must be portable-zip, portable-exe, or preinstalled-exe")
    }
    const expectedSourceKeys =
      sourceKind === "preinstalled-exe" ? "imageOS,imageVersion,kind,path,sha256" : "kind,path,sha256"
    if (Object.keys(value.sourceArtifact).sort().join(",") !== expectedSourceKeys) {
      fail(path, "invalid win32 appLaunch.sourceArtifact fields")
    }
    const sourcePath = asString(value.sourceArtifact.path, path, "appLaunch.sourceArtifact.path")
    if (!win32.isAbsolute(sourcePath) || win32.parse(sourcePath).root.length <= 1) {
      fail(path, "win32 appLaunch.sourceArtifact.path must be absolute")
    }
    const sha256 = measuredDigest(value.sourceArtifact.sha256, path, "appLaunch.sourceArtifact.sha256")
    if ((sourceKind === "portable-exe" || sourceKind === "preinstalled-exe") && executableSha256 !== sha256) {
      fail(path, `win32 ${sourceKind} appLaunch.executableSha256 must match sourceArtifact.sha256`)
    }
    if ((sourceKind === "portable-zip" || sourceKind === "preinstalled-exe") && value.mesaRenderer !== undefined) {
      fail(path, `win32 ${sourceKind} appLaunch cannot carry mesaRenderer`)
    }
    let sourceArtifact:
      | { kind: "portable-zip" | "portable-exe"; path: string; sha256: string }
      | { kind: "preinstalled-exe"; path: string; sha256: string; imageOS: string; imageVersion: string }
    if (sourceKind === "preinstalled-exe") {
      const imageOS = asString(value.sourceArtifact.imageOS, path, "appLaunch.sourceArtifact.imageOS")
      if (imageOS !== imageOS.trim() || /[\r\n]/.test(imageOS)) {
        fail(path, "appLaunch.sourceArtifact.imageOS has surrounding whitespace or a newline")
      }
      const imageVersion = asString(value.sourceArtifact.imageVersion, path, "appLaunch.sourceArtifact.imageVersion")
      if (imageVersion !== imageVersion.trim() || /[\r\n]/.test(imageVersion)) {
        fail(path, "appLaunch.sourceArtifact.imageVersion has surrounding whitespace or a newline")
      }
      sourceArtifact = { kind: "preinstalled-exe", path: sourcePath, sha256, imageOS, imageVersion }
    } else {
      sourceArtifact = { kind: sourceKind, path: sourcePath, sha256 }
    }
    let mesaRenderer: WindowsMesaRendererReceipt | undefined
    if (value.mesaRenderer !== undefined) {
      if (!object(value.mesaRenderer)) fail(path, "invalid win32 appLaunch.mesaRenderer")
      if (Object.keys(value.mesaRenderer).sort().join(",") !== "archivePath,archiveSha256,dlls,upstream,version") {
        fail(path, "invalid win32 appLaunch.mesaRenderer fields")
      }
      const upstream = asString(value.mesaRenderer.upstream, path, "appLaunch.mesaRenderer.upstream")
      if (upstream !== upstream.trim() || /[\r\n]/.test(upstream)) {
        fail(path, "appLaunch.mesaRenderer.upstream has surrounding whitespace or a newline")
      }
      const version = asString(value.mesaRenderer.version, path, "appLaunch.mesaRenderer.version")
      if (version !== version.trim() || /[\r\n]/.test(version)) {
        fail(path, "appLaunch.mesaRenderer.version has surrounding whitespace or a newline")
      }
      const archivePath = asString(value.mesaRenderer.archivePath, path, "appLaunch.mesaRenderer.archivePath")
      if (!win32.isAbsolute(archivePath) || win32.parse(archivePath).root.length <= 1) {
        fail(path, "win32 appLaunch.mesaRenderer.archivePath must be absolute")
      }
      const archiveSha256 = measuredDigest(
        value.mesaRenderer.archiveSha256,
        path,
        "appLaunch.mesaRenderer.archiveSha256",
      )
      if (!Array.isArray(value.mesaRenderer.dlls) || value.mesaRenderer.dlls.length === 0) {
        fail(path, "win32 appLaunch.mesaRenderer.dlls must be a non-empty array")
      }
      const dlls = value.mesaRenderer.dlls.map((entry, index) => {
        const field = `appLaunch.mesaRenderer.dlls[${String(index)}]`
        if (!object(entry) || Object.keys(entry).sort().join(",") !== "name,path,sha256") {
          fail(path, `invalid win32 ${field} fields`)
        }
        const name = asString(entry.name, path, `${field}.name`)
        if (name !== name.trim() || /[\r\n/\\]/.test(name)) {
          fail(path, `invalid win32 ${field}.name`)
        }
        const dllPath = asString(entry.path, path, `${field}.path`)
        if (!win32.isAbsolute(dllPath) || win32.parse(dllPath).root.length <= 1) {
          fail(path, `win32 ${field}.path must be absolute`)
        }
        const dllSha256 = measuredDigest(entry.sha256, path, `${field}.sha256`)
        return { name, path: dllPath, sha256: dllSha256 }
      })
      for (const required of WINDOWS_MESA_RENDERER_DLLS) {
        if (!dlls.some((dll) => dll.name.toLowerCase() === required)) {
          fail(path, `win32 appLaunch.mesaRenderer.dlls must include ${required}`)
        }
      }
      mesaRenderer = { upstream, version, archivePath, archiveSha256, dlls }
    }
    return {
      platform: "win32",
      ...(argv !== undefined && { argv }),
      executablePath,
      productVersion,
      executableSha256,
      sourceArtifact,
      ...(mesaRenderer && { mesaRenderer }),
    }
  }
  if (Object.hasOwn(value, "productVersion")) fail(path, "mixed Windows and bundle appLaunch fields")
  const bundlePath = asString(value.bundlePath, path, "appLaunch.bundlePath")
  const cfBundleShortVersionString = asString(
    value.cfBundleShortVersionString,
    path,
    "appLaunch.cfBundleShortVersionString",
  )
  const cfBundleVersion = asString(value.cfBundleVersion, path, "appLaunch.cfBundleVersion")
  const executablePath = asString(value.executablePath, path, "appLaunch.executablePath")
  if (!isRetainedPath(bundlePath) || !isRetainedPath(executablePath)) {
    fail(path, "appLaunch bundle and executable paths must be absolute or home-relative")
  }
  const executableSha256 = measuredDigest(value.executableSha256, path, "appLaunch.executableSha256")
  if (!object(value.sourceArtifact)) fail(path, "missing appLaunch.sourceArtifact")
  let sourceArtifact: AppSourceArtifact
  if (value.sourceArtifact.kind === "sealed-macos-system-volume") {
    if (
      Object.keys(value.sourceArtifact).sort().join(",") !==
      "codeSignature,kind,macOSBuild,sealed,snapshotName,snapshotUUID"
    ) {
      fail(path, "invalid sealed appLaunch.sourceArtifact fields")
    }
    const macOSBuild = asString(value.sourceArtifact.macOSBuild, path, "appLaunch.sourceArtifact.macOSBuild")
    const snapshotUUID = asString(value.sourceArtifact.snapshotUUID, path, "appLaunch.sourceArtifact.snapshotUUID")
    const snapshotName = asString(value.sourceArtifact.snapshotName, path, "appLaunch.sourceArtifact.snapshotName")
    if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(snapshotUUID)) {
      fail(path, "invalid appLaunch.sourceArtifact.snapshotUUID")
    }
    if (value.sourceArtifact.sealed !== true) fail(path, "appLaunch.sourceArtifact.sealed must be true")
    const codeSignature = parseCodeSignature(value.sourceArtifact.codeSignature, path)
    sourceArtifact = {
      kind: "sealed-macos-system-volume",
      macOSBuild,
      snapshotUUID,
      snapshotName,
      sealed: true,
      codeSignature,
    }
  } else if (value.sourceArtifact.kind === "developer-id-signed-bundle") {
    if (Object.keys(value.sourceArtifact).sort().join(",") !== "codeSignature,kind") {
      fail(path, "invalid developer-id-signed-bundle appLaunch.sourceArtifact fields")
    }
    const signature = value.sourceArtifact.codeSignature
    if (!object(signature)) fail(path, "missing appLaunch.sourceArtifact.codeSignature")
    if (Object.keys(signature).sort().join(",") !== "cdHash,identifier,strictVerified") {
      fail(path, "invalid developer-id-signed-bundle appLaunch.sourceArtifact.codeSignature fields")
    }
    sourceArtifact = {
      kind: "developer-id-signed-bundle",
      codeSignature: parseCodeSignature(signature, path),
    }
  } else if (value.sourceArtifact.kind === "derived-source-tree") {
    sourceArtifact = parseDerivedSourceTree(value.sourceArtifact, path, "appLaunch.sourceArtifact")
  } else if (value.sourceArtifact.kind === undefined) {
    const sourcePath = asString(value.sourceArtifact.path, path, "appLaunch.sourceArtifact.path")
    if (!isRetainedPath(sourcePath)) fail(path, "invalid appLaunch.sourceArtifact")
    const sha256 = measuredDigest(value.sourceArtifact.sha256, path, "appLaunch.sourceArtifact.sha256")
    sourceArtifact = { path: sourcePath, sha256 }
  } else {
    fail(path, "unknown appLaunch.sourceArtifact kind")
  }
  let launchDeviation: string | undefined
  if (value.launchDeviation !== undefined) {
    launchDeviation = asString(value.launchDeviation, path, "appLaunch.launchDeviation")
    if (
      launchDeviation.trim().length === 0 ||
      launchDeviation !== launchDeviation.trim() ||
      /[\r\n]/.test(launchDeviation)
    ) {
      fail(path, "appLaunch.launchDeviation must be one non-empty line without surrounding whitespace")
    }
  }
  return {
    ...(argv !== undefined && { argv }),
    ...(launchDeviation !== undefined && { launchDeviation }),
    bundlePath,
    cfBundleShortVersionString,
    cfBundleVersion,
    executablePath,
    executableSha256,
    sourceArtifact,
  }
}
