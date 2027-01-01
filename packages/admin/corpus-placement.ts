/** Place collected runs and read the stored corpus through the canonical parser. */
import { createHash } from "node:crypto"
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { isDeepStrictEqual } from "node:util"
import {
  CAPTURE_BINDING_SUFFIX,
  parseCaptureBinding,
  type ProbeSuiteManifest,
  type ProbeSubject,
} from "@terminfo/probe-defs"
import {
  decodeExactUtf8,
  measuredVersionTokens,
  parseJsonStrict,
  parseRun,
  runTraceFacts,
  parseSuiteManifest,
  type LoadedRun,
  type RunTraceFacts,
} from "@terminfo/run-parser"
import { WINDOWS_MESA_RENDERER_DLLS } from "../run-parser/src/app-launch.ts"
import {
  deriveIdentity,
  resolveMeasuredAppVersion,
  verifyTerminalIdentity,
  TERMINAL_IDENTITY_RULES,
  type TerminalIdentityRule,
} from "../terminfo.dev/src/identity-guard.ts"
import { windowsCommBase } from "../terminfo.dev/src/windows-process-ancestry.ts"
import { hostedDarwinAppFromExecutablePath } from "../terminfo.dev/src/owned-terminal.ts"
import { parseLinuxClipboardReceipt } from "../terminfo.dev/src/linux-clipboard.ts"
import { loadFeatures } from "@terminfo/catalog"

import { outerLaunchMismatch } from "./src/outer-launch.ts"
import { RAW_REPLY_DIR, externalizeRawReplies, resolveRawReplyArtifacts } from "./raw-reply-artifacts.ts"
import {
  bindReceiptToRun,
  HOSTED_IDENTITY_SOURCES,
  parseDisposableReceipt,
  parseMuxAttachmentProof,
  muxAttachmentConfigMatches,
  muxAttachmentVersionMatches,
  type ReceiptTarget,
} from "../terminfo.dev/src/disposable-receipt.ts"
import { verifySuiteManifest } from "./suite-manifest.ts"
import { derivedSuiteManifest, probeSuiteSnapshot } from "./versions.ts"

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..")
export const CONTENT_DIR = join(ROOT, "content")
const RUN_DIRS: Record<ProbeSubject["kind"], string> = {
  term: "probes-apps",
  lib: "probes-libs",
  mux: "probes-mux",
}

/**
 * A full collection after a one-time corpus build. Bun collects late, so each build's garbage (a run document's parse,
 * the projection, the matrix, the analysis) piled onto the next: three test processes crossed the 3 GiB worker cap on
 * 2026-11-11 (33549). Node, which VitePress dev runs under, exposes no collection call and keeps its own heuristics.
 */
export function collectGarbage(): void {
  if (typeof Bun !== "undefined") Bun.gc(true)
}

/** Over the 50-run corpus of 2026-11-11 the read peaked at 1.95 GB RSS, 1.29 GB collecting every 5 runs, same wall time. */
const RUNS_PER_COLLECTION = 5

/**
 * A stored run's text with every externalized rawReplies literal put back (#39385): byte-identical to the collected
 * run, so its sha256 is the one parseRun records. Every corpus read of a run goes through here.
 */
export function readStoredRunText(path: string, contentDir: string): string {
  return resolveRawReplyArtifacts(path, readFileSync(path, "utf8"), (sha256) => {
    const artifact = join(contentDir, RAW_REPLY_DIR, `${sha256}.txt`)
    return existsSync(artifact) ? readFileSync(artifact) : undefined
  })
}

/**
 * Rereads between forced collections (#33549/#33556: the 3 GiB test line). Collecting before EVERY reread kept one run
 * live at a time but cost most of publicResults: 141 rereads on the 303-run corpus of 2026-12-08, 72-73 s at host load
 * ~90. Measured in generateApi, runs side by side at one load: publicResults time / RSS right after it / process peak
 * (VmHWM): every 1: 72 s / 1.13 / 2.23 GiB; every 3: 55 s / 1.27 / 2.33 GiB; every 5: 55 s / 1.23 / 2.28 GiB;
 * every 10: 52 s / 1.31 GiB; every 25: 49 s / 2.03 GiB. Five buys the time for no peak that matters; past ten the
 * retained parses grow toward the line for ~3 s more.
 */
const REREADS_PER_COLLECTION = 5

function storedRunReader(
  path: string,
  contentDir: string,
  runId: string,
  sha256: string,
  beforeReread: () => void,
): () => RunTraceFacts {
  // Capture only immutable references and parser inputs, never the loaded run whose payload can be large.
  return () => {
    // Earlier traces' raw parses are unreachable now; at most REREADS_PER_COLLECTION of them are live while rereading.
    // Per run, never per cell; full-build tradeoff measured 140 to 189 opens and 98.5 to 106.8 seconds.
    beforeReread()
    let bytes: string
    try {
      bytes = readStoredRunText(path, contentDir)
    } catch (cause) {
      throw new Error(`${path}: cannot reread stored run ${runId}`, { cause })
    }
    const digest = createHash("sha256").update(bytes).digest("hex")
    if (digest !== sha256) {
      throw new Error(
        `${path}: stored run ${runId} sha256 digest changed after load; expected ${sha256}, got ${digest}`,
      )
    }
    // This closure exists only after this process's canonical parseRun validated the same SHA.
    return runTraceFacts(parseJsonStrict(path, bytes) as Record<string, unknown>)
  }
}

/**
 * One corpus read; a projection may retain compact facts while each validated raw run is still local.
 * The suites map is the only read of the retained suite directory (#34868): a projection that needs a
 * suite's declared cohort takes it from this argument instead of rescanning `suites/` itself.
 */
export function loadStoredRuns(contentDir: string, catalog: readonly string[]): LoadedRun[]
export function loadStoredRuns<T>(
  contentDir: string,
  catalog: readonly string[],
  project: (run: LoadedRun, reread: () => RunTraceFacts, suites: ReadonlyMap<string, ProbeSuiteManifest>) => T,
  onRunLoaded?: (loaded: number, total: number) => void,
): T[]
export function loadStoredRuns<T>(
  contentDir: string,
  catalog: readonly string[],
  project?: (run: LoadedRun, reread: () => RunTraceFacts, suites: ReadonlyMap<string, ProbeSuiteManifest>) => T,
  onRunLoaded?: (loaded: number, total: number) => void,
): Array<LoadedRun | T> {
  const suites = new Map<string, ProbeSuiteManifest>()
  const suitesDir = join(contentDir, "suites")
  if (existsSync(suitesDir)) {
    for (const file of readdirSync(suitesDir)
      .filter((name) => name.endsWith(".json"))
      .sort()) {
      const path = join(suitesDir, file)
      const manifest = parseSuiteManifest(path, readFileSync(path, "utf8"))
      if (file !== `${manifest.probeHash}.json`) {
        throw new Error(`${path}: suite filename does not match ${manifest.probeHash}`)
      }
      suites.set(manifest.probeHash, manifest)
    }
  }
  const runPaths: string[] = []
  for (const dir of [RUN_DIRS.term, RUN_DIRS.mux, RUN_DIRS.lib]) {
    const path = join(contentDir, dir)
    if (!existsSync(path)) throw new Error(`${path}: missing required probe directory`)
    for (const file of readdirSync(path)
      .filter((name) => name.endsWith(".json") && name !== "unified.json")
      .sort()) {
      runPaths.push(join(path, file))
    }
  }
  const runs: Array<LoadedRun | T> = []
  let rereads = 0
  const beforeReread = () => {
    if (rereads++ % REREADS_PER_COLLECTION === 0) collectGarbage()
  }
  for (const runPath of runPaths) {
    const run = parseRun(runPath, readStoredRunText(runPath, contentDir), catalog, suites)
    runs.push(
      project ? project(run, storedRunReader(runPath, contentDir, run.runId, run.sha256, beforeReread), suites) : run,
    )
    onRunLoaded?.(runs.length, runPaths.length)
    if (runs.length % RUNS_PER_COLLECTION === 0) collectGarbage()
  }
  // A projecting load holds only the compact facts its project returns, so a collection at this boundary reclaims
  // the last batch's parsed runs before the caller projects, verifies and renders on top of them. #34946: collecting
  // after EVERY projected run bought no peak (the projection phase is not this process's high-water) and cost 24-33%
  // of the load, so the projected and raw-retaining reads now share the one cadence above and this single boundary.
  if (project) collectGarbage()
  return runs
}

export interface MeasuredIdentity {
  rule: string
  da1?: string
  xtversion?: string
  receipt?: { cfBundleShortVersionString: string }
  executable?: { version: string; sha256: string }
}

type ReceiptRefusalCode =
  | "windows-hosted-receipt-required"
  | "ownership-citation-invalid"
  | "ownership-receipt-missing"
  | "ownership-receipt-digest-mismatch"
  | "ownership-receipt-kind-mismatch"
  | "ownership-receipt-invalid"
  | "ownership-receipt-target-mismatch"
  | "ownership-receipt-app-launch-mismatch"
  | "ownership-receipt-run-required"

export type PlacementRefusalCode =
  | ReceiptRefusalCode
  | "identity-disputed"
  | "runtime-identity-unverified"
  | "identity-no-profile"
  | "identity-replies-mismatch"
  | "native-provenance-missing"
  | "native-provenance-dirty"
  | "outer-app-proof-missing"
  | "outer-app-identity-mismatch"
  | "mux-attachment-missing"
  | "mux-attachment-invalid"

/** Name expected receipt and identity refusals in authoring diagnostics. */
class ReceiptRefusal extends Error {
  constructor(
    readonly code: PlacementRefusalCode,
    readonly detail: string,
    cause?: unknown,
  ) {
    super(detail, { cause })
  }
}

function isLinux(os: string | null | undefined): boolean {
  return (os ?? "").toLowerCase().startsWith("linux")
}

function isDarwin(os: string | null | undefined): boolean {
  const name = (os ?? "").toLowerCase()
  return name.startsWith("mac") || name.startsWith("darwin")
}

function xtversionVersionEquals(payload: string, declared: string): boolean {
  const paren = /^(?:[A-Za-z][\w.+-]*)\(([^)]+)\)$/.exec(payload)
  if (paren) return paren[1] === declared
  return payload === declared || payload.endsWith(` ${declared}`) || payload.endsWith(`/${declared}`)
}

type PlacementIdentityRule = TerminalIdentityRule & {
  identitySource?: "hosted-darwin"
  /**
   * The mux reports no release version itself, so placement takes it from the mux executable the run's verified
   * attachment receipt names: that executable's own --version, with its sha256 (#38759).
   */
  versionSource?: "mux-executable"
}

/** A mux whose release version comes from its attached executable (#38759); its protocol rule must exist. */
function muxExecutableVersionRule(id: string): PlacementIdentityRule {
  const rule = TERMINAL_IDENTITY_RULES[id]
  if (rule === undefined) throw new Error(`No terminal identity rule for mux ${id}`)
  return { ...rule, versionSource: "mux-executable" }
}

const PLACEMENT_IDENTITY_RULES: Record<string, PlacementIdentityRule> = {
  ...TERMINAL_IDENTITY_RULES,
  alacritty: {
    terminal: "alacritty",
    da1Pattern: /\?6c/,
    forbidXtversion: true,
  },
  "windows-terminal": {
    terminal: "windows-terminal",
    da1Pattern: /\?61;/,
    forbidXtversion: true,
  },
  // Measured on windows-latest (runs 46249710744 & 46253627184, #39390): classic Windows Console Host
  // answers DA1 "\e[?61;1;6;7;21;22;23;24;28;32;42c" and no DCS >| XTVERSION.
  conhost: {
    terminal: "conhost",
    da1Pattern: /\?61;/,
    forbidXtversion: true,
  },
  // Measured on windows-latest (run 46253627184, #39390): Git for Windows mintty runs Win32 children
  // under ConPTY (DA1 "\e[?61;6;7;21;22;23;24;28;32;42c") and answers XTVERSION "mintty 3.8.3".
  mintty: {
    terminal: "mintty",
    da1Pattern: /\?61;/,
    xtversionPattern: /^mintty\s+v?(?<version>\d+(?:\.\d+){1,3}(?:[-+][a-zA-Z0-9.-]+)?)$/i,
    requireXtversion: true,
  },
  // herdr answers XTVERSION "libghostty" and Zellij "Zellij(4600)": neither names a release (#38759).
  herdr: muxExecutableVersionRule("herdr"),
  zellij: muxExecutableVersionRule("zellij"),
  cmux: { terminal: "cmux", identitySource: "hosted-darwin" },
  cursor: { terminal: "cursor", identitySource: "hosted-darwin" },
  "com.microsoft.VSCode": { terminal: "com.microsoft.VSCode", identitySource: "hosted-darwin" },
}

function identityMatch(run: LoadedRun): MeasuredIdentity | null {
  if (run.subject.kind === "lib") {
    const receipt = run.runtimeIdentity
    if (!receipt || receipt.engineVersion !== run.subject.version) return null
    if (!(receipt.kind === "native" || receipt.integrity.kind === "registry" || receipt.integrity.cleanTree)) {
      return null
    }
    const versionReply = run.schemaVersion !== 1 ? deriveIdentity(run.rawReplies).xtversionPayload : undefined
    return versionReply ? { rule: "runtime-identity", xtversion: versionReply } : { rule: "runtime-identity" }
  }
  return protocolIdentityMatch({
    subject: run.subject,
    rawReplies: run.rawReplies,
    provenance: run.provenance,
    appLaunch: run.origin.appLaunch,
    ...(PLACEMENT_IDENTITY_RULES[run.subject.id]?.versionSource === "mux-executable" && {
      muxExecutable: muxAttachmentExecutable(run),
    }),
    results: Object.fromEntries(
      run.schemaVersion === 3 || run.schemaVersion === 4
        ? (run.results ?? []).map((result) => [result.featureId, result.status === "supported"])
        : run.observations.map((o) => [o.featureId, o.outcome === "supported"]),
    ),
  })
}

/** An identity preflight has no suite observations or fabricated LoadedRun. */
type ProtocolIdentitySubject = Pick<LoadedRun, "subject" | "rawReplies" | "provenance"> & {
  appLaunch?: LoadedRun["origin"]["appLaunch"]
  results?: Record<string, boolean>
  /** The mux executable the attachment receipt names, read only for a rule whose versionSource is the mux executable. */
  muxExecutable?: { version: string; sha256: string }
}

/**
 * The mux executable named by the run's attachment receipt (#38759). The same receipt's custody chain is verified in
 * provenanceDecision; here it supplies only the version a self-unversioned mux cannot report.
 */
function muxAttachmentExecutable(run: LoadedRun): { version: string; sha256: string } | undefined {
  const source = run.rawReplies["collector.terminalOwnership"]
  if (source === undefined) return undefined
  try {
    const ownership = parseJsonStrict("collector.terminalOwnership", source)
    if (!isRecord(ownership) || ownership.muxAttachment === undefined) return undefined
    const { version, sha256 } = parseMuxAttachmentProof(ownership.muxAttachment).executable
    return { version, sha256 }
  } catch (cause) {
    // Malformed retained input is a named placement refusal, never an empty identity.
    if (!(cause instanceof Error)) throw cause
    throw new ReceiptRefusal("mux-attachment-invalid", cause.message, cause)
  }
}

/**
 * Hosted Windows terminals that run Win32 children under ConPTY (DA1 `?61;`) while passing through
 * their own XTVERSION reply (WezTerm #39399; mintty #39390, run 46253627184). Placement requires
 * ConPTY DA1, matching XTVERSION, AND the measured win32 launch receipt for the exact executable
 * and source artifact kind.
 */
function windowsXtversionIdentityMatch(
  run: ProtocolIdentitySubject,
  rule: PlacementIdentityRule,
  expectedArtifactKind: "portable-zip" | "preinstalled-exe",
  expectedExecutable: "wezterm-gui.exe" | "mintty.exe",
): MeasuredIdentity | null {
  const identity = deriveIdentity(run.rawReplies)
  if (typeof identity.da1 !== "string" || !/\?61;/.test(identity.da1)) return null
  const versionReply = identity.xtversionPayload
  if (
    !versionReply ||
    (rule.xtversionPattern && !rule.xtversionPattern.test(versionReply)) ||
    !xtversionVersionEquals(versionReply, run.subject.version)
  ) {
    return null
  }
  const receipt = run.appLaunch
  if (
    run.subject.version === "unknown" ||
    !receipt ||
    receipt.platform !== "win32" ||
    receipt.productVersion !== run.subject.version ||
    receipt.sourceArtifact.kind !== expectedArtifactKind ||
    windowsCommBase(receipt.executablePath) !== expectedExecutable
  ) {
    return null
  }
  return {
    rule: run.subject.id,
    da1: identity.da1,
    xtversion: versionReply,
    executable: { version: receipt.productVersion, sha256: receipt.executableSha256 },
  }
}

/**
 * Hosted Windows terminals that answer no XTVERSION (Windows Terminal, Alacritty, classic conhost).
 * Identity requires the ConPTY/console DA1, no XTVERSION reply, and the measured win32 launch receipt.
 */
function windowsForbidXtversionIdentityMatch(
  run: ProtocolIdentitySubject,
  da1: string,
  xtversionPayload: string | undefined,
): MeasuredIdentity | null {
  if (xtversionPayload) return null
  const receipt = run.appLaunch
  if (
    run.subject.version === "unknown" ||
    !receipt ||
    receipt.platform !== "win32" ||
    receipt.productVersion !== run.subject.version
  ) {
    return null
  }
  if (run.subject.id === "windows-terminal") {
    if (
      receipt.sourceArtifact.kind !== "portable-zip" ||
      windowsCommBase(receipt.executablePath) !== "windowsterminal.exe"
    ) {
      return null
    }
  } else if (run.subject.id === "conhost") {
    if (
      receipt.sourceArtifact.kind !== "preinstalled-exe" ||
      windowsCommBase(receipt.executablePath) !== "conhost.exe"
    ) {
      return null
    }
  } else if (
    receipt.sourceArtifact.kind !== "portable-exe" ||
    windowsCommBase(receipt.executablePath) !== "alacritty.exe" ||
    !receipt.mesaRenderer
  ) {
    return null
  }
  return {
    rule: run.subject.id,
    da1,
    executable: { version: receipt.productVersion, sha256: receipt.executableSha256 },
  }
}

function protocolIdentityMatch(run: ProtocolIdentitySubject): MeasuredIdentity | null {
  const rule = PLACEMENT_IDENTITY_RULES[run.subject.id]
  if (!rule) return null
  if (run.subject.kind !== (rule.subjectKind ?? "term")) return null
  const os = (run.subject.os ?? "").toLowerCase()
  if (run.subject.id === "wezterm" && os.startsWith("win")) {
    return windowsXtversionIdentityMatch(run, rule, "portable-zip", "wezterm-gui.exe")
  }
  if (run.subject.id === "mintty") {
    return os.startsWith("win") ? windowsXtversionIdentityMatch(run, rule, "preinstalled-exe", "mintty.exe") : null
  }
  const verification = TERMINAL_IDENTITY_RULES[run.subject.id]
    ? verifyTerminalIdentity(run.subject.id, run.rawReplies, run.results)
    : { ok: true, checked: true }
  if (!verification.checked || !verification.ok) return null
  const identity = deriveIdentity(run.rawReplies)
  if (typeof identity.da1 !== "string" || identity.da1.length === 0) return null
  // On Windows, ?61; is conhost's own reply (Alacritty runs its child inside a ConPTY session),
  // so DA1 identifies nothing there and identity rests on the measured launch receipt.
  const da1Pattern = run.subject.id === "alacritty" && os.startsWith("win") ? /\?61;/ : rule.da1Pattern
  if (da1Pattern && !da1Pattern.test(identity.da1)) return null
  if (rule.identitySource === "hosted-darwin") {
    const launch = run.appLaunch
    if (
      !isDarwin(os) ||
      !launch ||
      launch.platform === "win32" ||
      run.subject.version === "unknown" ||
      launch.cfBundleShortVersionString !== run.subject.version
    ) {
      return null
    }
    // The engine reply cannot identify its enclosing app. This provisional version match still
    // needs the cited measured launch and GUI app binding in preflightOwnershipReceipt.
    return {
      rule: run.subject.id,
      da1: identity.da1,
      receipt: { cfBundleShortVersionString: launch.cfBundleShortVersionString },
    }
  }
  if (rule.da2VersionEncoding === "screen") {
    const measured = resolveMeasuredAppVersion(run.subject.id, "", run.rawReplies)
    return measured === run.subject.version ? { rule: run.subject.id, da1: identity.da1 } : null
  }
  if (rule.forbidXtversion) {
    // Windows Terminal, Alacritty, and conhost on Windows do not report XTVERSION.
    if (
      (run.subject.id === "windows-terminal" || run.subject.id === "alacritty" || run.subject.id === "conhost") &&
      os.startsWith("win")
    ) {
      return windowsForbidXtversionIdentityMatch(run, identity.da1, identity.xtversionPayload)
    }
    // Linux: a terminal that answers no XTVERSION (alacritty) is attested by the APPARATUS, not by
    // itself. The container launcher runs the launched binary's own --version and exits on a
    // disagreement, and records the executable's path and sha256; parseRunProvenance carries that
    // receipt here as `provenance` (@cto 2026-10-07, 31d5bdd0 option b). `?6c` alone is too weak to
    // identify — VT102 is a whole class — so the executable version CONFIRMS what DA1 only bounds.
    if (isLinux(run.subject.os)) {
      const provenance = run.provenance
      if (run.subject.version === "unknown" || !provenance || !provenance.runtime.cleanTree) return null
      const { version, sha256 } = provenance.executable
      if (!/^[a-f0-9]{64}$/.test(sha256)) return null
      const tokens = measuredVersionTokens(version)
      if (tokens.length !== 1 || tokens[0] !== run.subject.version) return null
      return { rule: run.subject.id, da1: identity.da1, executable: { version, sha256 } }
    }
    // macOS: unchanged. The launched bundle's CFBundleShortVersionString must equal the declared version.
    if (os.startsWith("mac") || os.startsWith("darwin")) {
      const receipt = run.appLaunch
      if (
        !receipt ||
        receipt.platform === "win32" ||
        run.subject.version === "unknown" ||
        receipt.cfBundleShortVersionString !== run.subject.version
      ) {
        return null
      }
      return {
        rule: run.subject.id,
        da1: identity.da1,
        receipt: { cfBundleShortVersionString: receipt.cfBundleShortVersionString },
      }
    }
    // Any other OS has no apparatus we trust: refused, with no fallback to either branch.
    return null
  }
  if (rule.versionSource === "mux-executable") {
    // herdr answers XTVERSION "libghostty" and Zellij "Zellij(4600)": neither names a release, so the version is the
    // attachment receipt's executable, as Alacritty's Linux identity rests on its launched executable (#38759).
    const executable = run.muxExecutable
    if (
      !executable ||
      run.subject.version === "unknown" ||
      executable.version !== run.subject.version ||
      !/^[a-f0-9]{64}$/.test(executable.sha256)
    ) {
      return null
    }
    return { rule: run.subject.id, da1: identity.da1, executable }
  }
  const versionReply = identity.xtversionPayload
  if (!versionReply || !xtversionVersionEquals(versionReply, run.subject.version)) return null
  return { rule: run.subject.id, da1: identity.da1, xtversion: versionReply }
}

/** Collection requires measured identity; editorial decisions supply no identity evidence. */
function identityDecision(run: LoadedRun, identity: MeasuredIdentity | null): PlacementRefusalCode | null {
  if (run.identity === "disputed") return "identity-disputed"
  if (run.subject.kind === "lib") return identity ? null : "runtime-identity-unverified"
  if (!PLACEMENT_IDENTITY_RULES[run.subject.id]) return "identity-no-profile"
  return identity ? null : "identity-replies-mismatch"
}

/**
 * The identity subcheck of placement, exposed alone (#34617, @cto 34617-current-rule-contract-go-1347): this
 * build's identity rule run against a run's retained evidence. A match is not historical admission:
 * provenance, custody, completion and artifacts keep their own owners. Pure; no file is read here.
 */
export function currentIdentityRuleCheck(
  run: LoadedRun,
): { matched: MeasuredIdentity } | { refused: PlacementRefusalCode } {
  const identity = identityMatch(run)
  const refused = identityDecision(run, identity)
  if (refused !== null) return { refused }
  if (identity === null) throw new Error(`run ${run.runId}: identity rule passed without a measured identity`)
  return { matched: identity }
}

/** The source files whose bytes decide `currentIdentityRuleCheck`, in a fixed order (#34617 amendment 1). */
export const IDENTITY_RULE_SOURCES = [
  "admin/corpus-placement.ts",
  "terminfo.dev/src/identity-guard.ts",
  "run-parser/src/index.ts",
  "terminfo.dev/src/windows-process-ancestry.ts",
] as const

let identityRuleRevisionMemo: string | undefined

/**
 * A stable 12-hex fingerprint of the identity rule's source closure under `packagesDir`. It names which rule
 * bytes a build ran, not the build's source commit, and it is no security receipt. Each file is framed by its
 * package-relative path and byte length so a move or a split changes it.
 */
export function identityRuleSourceRevision(packagesDir: string): string {
  const hash = createHash("sha256")
  for (const relative of IDENTITY_RULE_SOURCES) {
    const bytes = readFileSync(join(packagesDir, relative))
    hash.update(`${relative}\0${bytes.length}\0`)
    hash.update(bytes)
  }
  return hash.digest("hex").slice(0, 12)
}

/** This build's identity-rule revision, computed once per process from the packages this module ships in. */
export function identityRuleRevision(): string {
  identityRuleRevisionMemo ??= identityRuleSourceRevision(join(dirname(fileURLToPath(import.meta.url)), ".."))
  return identityRuleRevisionMemo
}

/** Historical custody joins retained bytes only; it never inspects today's processes or files. */
function muxFixtureMatches(run: LoadedRun, attachment: ReturnType<typeof parseMuxAttachmentProof>): boolean {
  // Darwin joins against its own owner launch record (§D4.6); Linux against the clipboard fixture.
  // An arm with no join fails closed.
  if (attachment.platform === "darwin") {
    // The app run measures the owner launch record (app.ts writes it into that run's rawReplies);
    // the mux run is the row being placed, so it reads the app's reply, as Linux reads
    // collector.preflightIdentity (@cto 72e4b60b).
    if (!run.outerApp) {
      throw new ReceiptRefusal(
        "mux-attachment-invalid",
        `Darwin mux run ${run.runId} cites owner launch receipt ${attachment.receiptSha256} but names no outer app run`,
      )
    }
    if (!isDarwin(run.subject.os) || !isDarwin(run.outerApp.subject.os)) {
      throw new ReceiptRefusal(
        "mux-attachment-invalid",
        `Darwin mux run ${run.runId} cites a darwin owner launch receipt but reports os ${run.subject.os ?? "unknown"} and outer os ${run.outerApp.subject.os ?? "unknown"}`,
      )
    }
    const source = run.outerApp.rawReplies["collector.outerLaunch"]
    if (source === undefined) {
      throw new ReceiptRefusal(
        "mux-attachment-invalid",
        `Darwin mux run ${run.runId} cites owner launch receipt ${attachment.receiptSha256} but has no collector.outerLaunch reply`,
      )
    }
    const ownerExecutablePath = attachment.chain.at(-1)?.executablePath
    if (ownerExecutablePath === undefined) {
      throw new ReceiptRefusal("mux-attachment-invalid", `Darwin mux run ${run.runId} has no outer terminal hop`)
    }
    const mismatch = outerLaunchMismatch(source, attachment, ownerExecutablePath)
    if (mismatch !== null) {
      throw new ReceiptRefusal("mux-attachment-invalid", `Darwin mux receipt refused: ${mismatch}`)
    }
    return true
  }
  if (attachment.platform !== "linux") return false
  const fixtureSource = run.rawReplies["collector.clipboardFixture"]
  const preflightSource = run.outerApp?.rawReplies["collector.preflightIdentity"]
  if (!fixtureSource || !preflightSource || !run.outerApp?.provenance) return false
  try {
    const fixture = parseJsonStrict("mux clipboard fixture", fixtureSource)
    const preflight = parseJsonStrict("mux outer preflight", preflightSource)
    if (!isRecord(fixture) || typeof fixture.receiptSource !== "string" || !isRecord(preflight)) return false
    const receiptSha256 = createHash("sha256").update(fixture.receiptSource, "utf8").digest("hex")
    if (receiptSha256 !== fixture.receiptSha256 || receiptSha256 !== attachment.receiptSha256) return false
    if (!isDeepStrictEqual(fixture.muxAttachmentProof, attachment)) {
      return false
    }
    const receipt = parseLinuxClipboardReceipt(parseJsonStrict("mux clipboard receipt", fixture.receiptSource))
    const target = receipt.target
    if (!target || target.kind !== "mux") return false
    return (
      receipt.runId === attachment.launchRunId &&
      target.mux === attachment.mux &&
      target.bootId === attachment.bootId &&
      isDeepStrictEqual(target.preflightCollector, attachment.preflightCollector) &&
      isDeepStrictEqual(target.outerShell, attachment.outerShell) &&
      isDeepStrictEqual(target.outerTerminal, attachment.outerTerminal) &&
      isDeepStrictEqual(target.collector, {
        pid: attachment.collector.pid,
        startTicks: attachment.collector.startTicks,
      }) &&
      isDeepStrictEqual(target.executable, attachment.executable) &&
      isDeepStrictEqual(target.config, attachment.config) &&
      target.socketPath === attachment.socketPath &&
      target.session === attachment.session &&
      isDeepStrictEqual(preflight, { ...attachment.preflightCollector, launchRunId: attachment.launchRunId }) &&
      attachment.chain.at(-1)?.executablePath === run.outerApp.provenance.executable.path &&
      receipt.config === run.outerApp.provenance.fixture.config &&
      run.outerApp.subject.config === receipt.config &&
      run.subject.permissions === (receipt.profile === "default" ? null : receipt.permissions)
    )
  } catch (cause) {
    // Malformed retained input is a named placement refusal, never an empty/default proof.
    if (!(cause instanceof Error)) throw cause
    throw new ReceiptRefusal("mux-attachment-invalid", cause.message, cause)
  }
}

/** All subject kinds pass through this one provenance decision. */
function provenanceDecision(run: LoadedRun): PlacementRefusalCode | null {
  if (run.provenance && !run.provenance.runtime.cleanTree) return "native-provenance-dirty"
  switch (run.subject.kind) {
    case "lib":
      return null
    case "term":
      return isLinux(run.subject.os) && !run.provenance ? "native-provenance-missing" : null
    case "mux": {
      const outer = run.outerApp
      if (!outer) return "outer-app-proof-missing"
      if (!protocolIdentityMatch(outer)) return "outer-app-identity-mismatch"
      if (outer.provenance && !outer.provenance.runtime.cleanTree) return "native-provenance-dirty"
      if (isLinux(outer.subject.os) && !outer.provenance) return "native-provenance-missing"
      const ownershipSource = run.rawReplies["collector.terminalOwnership"]
      if (ownershipSource === undefined) return "mux-attachment-missing"
      let ownership: unknown
      try {
        ownership = parseJsonStrict("collector.terminalOwnership", ownershipSource)
      } catch (cause) {
        if (!(cause instanceof Error)) throw cause
        throw new ReceiptRefusal("mux-attachment-invalid", cause.message, cause)
      }
      if (!isRecord(ownership)) return "mux-attachment-invalid"
      if (ownership.muxAttachment === undefined) return "mux-attachment-missing"
      let attachment: ReturnType<typeof parseMuxAttachmentProof>
      try {
        attachment = parseMuxAttachmentProof(ownership.muxAttachment)
      } catch (cause) {
        if (!(cause instanceof Error) || !cause.message.startsWith("Disposable ownership receipt (mux attachment")) {
          throw cause
        }
        return "mux-attachment-invalid"
      }
      if (
        attachment.captureRunId !== run.runId ||
        attachment.mux !== run.subject.id ||
        attachment.mux !== run.subject.mux ||
        !muxAttachmentConfigMatches(attachment, run.subject.config) ||
        !muxAttachmentVersionMatches(attachment, run.subject.version) ||
        !muxFixtureMatches(run, attachment)
      ) {
        return "mux-attachment-invalid"
      }
      return null
    }
    default: {
      const unhandled: never = run.subject.kind
      return unhandled
    }
  }
}

const SAFE_COMPONENT = /^[a-zA-Z0-9._-]+$/

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

/** The one path and byte form of a committed suite manifest: placement and placeSuiteManifest both write this. */
function suiteManifestFile(manifest: ProbeSuiteManifest, contentDir: string): { path: string; bytes: Buffer } {
  return {
    path: join(contentDir, "suites", `${manifest.probeHash}.json`),
    bytes: Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, "utf8"),
  }
}

/**
 * Write this tree's suite manifest into content/suites through placement's own writer (33109, @cto 0e10dc13,
 * d05d6b32, 70719828). A suite's manifest is a pure function of the tree that defines it, and placement writes it in
 * the change that places that suite's first run; there is no standalone step, and a tree that has placed no run needs
 * no file because readers derive the live suite. Identical existing bytes are a no-op ("existing"); different bytes
 * under the same suite id refuse.
 */
export async function placeSuiteManifest(
  contentDir: string = CONTENT_DIR,
  root: string = ROOT,
): Promise<{ suiteId: string; path: string; outcome: "created" | "existing" }> {
  const snapshot = probeSuiteSnapshot(root)
  const file = suiteManifestFile(await derivedSuiteManifest(snapshot, root), contentDir)
  await verifySuiteManifest(file.path, snapshot, file.bytes.toString("utf8"), root)
  const outcome = placeExclusive(file.path, file.bytes, "collection suite manifest")
  return { suiteId: snapshot.probeHash, path: file.path, outcome }
}

/** #34885: rows the run refused to capture are not measurements, whatever the record claims. */
const REFUSED_CAPTURE_REASON_LIMIT = 200

/**
 * A record carrying rows the run refused to capture is an incomplete reading and must not be placed.
 * On 2026-11-18 the wezterm/macos context of run 44267909484 carried 71 such rows and 162 screenshots
 * against 1,481-2,319 for every other context in the run; its declared selection covered what the site
 * counts as the suite, so the refusal cannot be inferred from coverage, and it was placed as a complete
 * reading, took the primary from a complete run, and reopened 83 decided cells until withdrawn.
 *
 * A row that one of our own tests stopped is not such a row (#44175, @cto 01a8a66d): a terminal that ignores
 * OSC 110 keeps the test colour, so the picture tests behind it stop by name (`refuseLaterCaptures`).
 */
export function refusedCaptureRows(loaded: LoadedRun): string | null {
  const results = loaded.results ?? []
  const refused = results.filter(
    (result) => result.harnessOutcome === "capture-refused" && !stoppedByOwnTest(loaded.rawReplies, result.featureId),
  )
  if (refused.length === 0) return null
  const [first] = refused
  const reason = (first?.reason ?? "no reason recorded")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, REFUSED_CAPTURE_REASON_LIMIT)
  return (
    `${refused.length} of ${results.length} rows refused capture geometry ` +
    `(first ${first?.featureId ?? "unknown"}: ${reason})`
  )
}

/**
 * Whether the row had a good calibration and still read a refusal: only a named later stop leaves both. A failed
 * calibration stores "refused", and a picture that failed by itself leaves no refusal in the row's call log.
 */
function stoppedByOwnTest(rawReplies: Record<string, string>, featureId: string): boolean {
  const binding = rawReplies[featureId + CAPTURE_BINDING_SUFFIX]
  const callLog = rawReplies[`${featureId}.callLog`]
  if (binding === undefined || callLog === undefined) return false
  if (parseCaptureBinding(parseJsonStrict(`${featureId} capture binding`, binding)).outcome !== "installed")
    return false
  const log = parseJsonStrict(`${featureId} call log`, callLog) as { root?: { entries?: Array<[string, unknown]> } }
  const refusal = log.root?.entries?.find(([key]) => key === "captureGeometryRefusal")?.[1]
  return typeof refusal === "string" && refusal !== ""
}

/** A collected run that passed every factual check and is ready to write; nothing is written yet. */
export interface PreparedRun {
  source: string
  contentDir: string
  loaded: LoadedRun
  text: string
  destination: string
  manifestFile: { path: string; bytes: Buffer }
  artifacts: Array<{ destination: string; bytes: Buffer }>
}

/**
 * The largest run file placement writes (#39385). GitHub refuses any pushed file over 100 MiB, and before this check
 * a 103 MiB tmux run passed place and the dry run and failed only at the component push. The margin
 * leaves room for the corpus copy to match the source byte for byte.
 */
export const RUN_FILE_MAX_BYTES = 95 * 1024 * 1024

/** Refuse a run file the corpus could not push, naming the file and its size. */
export function assertRunFitsPush(source: string, byteLength: number): void {
  if (byteLength <= RUN_FILE_MAX_BYTES) return
  const mib = (n: number) => (n / 1024 / 1024).toFixed(2)
  throw new Error(
    `${source}: run file is ${byteLength} bytes (${mib(byteLength)} MiB), over placement's ${mib(RUN_FILE_MAX_BYTES)} MiB ` +
      `limit (GitHub refuses pushed files over 100 MiB); shrink the run before placing it (#39385)`,
  )
}

/** What a placement wrote, absolute paths: the run, the suite manifest and every cited artifact. */
export interface WrittenRun {
  destination: string
  paths: string[]
}

/**
 * Every factual check placement makes, with nothing written: the caller may refuse on its own grounds (#37245's
 * downgrade check, packages/admin/placement-checks.ts) between this and writePreparedRun. Production places through
 * placement-checks.ts#placeCheckedRun only; the unchecked one-call writer was retired with its last caller (#37256).
 */
export async function prepareCollectedRun(
  source: string,
  trustedSuite: ProbeSuiteManifest,
  contentDir: string = CONTENT_DIR,
): Promise<PreparedRun> {
  const bytes = readFileSync(source)
  const text = decodeExactUtf8(bytes, source)
  const parsed: unknown = parseJsonStrict(source, text)
  if (!isRecord(parsed) || parsed.schemaVersion !== 4) {
    throw new Error(`${source}: collection placement requires a current schema-4 record`)
  }
  const manifestFile = suiteManifestFile(trustedSuite, contentDir)
  const manifest = await verifySuiteManifest(
    `${source}: trusted collection suite`,
    probeSuiteSnapshot(ROOT),
    manifestFile.bytes.toString("utf8"),
  )
  if (parsed.probeHash !== manifest.probeHash) {
    throw new Error(
      `${source}: collected suite ${String(parsed.probeHash)} differs from trusted suite ${manifest.probeHash}`,
    )
  }
  const loaded = parseRun(
    source,
    text,
    Object.keys(loadFeatures(contentDir)),
    new Map([[manifest.probeHash, manifest]]),
  )
  const refusedCapture = refusedCaptureRows(loaded)
  if (refusedCapture !== null) {
    throw new Error(`${source}: ${refusedCapture}; fix the capture and collect the run again`)
  }
  const { kind, id, version } = loaded.subject
  const os = loaded.subject.os ?? "unknown"
  if (
    kind === "term" &&
    id === "xterm" &&
    loaded.nonDefaultSetting?.setting === "configureFlag" &&
    loaded.nonDefaultSetting.value === "--enable-trace"
  ) {
    throw new Error(
      `${source}: xterm --enable-trace run is a control-only build and can never be placed as xterm's result`,
    )
  }
  if (kind === "term" && id === "alacritty" && os === "linux" && !loaded.subject.mux) {
    // A roundtrip query grade means the independent clipboard already witnessed the write.
    // It is therefore a second measurement of the same read, unlike a write-stage failure.
    const read = loaded.results?.find(({ featureId }) => featureId === "extensions.osc52-read")
    const roundtrip = loaded.results?.find(({ featureId }) => featureId === "extensions.osc52-clipboard")
    if (
      read?.assertionType === "query_reply" &&
      roundtrip?.assertionType === "query_reply" &&
      ((read.status === "unsupported" && roundtrip.status === "supported") ||
        (read.status === "supported" && roundtrip.status === "unsupported"))
    ) {
      throw new Error(
        `${source}: OSC 52 read results disagree: ${read.featureId} is ${read.status}; ` +
          `${roundtrip.featureId} is ${roundtrip.status}. Collect both probes again in one run.`,
      )
    }
  }
  for (const [label, value] of Object.entries({ id, version, os, runId: loaded.runId })) {
    if (!SAFE_COMPONENT.test(value)) throw new Error(`${source}: unsafe collected ${label}: ${value}`)
  }
  const identityCheck = currentIdentityRuleCheck(loaded)
  const refusal = ("refused" in identityCheck ? identityCheck.refused : null) ?? provenanceDecision(loaded)
  if (refusal !== null) throw new Error(`${source}: ${refusal}`)
  preflightOwnershipReceipt(
    source,
    loaded.rawReplies["collector.disposableOwnership"],
    loaded.runId,
    { kind, id, os },
    loaded,
    join(dirname(source), RECEIPT_BESIDE_RUN),
  )
  preflightLinuxCompletionReceipt(source, loaded)
  const artifacts = preflightArtifacts(source, citedArtifacts(loaded), contentDir)
  const destination = join(contentDir, RUN_DIRS[kind], `${id}-${version}-${os}-${loaded.runId}.json`)
  preflightDestination(manifestFile.path, manifestFile.bytes, "collection suite manifest")
  // Large raw replies become text snapshots; the size backstop judges what is actually stored (#39385).
  const stored = externalizeRawReplies(source, text)
  for (const { sha256, bytes: literal } of stored.artifacts) {
    const artifact = join(contentDir, RAW_REPLY_DIR, `${sha256}.txt`)
    preflightDestination(artifact, literal, "raw-reply text snapshot")
    artifacts.push({ destination: artifact, bytes: literal })
  }
  const storedBytes = Buffer.from(stored.text, "utf8")
  assertRunFitsPush(source, storedBytes.byteLength)
  preflightDestination(destination, storedBytes, "collected run")
  return { source, contentDir, loaded, text: stored.text, destination, manifestFile, artifacts }
}

/** Write a prepared run: the suite manifest, every cited artifact, then the run itself. */
export function writePreparedRun(prepared: PreparedRun): WrittenRun {
  const { manifestFile, artifacts, destination, text } = prepared
  placeExclusive(manifestFile.path, manifestFile.bytes, "collection suite manifest")
  for (const artifact of artifacts) placeExclusive(artifact.destination, artifact.bytes, "collected artifact")
  placeRun(destination, text)
  // An artifact whose identical bytes were already on disk is listed too: present is not committed (#37245 case 5).
  return { destination, paths: [manifestFile.path, ...artifacts.map((artifact) => artifact.destination), destination] }
}

/**
 * Place one collected artifact exclusively. Concurrent placement of the same bytes succeeds when
 * the existing bytes are identical: two branches placing the same hash must both compose, so
 * "exists and verifies" is never a conflict. Different bytes at the same name are loud.
 */
function preflightDestination(destination: string, bytes: Uint8Array, what: string): void {
  if (existsSync(destination) && !readFileSync(destination).equals(bytes)) {
    throw new Error(`Refusing to overwrite a different ${what} at ${destination}`)
  }
}

function placeExclusive(destination: string, bytes: Uint8Array, what: string): "created" | "existing" {
  mkdirSync(dirname(destination), { recursive: true })
  let descriptor: number
  try {
    descriptor = openSync(destination, "wx")
  } catch (cause) {
    if (isRecord(cause) && cause.code === "EEXIST") {
      if (readFileSync(destination).equals(bytes)) return "existing"
      throw new Error(`Refusing to overwrite a different ${what} at ${destination}`)
    }
    throw new Error(`Cannot place ${what} at ${destination}`, { cause })
  }
  try {
    writeFileSync(descriptor, bytes)
  } finally {
    closeSync(descriptor)
  }
  return "created"
}

/** Place the collected run document exclusively. */
function placeRun(destination: string, bytes: string): "created" | "existing" {
  return placeExclusive(destination, Buffer.from(bytes, "utf8"), "collected run")
}

const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])

/**
 * A retained artifact's kind decides its file extension and the check its bytes must pass. ONE table
 * and ONE verifier read both lists — never a second copy — so a text snapshot cannot be placed
 * under a PNG's rules, or the other way round. Both are exported because the site verifies the same
 * retained bytes when it reads a projection; it must not grow a second table or a second check.
 */
export const RETAINED_ARTIFACT_KINDS = {
  screenshot: { extension: "png", noun: "Screenshot", png: true, utf8: false },
  "text-snapshot": { extension: "txt", noun: "Text snapshot", png: false, utf8: true },
} as const

export type RetainedArtifactKind = keyof typeof RETAINED_ARTIFACT_KINDS

/**
 * Check retained bytes against the digest their reference cites and the rules their kind names.
 * `where` is the path the bytes came from, so a failure names the artifact rather than a bare digest.
 */
export function verifyRetainedArtifact(kind: RetainedArtifactKind, bytes: Buffer, ref: string, where: string): void {
  const rules = RETAINED_ARTIFACT_KINDS[kind]
  if (!/^sha256:[a-f0-9]{64}$/.test(ref)) {
    throw new Error(`${rules.noun} reference ${ref} at ${where} is not a sha256 digest`)
  }
  const digest = ref.slice("sha256:".length)
  const actual =
    typeof Bun !== "undefined"
      ? new Bun.CryptoHasher("sha256").update(bytes).digest("hex")
      : createHash("sha256").update(bytes).digest("hex")
  if (actual !== digest) throw new Error(`${rules.noun} ${where} hashes to ${actual}, not its cited ${digest}`)
  if (rules.png && !bytes.subarray(0, 8).equals(PNG_SIGNATURE)) {
    throw new Error(`${rules.noun} ${where} is not a PNG`)
  }
  if (rules.utf8) {
    try {
      // The run parser's one exact decoder: it refuses malformed bytes AND bytes that change when
      // decoded (a BOM), so placed text is the bytes that were retained, not a normalised reading.
      decodeExactUtf8(bytes, where)
    } catch {
      throw new Error(`${rules.noun} ${where} is not exact UTF-8`)
    }
  }
}

/**
 * Every artifact a run cites, with the file name it has in a corpus's `artifacts/` directory: its screenshots and its
 * text snapshots, the published set. The ONE walker: placement's preflight and its index check (#37245,
 * placement-checks.ts) both read it. Trace-manifest blobs (.xwd frames) are retained-capture evidence, never
 * published, so they are not cited here (@cto 3aee80d8).
 */
export function citedArtifacts(
  run: Pick<LoadedRun, "screenshotRefs" | "textSnapshotRefs">,
): Array<{ kind: RetainedArtifactKind; ref: string; name: string }> {
  const cite = (kind: RetainedArtifactKind, refs: readonly string[]) =>
    refs.map((ref) => {
      const rules = RETAINED_ARTIFACT_KINDS[kind]
      if (!/^sha256:[a-f0-9]{64}$/.test(ref)) {
        throw new Error(`Run cites ${rules.noun.toLowerCase()} ${ref}, but that is not a sha256 digest`)
      }
      return { kind, ref, name: `${ref.slice("sha256:".length)}.${rules.extension}` }
    })
  return [...cite("screenshot", run.screenshotRefs), ...cite("text-snapshot", run.textSnapshotRefs)]
}

function preflightArtifacts(
  source: string,
  cited: ReturnType<typeof citedArtifacts>,
  contentDir: string = CONTENT_DIR,
): Array<{ destination: string; bytes: Buffer }> {
  const directory = join(dirname(source), "artifacts")
  const artifacts: Array<{ destination: string; bytes: Buffer }> = []
  for (const { kind, ref, name } of cited) {
    const origin = join(directory, name)
    if (!existsSync(origin)) {
      const noun = RETAINED_ARTIFACT_KINDS[kind].noun.toLowerCase()
      throw new Error(`Run cites ${noun} ${ref}, but ${origin} does not exist beside the run`)
    }
    const bytes = readFileSync(origin)
    verifyRetainedArtifact(kind, bytes, ref, origin)
    const destination = join(contentDir, "artifacts", name)
    preflightDestination(destination, bytes, kind)
    artifacts.push({ destination, bytes })
  }
  return artifacts
}

/** The launcher retains this receipt beside the collected run for verification. */
const RECEIPT_BESIDE_RUN = "host-measured.json"

/** Verify a cited ownership receipt and bind its measured target and launch to the run. */
function preflightOwnershipReceipt(
  source: string,
  ownership: string | undefined,
  runId: string,
  target: ReceiptTarget,
  run: LoadedRun | undefined,
  receiptPath: string = join(dirname(source), RECEIPT_BESIDE_RUN),
): { bytes?: Buffer; detail: string } {
  const windowsIdentity = run?.origin.appLaunch?.platform === "win32"
  const hostedDarwinIdentity =
    run?.subject.kind === "term" &&
    isDarwin(run.subject.os) &&
    PLACEMENT_IDENTITY_RULES[run.subject.id]?.identitySource === "hosted-darwin"
  const requireDarwinHostedReceipt = () => {
    throw new ReceiptRefusal(
      "ownership-receipt-missing",
      `Run ${runId}: ${run?.subject.id} identity requires a cited github-hosted-runner ownership receipt`,
    )
  }
  const requireWindowsHostedReceipt = () => {
    throw new ReceiptRefusal(
      "windows-hosted-receipt-required",
      `Run ${runId}: win32 identity requires a cited github-hosted-runner ownership receipt`,
    )
  }
  if (ownership === undefined) {
    if (windowsIdentity) requireWindowsHostedReceipt()
    if (hostedDarwinIdentity) requireDarwinHostedReceipt()
    return { detail: "the run cites no collector.disposableOwnership reply" }
  }
  let citation: unknown
  try {
    citation = JSON.parse(ownership)
  } catch (cause) {
    if (!(cause instanceof SyntaxError)) throw cause
    throw new ReceiptRefusal(
      "ownership-citation-invalid",
      `Run ${runId} has an unparsable collector.disposableOwnership reply: ${source}`,
      cause,
    )
  }
  if (!isRecord(citation)) {
    throw new ReceiptRefusal(
      "ownership-citation-invalid",
      `Run ${runId} has a collector.disposableOwnership reply that is not an object: ${source}`,
    )
  }
  const kind = citation.kind
  if (windowsIdentity && kind !== "github-hosted-runner") requireWindowsHostedReceipt()
  if (hostedDarwinIdentity && kind !== "github-hosted-runner") requireDarwinHostedReceipt()
  if (kind === "shared") {
    return { detail: "collected against a shared terminal: it cites no receipt, so none is placed" }
  }
  const cited = citation.receiptSha256
  if (typeof cited !== "string" || !/^[0-9a-f]{64}$/.test(cited)) {
    throw new ReceiptRefusal(
      "ownership-citation-invalid",
      `Run ${runId} cites disposable ownership kind ${JSON.stringify(kind)} but no sha256 receiptSha256, ` +
        "so the receipt it trusted cannot be re-checked",
    )
  }
  let bytes: Buffer
  try {
    bytes = readFileSync(receiptPath)
  } catch (cause) {
    if (!isRecord(cause) || cause.code !== "ENOENT") throw cause
    throw new ReceiptRefusal(
      "ownership-receipt-missing",
      `Run ${runId} cites ownership receipt ${cited}, but ${receiptPath} does not exist beside the run: ` +
        "the bytes the claim rests on were not handed in",
      cause,
    )
  }
  const actual = createHash("sha256").update(bytes).digest("hex")
  if (actual !== cited) {
    throw new ReceiptRefusal(
      "ownership-receipt-digest-mismatch",
      `Receipt ${receiptPath} hashes to ${actual}, not the ${cited} the run cites`,
    )
  }
  let receipt: ReturnType<typeof parseDisposableReceipt>
  try {
    receipt = parseDisposableReceipt(bytes.toString("utf8"))
  } catch (cause) {
    // This existing strict parser names every expected validation error. Unknown faults stay faults.
    if (!(cause instanceof Error) || !/^Disposable ownership receipt(?: \(| is not JSON)/.test(cause.message)) {
      throw cause
    }
    throw new ReceiptRefusal("ownership-receipt-invalid", cause.message, cause)
  }
  if (receipt.kind !== kind) {
    throw new ReceiptRefusal(
      "ownership-receipt-kind-mismatch",
      `Receipt ${receiptPath} is kind ${JSON.stringify(receipt.kind)} but the run records ${JSON.stringify(kind)}`,
    )
  }
  if (receipt.kind === "github-hosted-runner") {
    const measured = parseJsonStrict(receiptPath, bytes.toString("utf8"))
    if (!isRecord(measured) || !isRecord(measured.runner) || typeof measured.runner.os !== "string") {
      throw new Error(`${receiptPath}: hosted receipt lacks runner.os`)
    }
    if (!Object.hasOwn(HOSTED_IDENTITY_SOURCES, measured.runner.os)) {
      throw new ReceiptRefusal(
        "ownership-receipt-invalid",
        `Receipt ${receiptPath}: runner.os ${JSON.stringify(measured.runner.os)} has no ratified identity source`,
      )
    }
  }
  try {
    bindReceiptToRun(receipt, target, `run ${runId}`)
  } catch (cause) {
    if (!(cause instanceof Error) || !cause.message.startsWith("Disposable ownership receipt (")) throw cause
    throw new ReceiptRefusal("ownership-receipt-target-mismatch", cause.message, cause)
  }
  if (receipt.appLaunch && !run) {
    throw new ReceiptRefusal(
      "ownership-receipt-run-required",
      `Receipt ${receiptPath} carries appLaunch; supply the loaded run to bind its copied identity`,
    )
  }
  if (run && !isDeepStrictEqual(run.origin.appLaunch, receipt.appLaunch)) {
    const launch = run.origin.appLaunch
    const measured = receipt.appLaunch
    const differing =
      launch && measured
        ? Object.keys({ ...launch, ...measured }).find(
            (key) =>
              !isDeepStrictEqual(
                (launch as unknown as Record<string, unknown>)[key],
                (measured as unknown as Record<string, unknown>)[key],
              ),
          )
        : undefined
    throw new ReceiptRefusal(
      "ownership-receipt-app-launch-mismatch",
      `Run ${runId} origin.appLaunch${differing ? `.${differing}` : ""} differs from cited ownership receipt ${receiptPath}`,
    )
  }
  if (hostedDarwinIdentity) {
    // Strict parsing above validated these fields; compare their actual values, not their presence.
    const measured = JSON.parse(bytes.toString("utf8")) as { runner: { os: string } }
    const launch = receipt.appLaunch
    if (!isDarwin(measured.runner.os) || !launch || launch.platform === "win32") {
      throw new ReceiptRefusal(
        "ownership-receipt-target-mismatch",
        `Receipt ${receiptPath}: ${run.subject.id} requires a measured Mac app launch on a Darwin runner; runner OS ${JSON.stringify(measured.runner.os)}`,
      )
    }
    let app: ReturnType<typeof hostedDarwinAppFromExecutablePath>
    try {
      app = hostedDarwinAppFromExecutablePath(launch.executablePath)
    } catch (cause) {
      if (!(cause instanceof Error) || !cause.message.startsWith("Hosted Darwin receipt executable is not one of")) {
        throw cause
      }
      throw new ReceiptRefusal(
        "ownership-receipt-target-mismatch",
        `Receipt ${receiptPath}: executable ${JSON.stringify(launch.executablePath)} does not identify requested app ${run.subject.id}`,
        cause,
      )
    }
    if (app.id !== run.subject.id) {
      throw new ReceiptRefusal(
        "ownership-receipt-target-mismatch",
        `Receipt ${receiptPath}: executable ${JSON.stringify(launch.executablePath)} identifies ${app.id}, not requested app ${run.subject.id}`,
      )
    }
  }
  // A preinstalled Windows binary's version belongs to the runner image, not an archive we fetched,
  // so its receipt must carry runner.imageOS and runner.imageVersion and agree with host-measured.json
  // (#39390, @cto 8abe5a30 condition 1).
  if (receipt.appLaunch?.platform === "win32" && receipt.appLaunch.sourceArtifact.kind === "preinstalled-exe") {
    const measured = parseJsonStrict(receiptPath, bytes.toString("utf8"))
    const runner = isRecord(measured) && isRecord(measured.runner) ? measured.runner : undefined
    const runnerImageOS = typeof runner?.imageOS === "string" ? runner.imageOS : undefined
    const runnerImageVersion = typeof runner?.imageVersion === "string" ? runner.imageVersion : undefined
    if (
      !runnerImageOS ||
      !runnerImageVersion ||
      receipt.appLaunch.sourceArtifact.imageOS !== runnerImageOS ||
      receipt.appLaunch.sourceArtifact.imageVersion !== runnerImageVersion
    ) {
      throw new ReceiptRefusal(
        "ownership-receipt-target-mismatch",
        `Receipt ${receiptPath}: preinstalled-exe sourceArtifact image (${JSON.stringify(receipt.appLaunch.sourceArtifact.imageOS)}/${JSON.stringify(receipt.appLaunch.sourceArtifact.imageVersion)}) does not match runner image (${JSON.stringify(runnerImageOS)}/${JSON.stringify(runnerImageVersion)})`,
      )
    }
  }
  // The measured renderer must be exactly the pinned Mesa3D set: a DLL beyond it is a renderer
  // nobody pinned, and the presence of opengl32.dll alone does not say which one drew the frames.
  const mesaRenderer = receipt.appLaunch?.platform === "win32" ? receipt.appLaunch.mesaRenderer : undefined
  if (mesaRenderer) {
    const names = mesaRenderer.dlls.map((dll) => dll.name.toLowerCase()).sort()
    if (names.join("\n") !== [...WINDOWS_MESA_RENDERER_DLLS].sort().join("\n")) {
      throw new ReceiptRefusal(
        "ownership-receipt-invalid",
        `Receipt ${receiptPath}: appLaunch.mesaRenderer.dlls ${names.join(", ")} is not exactly the Mesa3D set ${WINDOWS_MESA_RENDERER_DLLS.join(", ")}`,
      )
    }
  }
  return { bytes, detail: `${receiptPath} (${actual})` }
}

/** Host composition happens only after a completed Linux attach; bind those bytes to this run. */
function preflightLinuxCompletionReceipt(source: string, run: LoadedRun): void {
  if ((run.subject.kind !== "term" && run.subject.kind !== "mux") || !isLinux(run.subject.os)) return
  const hostPath = join(dirname(source), RECEIPT_BESIDE_RUN)
  let hostReceipt: unknown
  try {
    if (existsSync(hostPath)) hostReceipt = JSON.parse(readFileSync(hostPath, "utf8"))
  } catch (cause) {
    throw new Error(`Cannot read/parse Linux host-measured.json receipt ${hostPath}`, { cause })
  }
  if (
    run.subject.kind === "term" &&
    run.subject.id === "xterm" &&
    isRecord(hostReceipt) &&
    hostReceipt.preset === "trace"
  ) {
    throw new Error(
      `${source}: xterm --enable-trace run is a control-only build and can never be placed as xterm's result`,
    )
  }
  const cure = "; Linux and hosted launcher outputs remain private until Phase 3 provides their corpus route"
  const path = join(dirname(source), "run-receipt.json")
  if (!existsSync(path)) throw new Error(`${run.subject.id}/linux: missing run-receipt.json next to ${source}${cure}`)
  let receipt: unknown
  try {
    receipt = JSON.parse(readFileSync(path, "utf8"))
  } catch (cause) {
    throw new Error(`Cannot read Linux completion receipt ${path}${cure}`, { cause })
  }
  if (
    !isRecord(receipt) ||
    !isRecord(receipt.probeRun) ||
    receipt.probeRun.runId !== run.runId ||
    receipt.probeRun.sha256 !== run.sha256
  ) {
    throw new Error(`Linux completion receipt ${path} does not bind probeRun.runId and sha256 to ${source}${cure}`)
  }
  if (!existsSync(hostPath)) {
    throw new Error(`Linux completion receipt ${path} requires missing host receipt ${hostPath}${cure}`)
  }
  const hostSha256 = createHash("sha256").update(readFileSync(hostPath)).digest("hex")
  if (!isRecord(receipt.receiptInputs) || receipt.receiptInputs.hostSha256 !== hostSha256) {
    throw new Error(`Linux completion receipt ${path} does not bind receiptInputs.hostSha256 to ${hostPath}${cure}`)
  }
  if (run.schemaVersion === 3 || run.schemaVersion === 4) {
    const containerPath = join(dirname(source), "container-receipt.json")
    const capturePath = join(dirname(source), "v3-capture.json")
    let container: unknown
    let capture: Buffer
    try {
      const bytes = readFileSync(containerPath)
      if (createHash("sha256").update(bytes).digest("hex") !== receipt.receiptInputs.containerSha256) {
        throw new Error("container receipt digest differs from completion receipt")
      }
      container = JSON.parse(bytes.toString("utf8"))
      capture = readFileSync(capturePath)
    } catch (cause) {
      throw new Error(
        `Linux completion receipt ${path} cannot resolve original custody inputs ${containerPath} and ${capturePath}${cure}`,
        { cause },
      )
    }
    const captureSha256 = createHash("sha256").update(capture).digest("hex")
    if (
      !isRecord(container) ||
      !isRecord(container.probeRun) ||
      container.probeRun.runId !== run.runId ||
      container.probeRun.sha256 !== captureSha256 ||
      run.rawReplies["collector.httpResponseSha256"] !== captureSha256
    ) {
      throw new Error(
        `Linux completion receipt ${path} does not bind original capture bytes ${capturePath} to the final run${cure}`,
      )
    }
    const originalPath = join(dirname(source), "http-responses", captureSha256)
    try {
      if (!readFileSync(originalPath).equals(capture)) {
        throw new Error("retained HTTP entity differs from original capture")
      }
    } catch (cause) {
      throw new Error(
        `Linux completion receipt ${path} cannot resolve matching retained HTTP bytes ${originalPath}${cure}`,
        { cause },
      )
    }
  }
}
