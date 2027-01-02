/**
 * Thin probe server — TTY I/O only, no bundled probe logic.
 *
 * Usage: npx terminfo.dev serve
 *
 * Starts an HTTP server that accepts probe requests. Run this in each
 * terminal you want to test, then use `terminfo.dev test-all` or
 * curl to run probes remotely.
 *
 * Probe definitions are loaded at daemon startup; restart after changing them.
 *
 * Discovery: writes terminal info + port to ~/.terminfo-dev/daemons/
 * so clients can find all running daemons automatically.
 */

import { createStyle } from "@silvery/ansi"
import { openProbeResponse } from "./probe-stream.ts"
import { createServer, type IncomingMessage, type ServerResponse } from "node:http"
import { existsSync, mkdirSync, writeFileSync, unlinkSync, readdirSync, readFileSync, appendFileSync } from "node:fs"
import { dirname, isAbsolute, join, relative, win32 } from "node:path"
import { homedir } from "node:os"
import { createHash, randomBytes, timingSafeEqual } from "node:crypto"
import { execFileSync } from "node:child_process"
import { fileURLToPath } from "node:url"
import { isDeepStrictEqual } from "node:util"
import { resolveCaptureRunId } from "./run-identity.ts"
import {
  assertCalibratedCaptureGeometry,
  type CaptureCells,
  type ObservationFrame,
  DEFAULT_TIMEOUT_MS,
  queryPixelGeometry,
  type PixelGeometrySource,
  type PixelGeometry,
  type CapturedRunDraft,
  type RunDraft,
  type ProbeSubject,
  initializeRunDraft,
  recordCollectionFailure,
  recordCollectorSelection,
  recordCollectorAttempt,
  ALACRITTY_MACOS_DEBUG_LOG_PROBES,
  EDITOR_LOG_TRACED_PROBES,
  ITERM2_DEBUG_LOG_PROBES,
  WARP_DEBUG_LOG_PROBES,
  CMUX_NOTIFICATION_PROBES,
  TERMINAL_APP_PROMPT_MARK_FEATURES,
  MAC_OSC9_PROGRESS_APPS,
  MAC_OSC440_AUDIO_APPS,
  EDITOR_OSC9_NOTIFICATION_APPS,
  MAC_OSC5522_WRITE_APPS,
  TRACED_COMMANDS,
  collectorIds,
  resolveProbeIds,
  type ProbeSuiteManifest,
  type TermProbeSource,
  type TerminalQueryOutcome,
  type TextQualification,
  type TextSnapshotDiagnostic,
  type OuterColourControl,
  type InputFixture,
  type ViewportScroll,
  BLINK_CLASS_MAX_PERIOD_MS,
  BLINK_CLASS_MIN_PERIOD_MS,
  LINUX_GHOSTTY_1_4_VIEWPORT_ROUTE,
  LINUX_KITTY_HOLD_ROUTE,
  WARP_WHEEL_VIEWPORT_ROUTE,
} from "@terminfo/probe-defs"
import type { ConsoleTraceLook } from "./windows-console-trace.ts"
import type { EditorLogAppId, EditorParserLogLook } from "./editor-parser-log.ts"
import type { ITerm2ParserLogLook } from "./iterm2-parser-log.ts"
import type { WarpParserLogLook } from "./warp-parser-log.ts"
import type { AlacrittyParserLogLook } from "./alacritty-parser-log.ts"
import { createCmuxOsc9ProgressDriver } from "./cmux-osc9-progress.ts"
import { CLIPBOARD_READ_ALLOWED_KEY, clipboardConfigAgrees, parseXtermReadAllowedReply } from "./clipboard-config.ts"
import { readThroughSentinel, SentinelPaintWiderThanCell } from "./sentinel-read.ts"
import { createPrePaintMeter, withPrePaintReading } from "./pre-paint-meter.ts"
import { detectTerminal } from "./detect.ts"
import { appSemanticDeclarations, declarationDrift, readSessionBus } from "./app-semantic-state.ts"
import {
  COMPLETE_DA2,
  COMPLETE_XTVERSION,
  declaredAppVersion,
  resolveMeasuredAppVersion,
  terminalIdentityRequiresDa2,
  verifyTerminalIdentity,
} from "./identity-guard.ts"
import {
  withRawMode,
  withTTYOperation,
  drainStdin,
  queryOutcome,
  queryWithSentinelOutcome,
  readResponse,
  withTTYQueryTrace,
  type TTYQueryTrace,
  type TTYTraceEvent,
  currentTTYTraceMark,
} from "./tty.ts"
import { createHeldViewportReader } from "./held-viewport.ts"
import {
  ALL_PROBES,
  resolveEnvXtermDeliveredBuild,
  resolveEnvGhosttyDeliveredBuild,
  runProbeBatch,
  type GeometryCorroboration,
  type HeldViewportReaderFor,
  type ProbeCapture,
  type ProbeCaptureSeries,
} from "./probes/unified.ts"
import { createLinuxCapture, type LiveExecutable } from "./linux-capture.ts"
import {
  createDarwinCapture,
  DarwinCaptureProbeRefusalError,
  createDarwinOsc555StreamDriver,
  createDarwinSmoothScrollStreamDriver,
  createDarwinSyncOutputStreamDriver,
  runDarwinCaptureProbe,
  type DarwinInstallCensus,
} from "./darwin-capture.ts"
import { createWindowsCapture } from "./windows-capture.ts"
import { encodeRgbaPng } from "./png-decode.ts"
import {
  calibrateCaptureOrigin,
  type AlternateScreenWitness,
  type CaptureChromeBand,
  type CaptureCalibrationRefusal,
  type ReverseScreenWitness,
} from "./capture-calibration.ts"
import { collectTextQualification, recordTextQualificationTests } from "./text-qualification.ts"
import {
  encodeFramePng,
  getComparisonRegion,
  retain,
  type CapturedFrame,
  type NamedTextOrigin,
  type OriginResolver,
} from "./capture-core.ts"
import { createDarwinFontLigatureVerifier, type DarwinFontLigatureVerifier } from "./darwin-font-ligatures.ts"
import { createWindowsFontLigatureVerifier, type WindowsFontLigatureVerifier } from "./windows-fonts.ts"
import { muxAttachmentConfigMatches, muxAttachmentVersionMatches } from "./disposable-receipt.ts"
import { createLinuxXtermLigatureVerifier, parseLinuxXtermLigatureFont } from "./linux-font-ligatures.ts"
import { createLinuxInput } from "./linux-input.ts"
import {
  buildDarwinInputHelper,
  createDarwinCmuxShellMarksDriver,
  createDarwinColorSchemeSwitcher,
  createDarwinInput,
  createDarwinLinkClickDriver,
  createDarwinOsc1WindowControl,
  createDarwinProgressSurfaceReader,
  createDarwinAudioOutputReader,
  createDarwinOsc5522WriteDriver,
  createDarwinPointerShapeDriver,
  DarwinInputHelperBuildError,
  type DarwinColorSchemeSwitcher,
  type DarwinInputOptions,
  DARWIN_INPUT_HELPER_ENV,
  DARWIN_INPUT_SIGNING_IDENTITY_ENV,
  isHostedGitHubDarwin,
  ownedHostHelperPath,
  viewportScrollRoute,
} from "./darwin-input.ts"
import { isMacLinkAppId } from "./mac-links.ts"
import { CMUX_SHELL_MARK_FEATURES } from "./ghostty-shell-marks.ts"
import { isMacTitleAppId } from "./mac-titles.ts"
import { darwinPasteRoute } from "./darwin-clipboard.ts"
import {
  createOwnedTerminal,
  viewportKeyInput,
  viewportWheelInput,
  parseProcessOwnerAssertion,
  parseTerminalAppOwner,
  RETIRED_OWNED_APP_REFUSAL,
  resolveOwnedAppId,
  type OwnedTerminal,
  type ProcessOwnerAssertion,
  type TerminalAppOwnerAssertion,
} from "./owned-terminal.ts"
import { cmuxHistoryEvidence } from "./cmux-history-record.ts"
import type { ConsoleCellRead } from "./windows-console-cells.ts"
import type { OwnedConsole } from "./windows-clipboard.ts"
import {
  conhostInputSelection,
  consoleScrollInput,
  consoleStep,
  consoleWindowInput,
  installWindowsInput,
  WINDOWS_INPUT_ENV,
} from "./windows-input.ts"
import { createWindowsOsc8LinkDriver } from "./windows-links.ts"
import type { TerminalTextRead } from "./darwin-terminal-text.ts"
import { holdLaunchSettle, stampMsAfterLaunchSettle } from "./launch-settle.ts"
import {
  PROBE_DIGESTS_KEY,
  COLLECTOR_RUNTIME_KEY,
  collectorRuntimeReply,
  parseJsonStrict,
  parseNonDefaultSetting,
  parseOuterApp,
  parseRunProvenance,
  parseSubject,
  probeDigestsReply,
} from "@terminfo/run-parser"
import {
  collectorProbeDigests,
  derivedSuiteManifest,
  probeSuiteSnapshot,
  uncommittedCollectorDirt,
} from "../../admin/versions.ts"

/**
 * Unwrap a `paint-outside-grid` calibration refusal even when `finally` wrapped it inside a
 * `CaptureRestoreFailed` AggregateError (#38084): the secondary restoration error must never hide
 * `code="paint-outside-grid"`, `detail`, or the refused frame pair from retry or refusal archival.
 */
function paintOutsideGridRefusal(error: unknown): (Error & CaptureCalibrationRefusal) | undefined {
  if (!(error instanceof Error)) return undefined
  if ((error as Partial<CaptureCalibrationRefusal>).code === "paint-outside-grid") {
    return error as Error & CaptureCalibrationRefusal
  }
  if (error instanceof AggregateError && error.name === "CaptureRestoreFailed") {
    const nested: readonly unknown[] = Array.isArray(error.errors) ? (error.errors as unknown[]) : []
    for (const candidate of [error.cause, ...nested]) {
      if (
        candidate instanceof Error &&
        (candidate as Partial<CaptureCalibrationRefusal>).code === "paint-outside-grid"
      ) {
        return candidate as Error & CaptureCalibrationRefusal
      }
    }
  }
  return undefined
}

/**
 * Exactly one bounded recapture, only for a changed paint outside the grid (#37667 a, @cto 6254e549).
 * The first attempt's refusal and the pair it judged are returned so the run records them: a retry that
 * passes can never hide the evidence that it retried. A second refusal propagates exactly as a single
 * attempt's did, and the caller's refusal fact is built from it unchanged.
 */
export async function calibrateWithOneRecapture<T>(input: {
  calibrate: () => Promise<T>
  archiveFrames: (frames: NonNullable<CaptureCalibrationRefusal["frames"]>) => Promise<RefusalFrameArchive>
}): Promise<{ result: T; attempts: number; firstRefusal?: CaptureCalibrationFact["firstRefusal"] }> {
  try {
    return { result: await input.calibrate(), attempts: 1 }
  } catch (first) {
    // The code, never the sentence: every stored row keeps quoting the message.
    const refusal = paintOutsideGridRefusal(first)
    if (refusal === undefined) throw first
    const firstRefusal = {
      message: refusal.message,
      ...(refusal.detail !== undefined && { detail: refusal.detail }),
      ...(refusal.frames !== undefined && { frames: await input.archiveFrames(refusal.frames) }),
    }
    return { result: await input.calibrate(), attempts: 2, firstRefusal }
  }
}

/**
 * The reading a successful calibration installs on its source: the normal sentinel always, and the reverse
 * one only when that calibration witnessed it (#34932, @cto 34932-reverse-seam-ruling-2325).
 */
function installedGeometry(
  origin: Awaited<ReturnType<typeof calibrateCaptureOrigin>>,
): NonNullable<TermProbeSource["captureGeometry"]> {
  const alternateEntries = origin.alternateScreens
    ? (Object.entries(origin.alternateScreens) as Array<
        [import("@terminfo/probe-defs").AlternateScreenMode, AlternateScreenWitness]
      >)
    : []
  const alternateScreens =
    alternateEntries.length === 0
      ? undefined
      : Object.fromEntries(
          alternateEntries.map(([mode, witness]) => [
            mode,
            witness.status === "witnessed"
              ? { status: "witnessed" as const, sentinel: witness.sentinel, origin: witness.origin }
              : { status: "unavailable" as const, reason: witness.reason },
          ]),
        )
  return {
    geometry: origin.pixelGeometry,
    source: "measured by complete raster calibration",
    sentinel: origin.sentinel,
    ...(origin.reverseScreen?.status === "witnessed" ? { reverseSentinel: origin.reverseScreen.sentinel } : {}),
    ...(alternateScreens !== undefined ? { alternateScreens } : {}),
  }
}

/** A read that asked for a screen mode this run's current calibration did not witness (#34932 item 4, #37701). */
function screenModeUnwitnessed(
  label: string,
  screenMode: import("@terminfo/probe-defs").CaptureScreenMode,
  witness: ReverseScreenWitness | AlternateScreenWitness | undefined,
): Error {
  const error = new Error(
    `${label}: the ${screenMode} screen mode was requested, but ${
      witness === undefined
        ? "this run's current calibration did not witness its paint"
        : witness.status === "unavailable"
          ? `this run's current calibration left it unavailable: ${witness.reason}`
          : "its witness is not installed"
    }`,
  )
  error.name = "CaptureScreenModeUnwitnessed"
  return error
}

/**
 * Every region the sentinel chooser must stay out of for this shot: the digested crop, its same-shot
 * control, and the probe's keep-clear rows. Keep-clear is not cropped (34240).
 */
export function chooserRegions(checkpoint: {
  cells?: CaptureCells
  controlCells?: CaptureCells
  keepClear?: readonly CaptureCells[]
}): CaptureCells[] {
  return [checkpoint.cells, checkpoint.controlCells, ...(checkpoint.keepClear ?? [])].filter(
    (region): region is CaptureCells => region !== undefined,
  )
}

/**
 * The checkpoint's cells as rows of the read, or a refusal. A checkpoint that names cells the read
 * does not cover is refused BY NAME: silently cropping it would digest less than the row asked for.
 */
export function textCellRegion(
  rows: readonly string[],
  gridRows: number,
  gridCols: number,
  requested?: CaptureCells,
): { cells: CaptureCells; rows: readonly string[] } {
  const cells = requested ?? {
    top: 1,
    left: 1,
    bottom: rows.length,
    right: Math.max(...rows.map((row) => row.length), 1),
  }
  if (cells.top < 1 || cells.left < 1 || cells.bottom > gridRows || cells.right > gridCols) {
    throw new Error(
      `the checkpoint asks for rows ${String(cells.top)}-${String(cells.bottom)} and columns ${String(cells.left)}-${String(cells.right)} of a ${String(gridRows)}x${String(gridCols)} text read, so the snapshot cannot cover it`,
    )
  }
  return { cells, rows: rows.slice(cells.top - 1, cells.bottom).map((row) => row.slice(cells.left - 1, cells.right)) }
}

/**
 * The bytes a text frame's digests are taken over: the visible rows, newline-terminated, with the
 * attributes block the arm reported underneath. One encoding, so a frame's ref and its cell digest
 * describe the same characters whether or not the arm carries attributes.
 */
function encodeTextCells(rows: readonly string[], attributes: readonly (readonly number[])[] | undefined): string {
  return attributes === undefined
    ? rows.join("\n")
    : `${rows.join("\n")}\n#attributes\n${attributes.map((row) => row.join(",")).join("\n")}`
}

/** The checkpoint a text frame answers, and the read it answers it from. */
export interface TextFrameCheckpoint {
  readonly role: ObservationFrame["role"]
  readonly label: string
  readonly cells?: CaptureCells
}

/**
 * A text read the terminal refused by name, carrying what the reply stated about it. The message is
 * the refusal text and nothing else, so every caller that only reads it sees what it always saw; a
 * caller that records the refusal keeps the diagnostic instead of re-deriving it from the script.
 */
export class TextSnapshotRefused extends Error {
  override name = "TextSnapshotRefused"
  readonly diagnostic: TextSnapshotDiagnostic | undefined
  readonly diagnosticDropped: number | undefined

  constructor(message: string, diagnostic: TextSnapshotDiagnostic | undefined, diagnosticDropped: number | undefined) {
    super(message)
    this.diagnostic = diagnostic
    this.diagnosticDropped = diagnosticDropped
  }
}

/**
 * One text read, as the frame and trace a checkpoint answers with — everything the collector's text
 * adapter does except the write itself. Pure, so the digests, the compared rectangle and the refusal
 * are testable where no terminal exists.
 *
 * `ref` and `frameDigest` hash the WHOLE retained snapshot, and `cellDigest` hashes exactly the
 * checkpoint's rectangle, attributes included, so a sub-rectangle's cell digest differs from its
 * frame digest exactly when the rectangle is smaller than the screen. `retained` is the byte-for-byte
 * content of `<digest>.txt`: the caller writes those bytes and nothing re-encodes them.
 *
 * A cell the console host wrote as U+FFFD — its stand-in for a glyph longer than one UTF-16 unit —
 * is content the host held, so it stays in the whole digest exactly as written. Its READING is what
 * the rectangle withholds: inside the compared cells it refuses by name, because digest equality
 * over stand-ins cannot tell two glyphs apart; outside them the trace names the cell and the
 * rectangle measures what it owns. Integrity failures (bytes the host never wrote, inconsistent
 * wide-glyph markers) refuse the read wherever the cell is: only interpretation can be scoped.
 */
export function textCellsFrame(
  checkpoint: TextFrameCheckpoint,
  read: ConsoleCellRead | TerminalTextRead,
  capturedAt: number,
): { frame: ObservationFrame; trace: Record<string, unknown>; retained: Buffer } {
  if (read.status === "refused") {
    throw new TextSnapshotRefused(
      `${checkpoint.label}: the terminal refused the text snapshot — ${read.reason}`,
      "diagnostic" in read ? read.diagnostic : undefined,
      "diagnosticDropped" in read ? read.diagnosticDropped : undefined,
    )
  }
  const rows = "grid" in read ? read.grid.text : read.cells.text
  const attributes = "grid" in read ? read.grid.attributes : undefined
  const gridRows = "grid" in read ? read.grid.rows : read.cells.rows
  const gridCols = "grid" in read ? read.grid.cols : read.cells.cols
  const bufferOwner = "grid" in read ? read.bufferOwner : undefined
  // A macOS text read says what it had to leave behind and fill in; the trace carries both so an
  // evidence reader sees them without re-deriving them from the artifact.
  const textGrid = "grid" in read ? undefined : read.cells
  const standIns = "grid" in read ? read.standIns : []
  const retained = Buffer.from(encodeTextCells(rows, attributes), "utf8")
  const hex = createHash("sha256").update(retained).digest("hex")
  const ref = `sha256:${hex}`
  const region = textCellRegion(rows, gridRows, gridCols, checkpoint.cells)
  const cells = region.cells
  const inside = standIns.find(
    (cell) =>
      cell.row >= cells.top && cell.row <= cells.bottom && cell.column >= cells.left && cell.column <= cells.right,
  )
  if (inside !== undefined) {
    throw new Error(
      `${checkpoint.label}: the terminal refused the text snapshot — row ${String(inside.row)}, column ${String(inside.column)} holds U+FFFD, the host's stand-in for a glyph longer than one UTF-16 unit, and this checkpoint compares that cell`,
    )
  }
  const outside = standIns.filter(
    (cell) => cell.row < cells.top || cell.row > cells.bottom || cell.column < cells.left || cell.column > cells.right,
  )
  const regionAttributes = attributes
    ?.slice(cells.top - 1, cells.bottom)
    .map((row) => row.slice(cells.left - 1, cells.right))
  return {
    frame: {
      kind: "text-cells",
      role: checkpoint.role,
      label: checkpoint.label,
      capturedAt,
      ref,
      cellDigest: `sha256:${createHash("sha256").update(encodeTextCells(region.rows, regionAttributes)).digest("hex")}`,
      frameDigest: ref,
      cellRectangle: cells,
    },
    trace: {
      kind: "text-cells",
      retained: `${hex}.txt`,
      // What was actually read. On Windows it is the console host's buffer, and the read now
      // records the host executable's path and digest, so the label names both rather than
      // promising a fact the trace does not carry (30033 ruling f1f3c64b; 30042).
      source:
        bufferOwner === undefined
          ? "the terminal's own text snapshot"
          : `the console host's buffer (${bufferOwner.image}); executable ${bufferOwner.executablePath} ${bufferOwner.executableSha256}`,
      ...(outside.length === 0 ? {} : { standIns: outside }),
      ...(textGrid === undefined
        ? {}
        : {
            droppedLines: textGrid.droppedLines,
            carriedHistory: textGrid.droppedLines > 0,
            paddedRows: textGrid.paddedRows,
            // The app returned LOGICAL lines and this read rebuilt the rows from them (30729 AC3b):
            // named in the trace so an evidence reader knows the rows were reconstructed, and how
            // many lines had to be split, without re-deriving either from the retained text.
            ...(textGrid.splitLineCount === undefined
              ? {}
              : { reconstructedFromLogicalLines: true, splitLineCount: textGrid.splitLineCount }),
          }),
      ...(bufferOwner === undefined ? {} : { bufferOwner }),
    },
    retained,
  }
}

const s = createStyle()

const DAEMON_DIR = join(homedir(), ".terminfo-dev", "daemons")
const SOURCE_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..")

/** Bun's CLI build replaces this identifier with a validated immutable receipt. */
declare const __TERMINFO_BUNDLED_SUITE__: { manifest: ProbeSuiteManifest; collectorRevision: string }
const bundledSuite = typeof __TERMINFO_BUNDLED_SUITE__ === "undefined" ? null : __TERMINFO_BUNDLED_SUITE__

/**
 * The outer control for a mux colour negative (#33041): the launcher copies the outer terminal's
 * placed record (or why there is none) into the run, and this names exactly what the batch may cite.
 * A named but absent or malformed file is our own launcher's defect and fails the run loudly; an
 * unnamed one is a missing control and leaves the colour rows open with that reason.
 */
export function readOuterColourControl(
  path: string | undefined,
  outerApp: Pick<ProbeSubject, "id" | "version" | "os">,
): OuterColourControl {
  if (!path) return { missing: "the launcher named no outer-terminal record (TERMINFO_OUTER_COLOUR_RECORD unset)" }
  if (!existsSync(path)) {
    throw new Error(`Outer-terminal record ${path} is named but absent: the launcher writes it for every mux run`)
  }
  const value: unknown = JSON.parse(readFileSync(path, "utf8"))
  const record = value as Record<string, unknown>
  if (record && typeof record === "object" && typeof record.missing === "string" && Object.keys(record).length === 1) {
    return { missing: record.missing }
  }
  const strings = ["id", "version", "os", "recordPath", "recordRunId"] as const
  const statuses = record?.statuses
  if (
    !record ||
    typeof record !== "object" ||
    strings.some((key) => typeof record[key] !== "string" || (record[key] as string).length === 0) ||
    !statuses ||
    typeof statuses !== "object" ||
    Object.values(statuses).some((status) => typeof status !== "string")
  ) {
    throw new Error(
      `Outer-terminal record ${path} is malformed: expected {id, version, os, recordPath, recordRunId, statuses} or {missing}`,
    )
  }
  return {
    record: {
      id: record.id as string,
      version: record.version as string,
      os: record.os as string,
      recordPath: record.recordPath as string,
      recordRunId: record.recordRunId as string,
      statuses: statuses as Record<string, string>,
    },
    outerApp: { id: outerApp.id, version: outerApp.version, os: outerApp.os },
  }
}

/** The font a launch named and the font control proved to have ligatures, for the Apps that name it on their command line. */
function launchedLigatureFont(font: string | undefined): string | undefined {
  if (!font) return undefined
  try {
    const receipt = JSON.parse(font) as {
      proofState?: unknown
      sample?: unknown
      requestedFamily?: unknown
      launch?: { args?: unknown; path?: unknown; matched?: unknown }
      source?: { sha256?: unknown }
    } | null
    if (receipt?.proofState !== "source-capable" || receipt.sample !== "!= -> => <= ==") return undefined
    const { requestedFamily, launch, source } = receipt
    if (typeof requestedFamily !== "string" || requestedFamily.length === 0) return undefined
    if (typeof launch?.path !== "string" || launch.path.length === 0 || launch.path !== launch.matched) return undefined
    if (
      !Array.isArray(launch.args) ||
      !launch.args.some(
        (arg, index, args) =>
          (arg === "--option" && args[index + 1] === `font.normal.family="${requestedFamily}"`) ||
          (arg === "-fa" && args[index + 1] === requestedFamily),
      )
    )
      return undefined
    if (typeof source?.sha256 !== "string" || !/^[a-f0-9]{64}$/.test(source.sha256)) return undefined
    return `${requestedFamily} (${source.sha256})`
  } catch (error) {
    process.stderr.write(
      `Ligature font receipt could not be read: ${error instanceof Error ? error.message : String(error)}\n`,
    )
    return undefined
  }
}

function measuredExecutable(value: unknown): LiveExecutable {
  if (!value || typeof value !== "object") throw new Error("Runtime provenance has no executable")
  const executable = (value as { executable?: unknown }).executable
  if (!executable || typeof executable !== "object") throw new Error("Runtime provenance has no executable")
  const { path, sha256 } = executable as { path?: unknown; sha256?: unknown }
  const isAbs = typeof path === "string" && (isAbsolute(path) || win32.isAbsolute(path))
  if (typeof path !== "string" || !isAbs || typeof sha256 !== "string" || !/^[0-9a-f]{64}$/.test(sha256)) {
    throw new Error("Runtime provenance has invalid measured executable")
  }
  return { path, sha256 }
}

function assertLoadedAppSuite(
  manifest: ProbeSuiteManifest,
  probeHash: string,
  location: string,
): asserts manifest is ProbeSuiteManifest & { schemaVersion: 4 } {
  if (manifest.schemaVersion !== 4) {
    throw new Error(`Current collection requires schema-4 suite declaration: ${location}`)
  }
  const actual = ALL_PROBES.map((probe) => probe.id).sort()
  if (manifest.probeHash !== probeHash || JSON.stringify(manifest.probes.term) !== JSON.stringify(actual)) {
    throw new Error(`Loaded app probes disagree with suite declaration ${location}`)
  }
}

export function getCliSuiteProbeHash(): string {
  if (bundledSuite) {
    const { manifest, collectorRevision } = bundledSuite
    if (!/^[0-9a-f]{12}$/.test(manifest.probeHash) || !/^[0-9a-f]{40}$/.test(collectorRevision)) {
      throw new Error("Compiled CLI has invalid suite or collector revision metadata")
    }
    assertLoadedAppSuite(manifest, manifest.probeHash, "compiled CLI receipt")
    return manifest.probeHash
  }
  return probeSuiteSnapshot(SOURCE_ROOT).probeHash
}

export async function getTrustedSuiteReceipt(): Promise<{
  manifest: ProbeSuiteManifest & { schemaVersion: 4 }
  collectorRevision: string
}> {
  if (bundledSuite) {
    const { manifest, collectorRevision } = bundledSuite
    if (!/^[0-9a-f]{12}$/.test(manifest.probeHash) || !/^[0-9a-f]{40}$/.test(collectorRevision)) {
      throw new Error("Compiled CLI has invalid suite or collector revision metadata")
    }
    assertLoadedAppSuite(manifest, manifest.probeHash, "compiled CLI receipt")
    if (
      (process.env.TERMINFO_PROBE_HASH && process.env.TERMINFO_PROBE_HASH !== manifest.probeHash) ||
      (process.env.TERMINFO_SOURCE_REVISION && process.env.TERMINFO_SOURCE_REVISION !== collectorRevision)
    ) {
      throw new Error("Runtime suite metadata disagrees with compiled CLI receipt")
    }
    return { manifest, collectorRevision }
  }
  const probeHash = process.env.TERMINFO_PROBE_HASH
  const sourceRevision = process.env.TERMINFO_SOURCE_REVISION
  if (!probeHash || !/^[0-9a-f]{12}$/.test(probeHash) || !sourceRevision || !/^[0-9a-f]{40}$/.test(sourceRevision)) {
    throw new Error(
      "Current collection requires TERMINFO_PROBE_HASH and TERMINFO_SOURCE_REVISION from a source-tree launcher",
    )
  }
  const snapshot = probeSuiteSnapshot(SOURCE_ROOT)
  if (snapshot.probeHash !== probeHash) {
    throw new Error(`Collector suite ${snapshot.probeHash} differs from TERMINFO_PROBE_HASH`)
  }
  const manifestPath = join(SOURCE_ROOT, "content", "suites", `${probeHash}.json`)
  const manifest: ProbeSuiteManifest = existsSync(manifestPath)
    ? (JSON.parse(readFileSync(manifestPath, "utf8")) as ProbeSuiteManifest)
    : await derivedSuiteManifest(snapshot, SOURCE_ROOT)
  assertLoadedAppSuite(manifest, probeHash, existsSync(manifestPath) ? manifestPath : "derived source suite")
  const revision = execFileSync("git", ["rev-parse", "HEAD"], { cwd: SOURCE_ROOT, encoding: "utf8" }).trim()
  if (revision !== sourceRevision) throw new Error(`Collector revision differs from TERMINFO_SOURCE_REVISION`)
  const dirty = uncommittedCollectorDirt(SOURCE_ROOT, snapshot)
  if (dirty) throw new Error(`Collector source is uncommitted: ${dirty}`)
  return { manifest, collectorRevision: sourceRevision }
}

/** The capture a controlled Linux run installs when no capture directory is configured (27875).
 * Absence is a fact about the run, and a probe that needs a frame must be able to say so: the
 * named error lands as an `ungradedDiagnostic` keyed by that probe's own id. */
export function frameUnavailableCapture(): ProbeCapture {
  return (checkpoint) => {
    if (checkpoint?.duringSettle !== undefined) {
      return Promise.reject(
        new Error(
          `${checkpoint.label}: duringSettle is not supported by this run: no capture directory is configured, so no route can write the request's bytes during a settle`,
        ),
      )
    }
    const error = new Error("This run has no capture directory, so no frame is available for a probe that needs one")
    error.name = "FrameUnavailable"
    return Promise.reject(error)
  }
}

type OwnedTerminalKind = "linux" | "terminalApp" | "process" | "darwinHosted" | "windowsHosted"

/**
 * The arms that carry a Darwin owner claim: one launcher-asserted window, re-proved here before any row is
 * graded. One predicate, so the exclusivity, capture-directory and launch checks cannot drift apart.
 */
function isDarwinClaimKind(kind: OwnedTerminalKind | undefined): boolean {
  return kind === "terminalApp" || kind === "process"
}

/** One geometry query the capture pre-flight asked, kept with its raw reply. The refusal of a
 * terminal that cannot be calibrated is re-derivable from these bytes, never from a summary. */
interface CaptureCalibrationQuery {
  sequence: string
  /** The measured outcome of that reply, typed as the query layer reports it (`timeout` is a fact). */
  reason: TerminalQueryOutcome["reason"]
  raw: string
  rawBase64: string
  /** The query layer's own match for this reply (#30932 S1); absent on runs recorded before it. */
  match?: TerminalQueryOutcome["match"]
}

/** The retained before/solid pair a calibration refusal judged, named beside its offender detail
 * (#37667, @cto 6254e549 b). `error` names an archive that could not be written; the refusal itself
 * is never hidden by it. */
interface RefusalFrameArchive {
  stage: string
  before?: string
  after?: string
  error?: string
}

/** #30932 S1: the raw viprobe call log (format version 1) of the geometry pre-flight, kept once per run. */
const CAPTURE_PREFLIGHT_LOG = "collector.captureCalibration.preflight.callLog"

/**
 * How this run's cell-to-pixel geometry was established, or why it was refused, as ONE recorded fact.
 * An absent `options.capture` alone cannot tell a reader "this terminal refused to be calibrated"
 * from "this run has no capture adapter at all" (28785) — and those are different facts about the
 * terminal, so the run records which one it is before a single probe runs.
 */
interface CaptureCalibrationFact {
  outcome: "installed" | "refused"
  /** The census the adapter took AT INSTALL, before the pre-flight asked anything: the selected window,
   * its observations and every owned layer-0 window, plus takenAt. It proves the verified app pid owned
   * one visible layer-0 window at that moment — never that a frame showed the terminal (@cto 2026-10-22,
   * #30392 C1). Present on both branches: a refusal is exactly when the census is worth having. */
  installCensus?: DarwinInstallCensus
  /** The one basis the geometry rests on, present exactly when a capture adapter was installed. */
  basis?: PixelGeometrySource
  /** The measured geometry a frame request is checked against, present on the same terms as basis. */
  geometry?: PixelGeometry
  /** The measured grid origin of THIS installation, beside its geometry (#30932 S1). A later in-row
   * renewal moves the live origin and is named in `renewals`; it never rewrites this field. */
  origin?: CaptureOriginCoordinate
  /** The origin of the run's FIRST successful installation, frozen there (#30932 S1), so a row graded
   * before any renewal names its origin even after a later installation replaces this fact. */
  initialOrigin?: CaptureOriginCoordinate
  /** The raw-reply key of the pre-flight's own call log, present exactly when that pre-flight ran
   * through the recorder; every installation that reused its report refers to the same one log. */
  preflight?: typeof CAPTURE_PREFLIGHT_LOG
  /** Complete raster witness, including any collector-launch cursor default. */
  rasterBasis?: string
  /** Every reply the pre-flight read, in the order it asked, so the refusal is re-derivable. */
  queries: CaptureCalibrationQuery[]
  /** The named cause, present exactly when the geometry was refused. */
  refusal?: string
  /** The refusal's measured detail (stage, stray pixels, bounding box), recorded once per run so every row
   * keeps quoting the stable sentence above (#37667 review d0efc86e). */
  refusalDetail?: string
  /** The frame pair the refusal judged, retained into the run's artifact directory (#37667 b). */
  refusalFrames?: RefusalFrameArchive
  /** Calibration attempts this preparation made: 2 exactly when the one bounded recapture ran
   * (#37667 a). Absent when one attempt sufficed, so a clean run's record is unchanged. */
  attempts?: number
  /** The first attempt's refusal when the recapture passed, or when a second one failed: its text,
   * detail and frame paths, so a passing retry never hides the evidence that it retried. */
  firstRefusal?: { message: string; detail?: string; frames?: RefusalFrameArchive }
  causes?: Array<{ name: string; message: string; captureCommand?: unknown }>
  /** Every renewal this run asked for, in the order it happened: the row that asked, the origin the
   * rows before it were graded against, and the origin every later row is graded against. A run that
   * never renewed carries none, and a run that did renew names each one so no grade stands on an
   * origin the artifact does not state (#34306 AC1). */
  renewals?: Array<{
    row: string
    /** `null` exactly when this run had no successful install to read the outgoing side from; a
     * moved window can keep identical cell and text dimensions (Warp: 35 rows), so dimensions alone
     * never state an origin and each side carries its measured `x`/`y` beside them (@cto 34306). */
    from: PixelGeometry | null
    to: PixelGeometry
    fromOrigin: CaptureOriginCoordinate | null
    toOrigin: CaptureOriginCoordinate
    fromAbsent?: string
  }>
}

/** The measured top-left of the grid in the captured frame, beside the dimensions it was measured with. */
type CaptureOriginCoordinate = { x: number; y: number }

/** Linux collections export both the clipboard receipt and TERMINFO_DISPOSABLE_RECEIPT; clipboard wins. */
function ownedTerminalKind(input: {
  clipboardReceipt: string | undefined
  /** TERMINFO_DISPOSABLE_RECEIPT: the hosted-runner receipt, which now names TWO arms — Darwin's
   * four Mac apps and the one Windows app — so the platform, not the variable, picks the arm. */
  hostedReceipt: string | undefined
  terminalAppOwner: unknown
  processOwner: unknown
  platform: NodeJS.Platform
}): OwnedTerminalKind | undefined {
  const { clipboardReceipt, hostedReceipt, terminalAppOwner, processOwner, platform } = input
  const claims = [terminalAppOwner, processOwner].filter(Boolean).length
  if (claims > 1) {
    throw new Error("Collection cannot have more than one owner claim")
  }
  if (clipboardReceipt && claims > 0) {
    throw new Error("Collection cannot have both Linux and a Darwin claim owner")
  }
  if (claims > 0 && hostedReceipt && (platform === "darwin" || platform === "win32")) {
    throw new Error("Collection cannot have both a Darwin claim owner and a hosted-runner owner")
  }
  if (clipboardReceipt) return "linux"
  if (terminalAppOwner) return "terminalApp"
  if (processOwner) return "process"
  if (platform === "darwin" && hostedReceipt) return "darwinHosted"
  if (platform === "win32" && hostedReceipt) return "windowsHosted"
  return undefined
}

/** Both hosted arms compare the detected subject with the existing receipt-derived owner identity. */
function assertHostedIdentity(detected: string, owner: OwnedTerminal, platform: "Darwin" | "Windows"): void {
  const appId = owner.hostedAppId
  if (!appId) {
    throw new Error(
      `Hosted ${platform} terminal detected ${JSON.stringify(detected)} while the receipt app ID is missing`,
    )
  }
  if (detected !== appId) {
    throw new Error(`Hosted ${platform} terminal detected ${JSON.stringify(detected)} while the receipt names ${appId}`)
  }
}

type ProbeCollectionOptions = {
  ids?: string[]
  out?: NodeJS.WriteStream
  terminalAppOwner?: TerminalAppOwnerAssertion
  processOwner?: ProcessOwnerAssertion
  expectedLaunchRunId?: string
  captureRunId?: string
  intendedSubject?: Partial<ProbeSubject>
  /**
   * 34753: fires once the run's draft reservation (the atomic `wx` write below) has established
   * custody, so a daemon response may flush real headers and start its keepalive. Never fired for a
   * request refused before admission.
   */
  onAdmitted?: () => void
  /** 34753: stops the active collection when the client's response closes early. */
  signal?: AbortSignal
}

/** The same source-tree collector powers daemon and inline CLI entry points. */
/**
 * 34753: the one place that names a run's draft checkpoint. The collector reserves it here and the
 * request handler points a failed (or stream-terminated) response at the same path in its log, so a
 * post-admission failure still has a custodied record even though its HTTP body never completes.
 */
export function probeDraftPath(captureRunId: string): string {
  const directory = process.env.TERMINFO_CAPTURE_DIRECTORY || join(homedir(), ".terminfo-dev", "http-responses")
  return join(directory, `${captureRunId}.draft.json`)
}

/**
 * 34959: the request failure line names the run's draft ONLY when the draft reservation actually happened.
 * Before admission there is no file at that path, so naming one pointed an operator at a record that could
 * not exist; the line now says where the run stopped instead.
 */
export function requestFailurePrefix(captureRunId: string | undefined, draftReserved: boolean): string {
  if (captureRunId === undefined) return "Probe daemon request failed:"
  return draftReserved
    ? `Probe daemon request failed for run ${captureRunId}, draft ${probeDraftPath(captureRunId)}:`
    : `Probe daemon request failed for run ${captureRunId}, before its draft was reserved:`
}

/**
 * #45040: a wall that cuts a collection off must keep what it measured. The draft checkpoint carries the
 * measured identity from the moment it is known, so the client's flush can finalize the checkpoint as an
 * incomplete run instead of discarding every finished row. The captured run overwrites this with the
 * version the batch's own replies name once collection completes.
 */
export function checkpointMeasuredIdentity(
  draft: {
    subject?: ProbeSubject
    identity?: RunDraft["identity"]
    measuredAt?: string
    origin?: RunDraft["origin"]
  },
  subject: Pick<ProbeSubject, "kind" | "id" | "version"> & Partial<ProbeSubject>,
  measuredAt: string,
): void {
  // Schema-4 parse requires every nullable subject key present. A partial subject here would make the
  // retained run unplaceable, which is the one thing this checkpoint exists to prevent.
  draft.subject = {
    ...subject,
    os: subject.os ?? null,
    osVersion: subject.osVersion ?? null,
    outerTerminal: subject.outerTerminal ?? null,
    mux: subject.mux ?? null,
    config: subject.config ?? null,
    permissions: subject.permissions ?? null,
  }
  draft.identity = "unverified"
  draft.measuredAt = measuredAt
  draft.origin = { kind: "collector" }
}

export function collectProbeRun(
  options?: Omit<ProbeCollectionOptions, "ids"> & { ids?: undefined },
): Promise<CapturedRunDraft>
export function collectProbeRun(options: ProbeCollectionOptions): Promise<RunDraft | CapturedRunDraft>
export async function collectProbeRun(options: ProbeCollectionOptions = {}): Promise<RunDraft | CapturedRunDraft> {
  // 34941: a client that left before admission must not start a run; without this, a destroyed response
  // still reached the draft reservation and the first terminal write.
  options.signal?.throwIfAborted()
  const out = options.out ?? process.stdout
  const captureRunId = resolveCaptureRunId(options)
  if (!/^[a-zA-Z0-9._-]+$/.test(captureRunId)) throw new Error("Unsafe capture runId")
  const { manifest, collectorRevision: sourceRevision } = await getTrustedSuiteReceipt()
  const draft = initializeRunDraft({
    source: { kind: "live" },
    runId: captureRunId,
    sourceRevision,
    manifest,
    intendedSubject: options.intendedSubject ?? {
      kind: "term",
      ...(process.env.TERMINFO_TARGET_ID && { id: process.env.TERMINFO_TARGET_ID }),
      ...(process.env.TERMINFO_TARGET_VERSION && { version: process.env.TERMINFO_TARGET_VERSION }),
    },
  })
  let selectedIds = [...(options.ids ?? manifest.probes.term)]
  recordCollectorSelection(draft, selectedIds, options.ids === undefined ? undefined : [...manifest.probes.term])
  draft.rawReplies[COLLECTOR_RUNTIME_KEY] = collectorRuntimeReply()
  const draftPath = probeDraftPath(captureRunId)
  mkdirSync(dirname(draftPath), { recursive: true, mode: 0o700 })
  writeFileSync(draftPath, `${JSON.stringify(draft)}\n`, { flag: "wx", mode: 0o600 })
  // Only now is this request admitted: a duplicate run fails above with EEXIST, before any header.
  options.onAdmitted?.()
  const checkpoint = () => {
    const serialized = `${JSON.stringify(draft)}\n`
    writeFileSync(draftPath, serialized, { mode: 0o600 })
    // Reclaim the transient full-draft JSON string + UTF-8 buffer immediately once drafts grow large;
    // large mux runs (~80+ MB drafts) otherwise exhaust the 2 GiB Linux container memory limit under Bun's lazy GC.
    if (serialized.length >= 4 * 1024 * 1024 && typeof Bun !== "undefined") Bun.gc(true)
  }
  if (options.ids?.length === 0) {
    // No subject is captured on an empty selection, so its identity binds to the intended kind; the draft still
    // retains the source-derived digests that build-cli's composed-tree check compares across bundle and source.
    const digests = await collectorProbeDigests(SOURCE_ROOT, options.intendedSubject?.kind ?? "term")
    draft.rawReplies[PROBE_DIGESTS_KEY] = probeDigestsReply(digests)
    recordCollectorAttempt(draft, { ids: selectedIds, result: "empty" })
    checkpoint()
    return draft
  }
  let collectionStartedAt: string | undefined
  let collectionStartedMs: number | undefined
  /** When the app's declared launch settle released the frame (37225); undefined when it declares none. */
  let launchSettledAt: number | undefined
  let delegatedIds = manifest.probes.term.filter((id) => !options.ids || options.ids.includes(id))
  try {
    const terminal = detectTerminal()
    const probeHash = manifest.probeHash
    const captureDirectory = process.env.TERMINFO_CAPTURE_DIRECTORY
    const retainedArtifacts = new Map<string, { path: string; sha256: string }>()
    const onRetained: Parameters<typeof retain>[3] = (artifact) => {
      if (!captureDirectory) throw new Error("Retained capture artifact has no configured capture directory")
      const path = relative(dirname(captureDirectory), artifact.path).split("\\").join("/")
      if (!path || path.startsWith("../") || isAbsolute(path)) {
        throw new Error("Retained capture artifact is outside its bundle root: " + artifact.path)
      }
      const previous = retainedArtifacts.get(path)
      if (previous && previous.sha256 !== artifact.sha256) throw new Error("Retained capture path changed: " + path)
      retainedArtifacts.set(path, { path, sha256: artifact.sha256 })
    }
    const clipboardReceipt = process.env.TERMINFO_CLIPBOARD_FIXTURE_RECEIPT
    const hostedReceipt = process.env.TERMINFO_DISPOSABLE_RECEIPT
    const kind = ownedTerminalKind({
      clipboardReceipt,
      hostedReceipt,
      terminalAppOwner: options.terminalAppOwner,
      processOwner: options.processOwner,
      platform: process.platform,
    })
    if (process.platform === "darwin" && captureDirectory && kind !== "darwinHosted" && !isDarwinClaimKind(kind)) {
      throw new Error(
        "Darwin capture directory requires a verified hosted-runner receipt, owned process or Terminal.app owner",
      )
    }
    // A hosted capture is a runner-owned terminal and a Darwin owned-process capture is an app the
    // owner proof verified; neither is a controlled Linux run, so neither can supply Linux runtime
    // provenance. macOS names darwinHosted, process or terminalApp; Windows names windowsHosted.
    const nonLinuxCapture =
      Boolean(captureDirectory) &&
      (kind === "darwinHosted" ||
        kind === "windowsHosted" ||
        (isDarwinClaimKind(kind) && process.platform === "darwin"))
    const provenancePath = process.env.TERMINFO_RUNTIME_PROVENANCE
    const appSubject = {
      kind: "term",
      id: terminal.name,
      os: terminal.os,
      osVersion: terminal.osVersion,
      outerTerminal: null,
      mux: null,
      config: null,
      permissions: null,
    } as const
    if ((captureDirectory || clipboardReceipt) && !provenancePath && !nonLinuxCapture) {
      throw new Error("Controlled Linux collection requires runtime provenance")
    }
    if (provenancePath && !captureDirectory && !clipboardReceipt) {
      throw new Error("Runtime provenance requires owned capture or clipboard")
    }
    const provenanceSource: unknown = provenancePath ? JSON.parse(readFileSync(provenancePath, "utf8")) : undefined
    const envelope =
      provenanceSource &&
      typeof provenanceSource === "object" &&
      !Array.isArray(provenanceSource) &&
      Object.hasOwn(provenanceSource, "outerApp")
        ? (provenanceSource as Record<string, unknown>)
        : undefined
    if (envelope && Object.keys(envelope).some((key) => key !== "subject" && key !== "outerApp")) {
      throw new Error("Mux runtime provenance envelope has unexpected fields")
    }
    const muxSubject = envelope ? parseSubject(envelope.subject, provenancePath ?? "mux runtime provenance") : undefined
    delegatedIds = manifest.probes[muxSubject ? "mux" : "term"].filter((id) => !options.ids || selectedIds.includes(id))
    if (options.ids === undefined) {
      selectedIds = [...delegatedIds]
      recordCollectorSelection(draft, selectedIds)
      checkpoint()
    }
    if (
      muxSubject &&
      (muxSubject.kind !== "mux" || muxSubject.os !== terminal.os || muxSubject.osVersion !== terminal.osVersion)
    ) {
      throw new Error("Mux runtime provenance target disagrees with the collector platform")
    }
    const outerApp = muxSubject
      ? parseOuterApp(
          envelope?.outerApp,
          muxSubject,
          "collector",
          { probeHash, sourceRevision },
          provenancePath ?? "mux runtime provenance",
        )
      : undefined
    if (muxSubject && !outerApp?.provenance) throw new Error("Mux runtime provenance lacks outer app provenance")
    // Bind execution to the captured subject, which daemon callers learn from provenance.
    // Source and compiled collectors retain these facts before any probe callback.
    const digests = await collectorProbeDigests(SOURCE_ROOT, muxSubject ? "mux" : "term")
    draft.rawReplies[PROBE_DIGESTS_KEY] = probeDigestsReply(digests)
    const colourControl =
      muxSubject && outerApp?.provenance
        ? {
            outer: readOuterColourControl(process.env.TERMINFO_OUTER_COLOUR_RECORD, outerApp.subject),
            harnessProfile: outerApp.provenance.fixture.config || "no outer harness config declared",
            muxConfig: muxSubject.config ?? "no mux config declared",
          }
        : undefined
    const executableSource = outerApp?.provenance ?? provenanceSource
    const executable = executableSource ? measuredExecutable(executableSource) : undefined
    const measuredTerminal = muxSubject ? { name: muxSubject.id, version: muxSubject.version } : terminal
    if ((captureDirectory || clipboardReceipt) && !executable && !nonLinuxCapture) {
      throw new Error("Controlled Linux collection lacks measured executable")
    }
    let capture: ProbeCapture | undefined
    /** Timed series capture on Darwin for `sgr.blink` only (#34529, @cpo/term 994b9426). */
    let captureSeries: ProbeCaptureSeries | undefined
    // Native semantic reads retain the same owned window without a cell crop or calibration.
    let nativeAppCapture: ProbeCapture | undefined
    /** The installed pixel capture's fixed settle wait, when its adapter declares one. */
    let captureSettleMs: number | undefined
    /** #33204: the installed pixel adapter writes a request's duringSettle bytes inside its own settle. */
    let captureDuringSettle: true | undefined
    /** Set when `capture` above reads the terminal's own text rather than pixels. */
    let textCapture = false
    /** #34940: the qualified text adapter, kept when pixels later replace `capture`; claimed rows still read it. */
    let textCellsCapture: ProbeCapture | undefined
    let textQualification: TextQualification | undefined
    let textQualificationStartedAt: string | undefined
    const retainedTextSnapshots = new Map<string, Uint8Array>()
    /**
     * The text-snapshot adapter: the terminal's own cells, for the arm whose pixels cannot be read at
     * all. It answers a checkpoint with a text-cells frame whose digests are computed from the cells —
     * never from a raster — and it retains the snapshot in the run's artifact directory so admission
     * can place it and re-hash it. A refused read throws: a row that asked for a frame must not be
     * graded as if the screen were empty.
     *
     * Every arm that can read cells installs it — the hosted Darwin arm, the hosted Windows arm and
     * the app arm — but only when the run supplies a retention directory. Without one the arm names
     * that skip and every row keeps its own no-capture branch rather than grading an unretainable read.
     */
    let disposeQualifiedWindow = false
    const installTextCapture = (terminal: OwnedTerminal): boolean => {
      const readCells = terminal.readCells?.bind(terminal)
      if (!readCells) {
        process.stderr.write(
          `${kind}: ${terminal.hostedAppId ?? "this program"} has no cell reader, so no text snapshot can be installed\n`,
        )
        return false
      }
      if (!captureDirectory) {
        // No retention directory, so no frame: the arm keeps exactly the behaviour it had, and the
        // rows that need a frame name the absent adapter instead of grading an unretainable read.
        process.stderr.write(
          `${kind}: this arm can read cells from the terminal's own text, but the run has no TERMINFO_CAPTURE_DIRECTORY to retain a snapshot in, so every row takes its own no-capture branch\n`,
        )
        return false
      }
      // captureDirectory IS the artifact directory: the launch receipt hands the collector
      // `<out>/artifacts`, and admission reads the bytes from there.
      const artifactDirectory = captureDirectory
      mkdirSync(artifactDirectory, { recursive: true, mode: 0o700 })
      // The selected stream's completion can be synchronous while console cells remain stale.
      // The existing operation lease puts this query after earlier writes on that same stream.
      const consoleBarrier = async (label: string): Promise<void> => {
        const outcome = await queryOutcome("\x1b[6n", /\x1b\[(\d+);(\d+)R/, 700)
        if (!outcome.match) {
          throw new Error(
            `${label}: console read refused: cursor query ${outcome.reason}, ${Buffer.from(outcome.rawBase64, "base64").length} bytes`,
          )
        }
      }
      capture = async (checkpoint) => {
        // #33204 (@cto 14ecc7a0): a text-cells read has no terminal writer inside its own read, so it
        // refuses the field by name instead of returning a frame that never carried the requested write.
        if (checkpoint.duringSettle !== undefined) {
          throw new Error(
            `${checkpoint.label}: duringSettle is not supported by this text-cells capture route; the read has no writer inside itself, so the field is refused rather than ignored`,
          )
        }
        // #39364 (@cto 08997476): a text read is taken from the terminal's own cells, not a frame, so it has
        // no captured pixels to place in time. A per-request wait is refused by name rather than waiting some
        // other cadence and grading a read the row never asked for.
        if (checkpoint.settleMs !== undefined) {
          throw new Error(
            `${checkpoint.label}: settleMs is not supported by this text-cells capture route; its read has no captured frame to place inside a wait, so the field is refused rather than ignored`,
          )
        }
        // Preserve the failed selected write; a later empty write would replace it with stream-destroyed.
        if (out.errored) throw out.errored
        if (process.platform === "win32") {
          await consoleBarrier(checkpoint.label)
        } else {
          await new Promise<void>((resolve, reject) => {
            out.write("", (error) => {
              if (error) reject(out.errored ?? error)
              else resolve()
            })
          })
        }
        const read = await readCells({ label: checkpoint.label, directory: artifactDirectory, onRetained })
        const result = textCellsFrame(checkpoint, read, Date.now())
        // Same discipline as the pixel path: a repeated identical screen is one artifact, not a
        // second write, and a digest that maps to different bytes is named instead of overwritten.
        // The bytes are the ones the frame's ref hashed — never a re-encoded copy.
        retain(artifactDirectory, result.retained, "txt", onRetained)
        retainedTextSnapshots.set(result.frame.ref, result.retained)
        return { frame: result.frame, trace: result.trace }
      }
      textCapture = true
      // Qualification belongs to a terminal-owned observer, named by its recipe; a console-host read
      // has none, and its text rows stay test-todo.
      const recipe = terminal.textRecipe
      if (recipe !== undefined) {
        // One fact selects qualification after probes and the destroy ending: an outside owner closes
        // this window and proves it, the local launcher or the hosted workflow's close step (32670).
        disposeQualifiedWindow =
          (kind === "terminalApp" && process.platform === "darwin") ||
          (kind === "darwinHosted" && terminal.hostedAppId === "terminal-app")
        const textAdapter = capture
        textCellsCapture = textAdapter
        const consoleHostOwnership = terminal.consoleHostOwnership?.bind(terminal)
        const qualify: typeof prepareCapture = async ({ source: probeSource, featureId, recordCapture }) => {
          if (disposeQualifiedWindow) await drainStdin(1000)
          textQualification = await collectTextQualification({
            ctx: probeSource,
            recipe,
            ...(disposeQualifiedWindow && { ending: "owned-window-disposal" as const }),
            ...(consoleHostOwnership && {
              ownership: async () => {
                await consoleBarrier("text qualification console-host-ownership")
                return consoleHostOwnership()
              },
            }),
            onAttempt: () => {
              textQualificationStartedAt = new Date().toISOString()
            },
            capture: async (checkpoint) => {
              const result = await textAdapter({ featureId, ...checkpoint })
              recordCapture(result)
              return result.frame
            },
          })
        }
        // One qualification, called from exactly one of the two points.
        if (disposeQualifiedWindow) finishCapture = qualify
        else prepareCapture = qualify
      }
      return true
    }
    let prepareCapture:
      | ((input: {
          source: TermProbeSource
          featureId: string
          /** The row whose read asked for this preparation, on a renewal; absent on the pre-flight. */
          row?: string
          recordCapture: (result: Awaited<ReturnType<ProbeCapture>>) => void
          /** A screen mode a selected row declared; calibration also witnesses its paint (#34932). */
          screenMode?: "reverse"
          /** All non-primary screen modes declared by selected rows in this session (#37701). */
          screenModes?: readonly import("@terminfo/probe-defs").CaptureScreenMode[]
        }) => Promise<void | { readonly heldViewportReaderFor?: HeldViewportReaderFor }>)
      | undefined
    let finishCapture: typeof prepareCapture
    /**
     * Read protocol geometry once before the batch, then witness the complete raster and restoration
     * before its first callback. An intrinsic missing report does not prevent measurement; a transient
     * query failure aborts. The recorded fact names the measured authority or the actual refusal.
     */
    let preflightPixelCapture: (() => Promise<void>) | undefined
    let captureCalibration: CaptureCalibrationFact | undefined
    /** The origin the last SUCCESSFUL install left behind. Kept across a refused attempt, so a row
     * that retries a renewal still records the origin it left rather than losing the pair (#34306).*/
    let installedOrigin: { pixelGeometry: PixelGeometry; origin: CaptureOriginCoordinate } | undefined
    /** #30932 S1: the first successful installation's origin, never moved by a later install or hook. */
    let initialOrigin: CaptureOriginCoordinate | undefined
    /** #30932 S1: the pre-flight's serialized call log, present only once the pre-flight ran. */
    let preflightCallLog: string | undefined
    let captureInstallationRefusal: string | undefined
    let input: InputFixture | undefined
    let disposeDarwinInputHelper: (() => void) | undefined
    /** A hosted pointer proof requires this run's measured text grid. */
    let proveClicks: Parameters<NonNullable<DarwinInputOptions["pointer"]>>[0] | undefined
    let darwinInputBuildEvidence: string | undefined
    let darwinInputGrantEvidence: string | undefined
    /**
     * What happened when the Darwin input adapter was installed, so the run record carries it:
     * a refusal that only reached stdout is lost to the artifact (measured: run 43102072805).
     */
    let inputInstallFact: string | undefined
    /**
     * Why this run stopped anchoring its reads on the painted sentinel, when that happened: the wide
     * verdict's own message, recorded so the artifact says why every later read took a plain crop
     * instead of leaving a silent fallback behind (@dev/15 peer read of 52da0fd43).
     */
    let sentinelFallbackFact: string | undefined
    /**
     * Whether the sentinel is unusable for the rest of this run. A terminal that draws U+2588 wide can
     * never anchor a painted pair, so every later read would spend its whole deadline and then fail
     * anyway; the run takes plain crops instead and records why (@dev/15 peer read of a887dda73).
     */
    let sentinelUnusable = false
    /**
     * The rows whose reads were taken as plain crops BECAUSE the sentinel was retired. @cto (0df0bf30)
     * requires a plain-crop pass never to be read as an anchored one wherever results are graded and
     * published, so each of these names its own row's fact in run.json beside the run-level one, using
     * the same per-probe reply-key pattern `declarationCollision` already uses.
     */
    const sentinelFallbackRows = new Set<string>()
    /** The window the Darwin capture install selected; keys-only viewport input targets exactly it (34313). */
    let darwinCaptureWindowId: number | undefined
    /** Other window IDs the app already owned when the run took over its own window, recorded once before any test (#34529 Piece 57). */
    let darwinInitialOtherWindowIds: readonly number[] = []
    let darwinInputHelperPath: string | undefined
    let darwinCaptureResize: Awaited<ReturnType<typeof createDarwinCapture>>["ownResize"] | undefined
    /** The subject owner's viewport route, never the public input fixture: only the history rows read it (34313). */
    let viewportScroll: ViewportScroll | undefined
    let captureChromeFrame:
      | ((
          featureId: string,
          phase: "before-A" | "after-A" | "after-7999" | "after-B",
        ) => Promise<import("./mac-titles.ts").MacOsc1ChromeShot>)
      | undefined
    const installPixelCapture = (
      adapter: Pick<
        Awaited<ReturnType<typeof createDarwinCapture>>,
        "capture" | "captureRaw" | "writesDuringSettle"
      > & {
        acquireRaw?: Awaited<ReturnType<typeof createDarwinCapture>>["acquireRaw"]
        captureSeries?: Awaited<ReturnType<typeof createDarwinCapture>>["captureSeries"]
      },
      installCensus?: DarwinInstallCensus,
      chromeBand?: CaptureChromeBand,
      /**
       * The window this install captured, for the held-view reader's geometry (#34632). Darwin passes the
       * id its census measured, Linux the owned X window; a string because the two id spaces differ and the
       * geometry labels the grid, never compares ids across arms.
       */
      captureWindow?: string,
    ) => {
      // Preflight installs pixels later; preserve the hosted observer's retained text preparation.
      const prepareTextCapture = prepareCapture
      const platform = process.platform === "linux" ? "Linux" : process.platform === "win32" ? "Windows" : "Darwin"
      let textOrigin: Awaited<ReturnType<typeof calibrateCaptureOrigin>> | undefined
      /**
       * #34932 (@cto 34932-reverse-seam-ruling-2325 item 3): the reverse screen paint the CURRENT origin's calibration witnessed. Its
       * own slot, cleared before every preparation and renewal and replaced only by a calibration that
       * succeeded, so a refused renewal can never leave a witness from the previous origin readable.
       */
      let activeReverseScreen: ReverseScreenWitness | undefined
      /**
       * #37701 (@cto be5f14e5): live in-session alternate-screen witnesses, cleared before every
       * preparation and renewal and replaced only by a live calibration in this session.
       */
      let activeAlternateScreens:
        | Partial<Record<import("@terminfo/probe-defs").AlternateScreenMode, AlternateScreenWitness>>
        | undefined
      /**
       * #37701 (@cto be5f14e5): proved whole-row move origin carried within ONE probe only so
       * subsequent reads pick blank sentinel cells from where the frame currently sits while still
       * running full resolve() checks against calibrated.origin. Resets on prepareCapture, probe
       * change, renewal, or a read back at calibrated.origin.
       */
      let activeRowMove: { featureId: string; origin: { x: number; y: number } } | undefined
      let calibrationError: Error | undefined
      /** The source whose next read anchors its crop on the sentinel it paints (33000). */
      let pixelSource: TermProbeSource | undefined
      /** Records every raw frame this route takes outside a read (calibration, 33981 pre-paint) in the artifact. */
      let frameRecord: ((result: Awaited<ReturnType<ProbeCapture>>) => void) | undefined
      /**
       * The one way this route takes a frame it does not digest: same adapter, same window, same
       * timeout, and recorded so the artifact can account for it. Calibration uses it to confirm
       * geometry; each sentinel read uses it for the frame taken BEFORE its paint (33981).
       */
      const captureRawRecorded = async (
        featureId: string,
        label: string,
        deadline: number,
        role: ObservationFrame["role"] = "control",
        noOtherWindow?: true,
      ) => {
        const result = await adapter.captureRaw({ featureId, role, label, noOtherWindow }, deadline)
        frameRecord?.(result.result)
        return result
      }
      const captureRawFrame = async (featureId: string, label: string, deadline: number, noOtherWindow?: true) => {
        const raw = await captureRawRecorded(featureId, label, deadline, "control", noOtherWindow)
        // The frame itself, not a copy: a reading compares frames by identity.
        return Object.assign(raw.decoded, {
          retained: {
            ref: raw.result.frame.ref,
            ...(raw.result.frame.sourceRef !== undefined && { sourceRef: raw.result.frame.sourceRef }),
            capturedAt: raw.result.frame.capturedAt,
          },
        })
      }
      captureChromeFrame = async (featureId, phase) => {
        if (calibrationError) throw calibrationError
        if (!textOrigin) {
          throw new Error("calibrated text-area bounds unavailable for outside-text-area capture")
        }
        const raw = await adapter.captureRaw({
          featureId,
          role: phase === "after-B" ? "target" : "control",
          label: `OSC 1 chrome ${phase}`,
        })
        return {
          frame: raw.result.frame,
          ref: raw.result.frame.ref,
          width: raw.decoded.width,
          height: raw.decoded.height,
          rgba: raw.decoded.rgba,
          textArea: {
            x: textOrigin.origin.x,
            y: textOrigin.origin.y,
            width: textOrigin.pixelGeometry.textWidth,
            height: textOrigin.pixelGeometry.textHeight,
          },
        }
      }
      // A Windows Terminal row read as text keeps the window's picture beside it, for a person to compare. The text
      // decides; a row whose picture can't be taken stays open (#45872, @cpo/term b5827cc5).
      const readText = terminal.name === "windows-terminal" ? textCellsCapture : undefined
      if (readText) {
        textCellsCapture = async (checkpoint) => {
          const read = await readText(checkpoint)
          if (checkpoint.role !== "target") return read
          const { result } = await captureRawRecorded(
            checkpoint.featureId,
            `${checkpoint.label}: picture beside the text`,
            Date.now() + DEFAULT_TIMEOUT_MS,
          )
          return { ...read, trace: { ...read.trace, picture: result.frame.ref } }
        }
      }
      // The ONE place a capture adapter is installed, and it takes the geometry the pre-flight
      // already measured: the adapter never queries the terminal itself, so the geometry it tests a
      // frame request against and the geometry the origin was calibrated on can never diverge.
      const installCapture = (reportedGeometry: PixelGeometry | undefined, queries: CaptureCalibrationQuery[]) => {
        textCapture = false
        capture = async (checkpoint) => {
          if (calibrationError) throw calibrationError
          // #34932 (@cto 34932-reverse-seam-ruling-2325 item 4): a read under the reverse screen mode selects the paint this
          // calibration witnessed under it, or fails by name. It never falls back to the normal paint, and
          // the adapter never sees the field: frames are unchanged.
          const { screenMode, insetEdgeColumns, ...request } = checkpoint
          let reverse: Extract<ReverseScreenWitness, { status: "witnessed" }> | undefined
          let alternate:
            | {
                mode: import("@terminfo/probe-defs").AlternateScreenMode
                witness: Extract<AlternateScreenWitness, { status: "witnessed" }>
              }
            | undefined
          if (screenMode === "reverse") {
            if (activeReverseScreen?.status !== "witnessed") {
              throw screenModeUnwitnessed(checkpoint.label, screenMode, activeReverseScreen)
            }
            reverse = activeReverseScreen
          } else if (screenMode === "alternate-1049" || screenMode === "alternate-47") {
            const altWitness = activeAlternateScreens?.[screenMode]
            if (altWitness?.status !== "witnessed") {
              throw screenModeUnwitnessed(checkpoint.label, screenMode, altWitness)
            }
            alternate = { mode: screenMode, witness: altWitness }
          }
          // #33204 (@cto 14ecc7a0): the request's duringSettle bytes are the adapter's to write inside its
          // own settle. A route whose adapter cannot is refused here, by name, before any frame is taken -
          // never silently served a frame that never carried the write the row asked for.
          if (request.duringSettle !== undefined && !adapter.writesDuringSettle) {
            throw new Error(
              `${checkpoint.label}: duringSettle is not supported by this ${platform} capture route; its adapter has no terminal writer inside the capture settle, so the field is refused rather than ignored`,
            )
          }
          // #39364 (@cto 08997476): a request may shorten (or lengthen) ITS OWN wait before the frame. That is
          // sound only where the same adapter writes the request's duringSettle bytes inside that wait, since
          // the shortened wait is what turns "the paint was absent" into a readable fact. Every other route
          // refuses it BY NAME here, before a frame is taken: silently waiting the route's own constant would
          // grade a read at a cadence the row never asked for.
          if (request.settleMs !== undefined && !adapter.writesDuringSettle) {
            throw new Error(
              `${checkpoint.label}: settleMs is not supported by this ${platform} capture route; only an adapter that writes duringSettle inside its own settle can certify a per-request wait, so the field is refused rather than ignored`,
            )
          }
          const calibrated = assertCalibratedCaptureGeometry(textOrigin, request, platform)
          if (!calibrated) {
            const result = await adapter.captureRaw(request)
            return result.result
          }
          if (activeRowMove !== undefined && activeRowMove.featureId !== checkpoint.featureId) {
            activeRowMove = undefined
          }
          const sentinel = alternate ? alternate.witness.sentinel : reverse ? reverse.sentinel : calibrated.sentinel
          const paintClasses = alternate
            ? alternate.witness.paintClasses
            : reverse
              ? reverse.paintClasses
              : calibrated.paintClasses
          const settledOrigin = alternate ? alternate.witness.origin : calibrated.origin
          const settledPixelGeometry = alternate ? alternate.witness.pixelGeometry : calibrated.pixelGeometry
          const settled = alternate
            ? {
                ...calibrated,
                origin: settledOrigin,
                pixelGeometry: settledPixelGeometry,
                sentinel,
                paintClasses,
                screenMode: alternate.mode,
              }
            : reverse
              ? { ...calibrated, paintClasses }
              : calibrated
          const regions = chooserRegions(request)
          const source = pixelSource
          // #34932: a layout guard classifies background by this calibration's witnessed members.
          const served =
            request.layoutGuard !== undefined && paintClasses !== undefined
              ? { ...request, layoutGuardBackground: paintClasses.background.members }
              : request
          // The row is AFFECTED only if it would have anchored its crop: a read with no sentinel to
          // paint was never going to use one, so the fallback is not its fact and is not charged to it.
          // Mux reflow compares a pane before and after a resize with the inner program silent.
          // Its preflight and post-resize raster witnesses bound this crop without painting in it.
          const listensForMuxReflow =
            checkpoint.featureId === "extensions.reflow" && (muxSubject?.id === "tmux" || muxSubject?.id === "screen")
          // #34529: modes.color-scheme-reporting switches macOS light/dark, so its plain-cell background may
          // legitimately differ from calibration's background and must not paint sentinels or refuse on mismatch.
          const readsThemeSwitchArea = checkpoint.featureId === "modes.color-scheme-reporting"
          // #34529 Piece 28: extensions.osc8 captures our own window before the word is written and while Cmd is
          // held on the hovered link, so it crops against calibration without writing sentinel bytes into the PTY.
          const readsOsc8LinkHover = checkpoint.featureId === "extensions.osc8"
          const wouldAnchor =
            !listensForMuxReflow &&
            !readsThemeSwitchArea &&
            !readsOsc8LinkHover &&
            sentinel !== undefined &&
            source !== undefined &&
            regions.length > 0
          if (sentinelUnusable && wouldAnchor) sentinelFallbackRows.add(checkpoint.featureId)
          if (sentinelUnusable || !wouldAnchor) {
            return adapter.capture(served, alternate ? settled : calibrated)
          }
          // 33000: the crop follows the sentinel this read paints, never calibration's stale origin.
          // 33981: the sentinel is located by the difference to one frame taken BEFORE the paint,
          // through this same adapter route and the same window (@cto 41cd2559 conditions 1-3).
          // 34261 pre-paint ruling: this route can take one complete frame before its paint, and
          // again on a sentinel retry, all inside the caller's adapterCallbackMs. The meter is created
          // per served capture and nothing about it is shared with the next one.
          const prePaintMeter = createPrePaintMeter()
          // A wide verdict ends anchoring for the rest of the run, so its message is recorded on the
          // run rather than thrown away with this one read's stack.
          let fellBackToPlainCrop = false
          const carriedChooseOrigin =
            screenMode === undefined && activeRowMove?.featureId === checkpoint.featureId
              ? activeRowMove.origin
              : undefined
          const read = await readThroughSentinel({
            source,
            ...(checkpoint.restoreAfterPaint !== undefined ? { restoreAfterPaint: checkpoint.restoreAfterPaint } : {}),
            // 34163: the origin is settled HERE, once. Forwarding only the sentinel made the read
            // re-derive an origin from the pair, which is a second source for one read and the
            // reason a held viewport cropped N rows low.
            settled,
            ...(checkpoint.scroll !== undefined ? { scroll: checkpoint.scroll } : {}),
            prePaint: () =>
              prePaintMeter.run(() =>
                captureRawFrame(
                  checkpoint.featureId,
                  `${checkpoint.label}: pre-paint`,
                  Date.now() + DEFAULT_TIMEOUT_MS,
                  checkpoint.noOtherWindow,
                ),
              ),
            capture: (resolve) => adapter.capture(served, resolve),
            label: checkpoint.label,
            sentinel,
            regions,
            // 33981: the cells are chosen from the frame, so the read needs the same origin and cell
            // size the adapter measures its crops against — never a window width over a column count.
            reading: settledOrigin,
            ...(carriedChooseOrigin !== undefined ? { chooseOrigin: carriedChooseOrigin } : {}),
            cell: { width: settledPixelGeometry.cellWidth, height: settledPixelGeometry.cellHeight },
            ...(checkpoint.avoid ? { avoid: checkpoint.avoid } : {}),
            ...(checkpoint.otherBackground && { otherBackground: checkpoint.otherBackground }),
            ...(insetEdgeColumns ? { insetEdgeColumns: true } : {}),
            deadline: Date.now() + DEFAULT_TIMEOUT_MS,
          }).catch((error: unknown) => {
            if (!(error instanceof SentinelPaintWiderThanCell)) throw error
            sentinelUnusable = true
            sentinelFallbackFact = error.message
            fellBackToPlainCrop = true
            return undefined as never
          })
          if (fellBackToPlainCrop) {
            sentinelFallbackRows.add(checkpoint.featureId)
            return adapter.capture(served, alternate ? settled : calibrated)
          }
          if (screenMode === undefined && read.frame.kind === "pixels" && read.frame.cellCrop !== undefined) {
            if (read.frame.cellCrop.acceptedRowMove !== undefined) {
              activeRowMove = { featureId: checkpoint.featureId, origin: read.frame.cellCrop.origin }
            } else if (
              read.frame.cellCrop.origin.x === calibrated.origin.x &&
              read.frame.cellCrop.origin.y === calibrated.origin.y
            ) {
              activeRowMove = undefined
            }
          }
          return withPrePaintReading(read, prePaintMeter.reading())
        }
        captureSeries = undefined
        if (adapter.captureSeries) {
          const seriesAdapter = adapter.captureSeries
          captureSeries = async (requests) => {
            if (requests.length === 0) return []
            const featureId = requests[0]!.checkpoint.featureId
            let calibrated: Awaited<ReturnType<typeof calibrateCaptureOrigin>> | undefined
            for (const { checkpoint } of requests) {
              if (checkpoint.featureId !== "sgr.blink" && checkpoint.featureId !== "modes.synchronized-output") {
                throw new Error(
                  `Timed series capture is reserved for sgr.blink and modes.synchronized-output; refused ${checkpoint.featureId}`,
                )
              }
              if (checkpoint.featureId !== featureId) {
                throw new Error(`Timed series capture cannot mix ${featureId} and ${checkpoint.featureId}`)
              }
              const checked = assertCalibratedCaptureGeometry(textOrigin, checkpoint, platform)
              if (checked) calibrated = checked
            }
            const first = requests[0]!.checkpoint
            if (featureId === "sgr.blink" && !calibrated) {
              throw new Error(`${featureId} series capture requires calibrated capture geometry`)
            }
            if (!calibrated) {
              // Whole-window series (modes.synchronized-output: locate + windowComparison, no cells/pixelGeometry)
              // never demands a cell-aligned crop; pass calibrated textOrigin when present so finishCapture computes
              // windowComparison.textArea / changedInsideTextArea, and fall back to a raw-capture guard otherwise.
              const rawOrigin: NamedTextOrigin | OriginResolver =
                textOrigin ??
                (() => {
                  throw new Error(`${platform} raw series capture cannot map cells without calibrated capture geometry`)
                })
              return seriesAdapter(requests, rawOrigin)
            }
            const sentinel = calibrated.sentinel
            const source = pixelSource
            const regions = chooserRegions(first)
            const wouldAnchor =
              !sentinelUnusable && sentinel !== undefined && source !== undefined && regions.length > 0
            const measureOrigin = async (label: string): Promise<NamedTextOrigin> => {
              const prePaintMeter = createPrePaintMeter()
              let resolved: NamedTextOrigin | undefined
              const read = await readThroughSentinel({
                source: source!,
                settled: calibrated,
                prePaint: () =>
                  prePaintMeter.run(() =>
                    captureRawFrame(first.featureId, `${label}: pre-paint`, Date.now() + DEFAULT_TIMEOUT_MS),
                  ),
                capture: (resolve) =>
                  adapter.capture({ ...first, role: "control", label }, async (arg) => {
                    resolved = await resolve(arg)
                    return resolved
                  }),
                label,
                sentinel: sentinel!,
                regions,
                reading: calibrated.origin,
                cell: { width: calibrated.pixelGeometry.cellWidth, height: calibrated.pixelGeometry.cellHeight },
                ...(first.avoid ? { avoid: first.avoid } : {}),
                deadline: Date.now() + DEFAULT_TIMEOUT_MS,
              })
              frameRecord?.(withPrePaintReading(read, prePaintMeter.reading()))
              if (!resolved) throw new Error(`${label}: sentinel check returned no resolved origin`)
              return resolved
            }
            const startOrigin = wouldAnchor ? await measureOrigin("sgr.blink series start origin") : calibrated
            const verifyEndOrigin = wouldAnchor
              ? async () => {
                  const endOrigin = await measureOrigin("sgr.blink series end origin")
                  if (endOrigin.origin.x !== startOrigin.origin.x || endOrigin.origin.y !== startOrigin.origin.y) {
                    throw new Error(
                      `sgr.blink series text origin moved from (${startOrigin.origin.x},${startOrigin.origin.y}) to (${endOrigin.origin.x},${endOrigin.origin.y})`,
                    )
                  }
                }
              : undefined
            return seriesAdapter(requests, startOrigin, verifyEndOrigin)
          }
        }
        prepareCapture = async ({ source: probeSource, featureId, recordCapture, row, screenMode, screenModes }) => {
          /**
           * #37667 (@cto 6254e549 b): a calibration refusal keeps the before/solid pair it judged, in the
           * run's own artifact directory. The pair is encoded by the converter that produced every other
           * retained PNG and recorded through the same observer, so the run's blob manifest and the
           * fact's paths agree. A pair that cannot be archived says so in the fact rather than
           * disappearing: the refusal is the only record the failing run leaves.
           */
          const archiveRefusalFrames = async (
            frames: NonNullable<CaptureCalibrationRefusal["frames"]>,
          ): Promise<RefusalFrameArchive> => {
            if (!captureDirectory) {
              return { stage: frames.stage, error: "the run has no TERMINFO_CAPTURE_DIRECTORY to retain the pair in" }
            }
            const retained: Array<{ path: string; sha256: string }> = []
            try {
              mkdirSync(captureDirectory, { recursive: true, mode: 0o700 })
              const deadline = Date.now() + DEFAULT_TIMEOUT_MS
              const before =
                process.platform === "win32"
                  ? encodeRgbaPng(frames.before)
                  : await encodeFramePng(frames.before, deadline)
              const after =
                process.platform === "win32"
                  ? encodeRgbaPng(frames.after)
                  : await encodeFramePng(frames.after, deadline)
              retain(captureDirectory, before, "png", (artifact) => {
                retained.push(artifact)
                onRetained(artifact)
              })
              retain(captureDirectory, after, "png", (artifact) => {
                retained.push(artifact)
                onRetained(artifact)
              })
              return {
                stage: frames.stage,
                ...(retained[0] !== undefined && { before: retained[0].path }),
                ...(retained[1] !== undefined && { after: retained[1].path }),
              }
            } catch (error) {
              return {
                stage: frames.stage,
                error: `frame archive failed: ${error instanceof Error ? error.message : String(error)}`,
              }
            }
          }
          // 34306 AC1: the origin the rows before this one were graded against. This is the last
          // install that succeeded, not `textOrigin`, which a refused attempt clears.
          const previousOrigin = installedOrigin
          textOrigin = undefined
          activeReverseScreen = undefined
          activeAlternateScreens = undefined
          activeRowMove = undefined
          calibrationError = undefined
          pixelSource = probeSource
          frameRecord = recordCapture
          probeSource.captureGeometry = undefined
          probeSource.captureGeometryRefusal = undefined
          // 34693: returned to the batch, never installed on this preparation source: each row builds its own.
          let heldViewportReaderFor: HeldViewportReaderFor | undefined
          // Text restoration remains fatal, outside the pixel calibration refusal handling.
          await prepareTextCapture?.({ source: probeSource, featureId, recordCapture })
          const calibrateOnce = () =>
            calibrateCaptureOrigin({
              ctx: probeSource,
              pixelGeometry: reportedGeometry,
              timeoutMs: DEFAULT_TIMEOUT_MS,
              ...(chromeBand ? { chromeBand } : {}),
              collectorLaunched:
                kind === "darwinHosted" ||
                kind === "windowsHosted" ||
                // NOT terminalApp: that arm's value is unchanged by this head. The collector launches the
                // process arm; Terminal.app is asserted, not launched, here (@cto fa402ac27).
                (kind === "process" && process.platform === "darwin") ||
                (process.platform === "linux" && kind === "linux"),
              captureRaw: (label, deadline) => captureRawFrame(featureId, label, deadline),
              ...(screenMode !== undefined ? { screenMode } : {}),
              ...(screenModes !== undefined && screenModes.length > 0 ? { screenModes } : {}),
            })
          // @cto 6254e549 (a): exactly one bounded recapture, only for a changed paint outside the grid.
          // The first attempt's refusal and the pair it judged are recorded, so a retry that passes can
          // never hide the evidence that it retried; a second refusal fails exactly as one attempt did.
          let attempts = 1
          let firstRefusal: CaptureCalibrationFact["firstRefusal"]
          try {
            const calibrated = await calibrateWithOneRecapture({
              calibrate: calibrateOnce,
              archiveFrames: archiveRefusalFrames,
            })
            textOrigin = calibrated.result
            attempts = calibrated.attempts
            firstRefusal = calibrated.firstRefusal
            activeReverseScreen = textOrigin.reverseScreen
            activeAlternateScreens = textOrigin.alternateScreens
            probeSource.captureGeometry = installedGeometry(textOrigin)
            // 34306 AC1: a renewal is a fact of the run, not of one install. Carry the renewals the
            // earlier installs recorded, then add this one, so replacing `captureCalibration` here
            // never drops the renewals a later row or the hook already named.
            const carriedRenewals = captureCalibration?.renewals ?? []
            const renewals =
              row === undefined
                ? carriedRenewals
                : [
                    ...carriedRenewals,
                    previousOrigin === undefined
                      ? {
                          row,
                          from: null,
                          fromOrigin: null,
                          fromAbsent: "no earlier successful installation in this run",
                          to: textOrigin.pixelGeometry,
                          toOrigin: textOrigin.origin,
                        }
                      : {
                          row,
                          from: previousOrigin.pixelGeometry,
                          fromOrigin: previousOrigin.origin,
                          to: textOrigin.pixelGeometry,
                          toOrigin: textOrigin.origin,
                        },
                  ]
            initialOrigin ??= textOrigin.origin
            const installedCalibration: CaptureCalibrationFact = {
              outcome: "installed",
              basis: probeSource.captureGeometry.source,
              geometry: textOrigin.pixelGeometry,
              origin: textOrigin.origin,
              initialOrigin,
              rasterBasis: textOrigin.basis,
              queries,
              ...(preflightCallLog !== undefined && { preflight: CAPTURE_PREFLIGHT_LOG }),
              installCensus,
              ...(renewals.length > 0 && { renewals }),
              ...(attempts > 1 && firstRefusal !== undefined && { attempts, firstRefusal }),
            }
            captureCalibration = installedCalibration
            installedOrigin = { pixelGeometry: textOrigin.pixelGeometry, origin: textOrigin.origin }
            // 34645: the held-viewport reader, only beside the owner's viewport route on the owned window
            // this install selected. It crops the grid this calibration settled, read at each call so a
            // renewal moves it too, and takes its frames through the same recorded raw route.
            const heldWindow = captureWindow
            if (viewportScroll && heldWindow !== undefined) {
              const heldRoute = viewportScroll.route
              heldViewportReaderFor = ({ featureId: rowId, source: rowSource, record }) =>
                createHeldViewportReader({
                  featureId: rowId,
                  route: () => rowSource.viewportScroll,
                  ...(consoleSelection === "scroll" && {
                    readConsoleWindow: async () => {
                      const { readWindowsConsolePosition } = await import("./windows-console-ffi.ts")
                      return readWindowsConsolePosition()
                    },
                  }),
                  geometry: () => {
                    if (!textOrigin) return undefined
                    const { cellWidth, cellHeight, textWidth, textHeight } = textOrigin.pixelGeometry
                    const cols = textWidth / cellWidth
                    const rows = textHeight / cellHeight
                    if (!Number.isSafeInteger(cols) || !Number.isSafeInteger(rows)) return undefined
                    return {
                      origin: textOrigin.origin,
                      cell: { width: cellWidth, height: cellHeight },
                      cols,
                      rows,
                      window: `${process.platform === "linux" ? "linux" : process.platform === "win32" ? "windows" : "darwin"} window ${heldWindow}`,
                      // Warp's floating jump-to-bottom button overlays the rightmost 19 px (cols 120..122 of 123,
                      // rows 37..38) whenever scrolled up (measured in runs 52887884103 and 52899731722).
                      ...(heldRoute === WARP_WHEEL_VIEWPORT_ROUTE && {
                        excludeRightCols: Math.min(Math.max(0, cols - 12), Math.ceil(32 / cellWidth)),
                      }),
                    }
                  },
                  captureRaw: async (label, deadline, role = "control") => {
                    const { result, decoded } = await adapter.captureRaw({ featureId: rowId, role, label }, deadline)
                    record(result)
                    return { recorded: result.frame, decoded }
                  },
                  ...(adapter.acquireRaw && {
                    acquireRaw: async (label, deadline, role = "control") => {
                      const acquired = await adapter.acquireRaw!({ featureId: rowId, role, label }, deadline)
                      return {
                        decoded: acquired.decoded,
                        supportsRedactedCommit: acquired.supportsRedactedCommit,
                        discard: acquired.discard,
                        ...(acquired.writeRedacted && {
                          writeRedacted: async (overrideDecoded: CapturedFrame) => {
                            const staged = await acquired.writeRedacted!(overrideDecoded)
                            return {
                              recorded: staged.result.frame,
                              storedPath: staged.storedPath,
                              createdByThisWrite: staged.createdByThisWrite,
                              readBackFromDisk: staged.readBackFromDisk,
                              finalize: () => {
                                staged.finalize()
                                record(staged.result)
                              },
                              rollback: staged.rollback,
                            }
                          },
                        }),
                        commit: async () => {
                          const result = await acquired.commit()
                          record(result)
                          return { recorded: result.frame, decoded: acquired.decoded }
                        },
                      }
                    },
                  }),
                  mark: currentTTYTraceMark,
                  // One wheel step takes 2.2 s on Warp, and the way back to the bottom is three (run 53047560961).
                  timeoutMs: heldRoute === WARP_WHEEL_VIEWPORT_ROUTE ? 15_000 : DEFAULT_TIMEOUT_MS,
                })
            }
            /**
             * 33774: a row that writes RIS re-lays-out a block terminal's window (Warp: every absolute
             * row 35 lower, footprint unchanged), so the probe asks for the origin again instead of
             * refusing the frame as moved. Calibration paints the whole grid, which is why the caller
             * re-writes its frame afterwards; this hook only re-measures and publishes the reading,
             * and it reuses the same pre-flight arm so one calibration authority exists per run.
             */
            probeSource.renewCaptureGeometry = async (row) => {
              if (textOrigin === undefined) {
                throw new Error("a renewal was asked before any origin was installed")
              }
              // Read before the re-measure: this is the origin the rows before this one were graded
              // against, and the pair is what a reader needs to place the renewal in run order.
              const from = textOrigin.pixelGeometry
              const fromOrigin = textOrigin.origin
              // #34932 item 3: the previous origin's reverse witness is gone before the re-measure, so a
              // renewal that refuses leaves the mode unavailable rather than readable from a moved origin.
              activeReverseScreen = undefined
              activeAlternateScreens = undefined
              activeRowMove = undefined
              if (
                probeSource.captureGeometry?.reverseSentinel !== undefined ||
                probeSource.captureGeometry?.alternateScreens !== undefined
              ) {
                const {
                  reverseSentinel: _previousOrigin,
                  alternateScreens: _previousAlt,
                  ...normal
                } = probeSource.captureGeometry
                probeSource.captureGeometry = normal
              }
              const reflow = row === "extensions.reflow" && (muxSubject?.id === "tmux" || muxSubject?.id === "screen")
              textOrigin = await calibrateCaptureOrigin({
                ctx: probeSource,
                pixelGeometry: reflow ? undefined : reportedGeometry,
                timeoutMs: DEFAULT_TIMEOUT_MS,
                ...(chromeBand ? { chromeBand } : {}),
                collectorLaunched:
                  kind === "darwinHosted" ||
                  kind === "windowsHosted" ||
                  (kind === "process" && process.platform === "darwin") ||
                  (process.platform === "linux" && kind === "linux"),
                // Linux binds a resized window to the feature that requested the resize.
                // Keep this witness in the calibration recorder but acquire it under that owner.
                captureRaw: (label, deadline) => captureRawFrame(reflow ? row : featureId, label, deadline),
              })
              // #34932 item 3: a renewal runs inside the asking row's wall, so it re-measures the normal
              // paint only and leaves the reverse witness explicitly unavailable. The row after a renewing
              // row prepares again in full, under the declared requirement, outside any row's wall.
              if (screenMode !== undefined) {
                activeReverseScreen = {
                  status: "unavailable",
                  reason: `the ${screenMode} screen paint is not re-witnessed by an in-row renewal (${row}); the next preparation witnesses it again`,
                }
              }
              const renewedAltModes = (screenModes ?? []).filter(
                (mode): mode is import("@terminfo/probe-defs").AlternateScreenMode =>
                  mode === "alternate-1049" || mode === "alternate-47",
              )
              if (renewedAltModes.length > 0) {
                activeAlternateScreens = Object.fromEntries(
                  renewedAltModes.map((mode) => [
                    mode,
                    {
                      status: "unavailable" as const,
                      reason: `the ${mode} screen is not re-witnessed by an in-row renewal (${row}); the next preparation witnesses it again`,
                    },
                  ]),
                )
              }
              const installed = installedGeometry(textOrigin)
              probeSource.captureGeometry =
                activeAlternateScreens !== undefined
                  ? {
                      ...installed,
                      alternateScreens: Object.fromEntries(
                        (
                          Object.entries(activeAlternateScreens) as Array<
                            [import("@terminfo/probe-defs").AlternateScreenMode, AlternateScreenWitness | undefined]
                          >
                        )
                          .filter(
                            (
                              entry,
                            ): entry is [import("@terminfo/probe-defs").AlternateScreenMode, AlternateScreenWitness] =>
                              entry[1] !== undefined,
                          )
                          .map(([mode, witness]) => [
                            mode,
                            witness.status === "unavailable"
                              ? { status: "unavailable" as const, reason: witness.reason }
                              : { status: "witnessed" as const, sentinel: witness.sentinel, origin: witness.origin },
                          ]),
                      ),
                    }
                  : installed
              // The hook is an install too: it moves the live origin, so a preparation that follows
              // it must read the origin the hook left, not the one before the hook ran (#34306).
              installedOrigin = { pixelGeometry: textOrigin.pixelGeometry, origin: textOrigin.origin }
              ;(installedCalibration.renewals ??= []).push({
                row,
                from,
                fromOrigin,
                to: textOrigin.pixelGeometry,
                toOrigin: textOrigin.origin,
              })
              return probeSource.captureGeometry
            }
          } catch (cause) {
            const error = cause instanceof Error ? cause : new Error(String(cause))
            const causes: NonNullable<CaptureCalibrationFact["causes"]> = []
            const seen = new Set<Error>()
            for (
              let current: unknown = error;
              current instanceof Error && !seen.has(current);
              current = current.cause
            ) {
              seen.add(current)
              causes.push({
                name: current.name,
                message: current.message,
                ...("captureCommand" in current ? { captureCommand: current.captureCommand } : {}),
              })
            }
            // A native capture command can fail before the raster is installed.
            // Retain its primary cause and secondary restoration failure while
            // each affected row names the existing no-adapter outcome.
            const darwinCommandFailure =
              process.platform === "darwin" && causes.some((cause) => cause.captureCommand !== undefined)
            const outsideRefusal = paintOutsideGridRefusal(error)
            if (error.name !== "CaptureCalibrationRefused" && !darwinCommandFailure && outsideRefusal === undefined) {
              throw error
            }
            calibrationError = error
            probeSource.captureGeometryRefusal = error.message
            // Read from the error, never a second export: this module is mocked with calibrateCaptureOrigin alone.
            const refusalSource = outsideRefusal ?? (error as Partial<CaptureCalibrationRefusal>)
            const refusalDetail = refusalSource.detail
            const refusalFramePair = refusalSource.frames
            const refusalFrames =
              refusalFramePair === undefined ? undefined : await archiveRefusalFrames(refusalFramePair)
            // 34306 AC1: a refusal names no origin, but the renewals the run already asked for stay
            // facts of the run, so a later install still reports them in run order.
            const refusalRenewals = captureCalibration?.renewals ?? []
            captureCalibration = {
              outcome: "refused",
              queries,
              ...(preflightCallLog !== undefined && { preflight: CAPTURE_PREFLIGHT_LOG }),
              ...(initialOrigin !== undefined && { initialOrigin }),
              refusal: error.message,
              ...(refusalDetail !== undefined && { refusalDetail }),
              ...(refusalFrames !== undefined && { refusalFrames }),
              ...(attempts > 1 && firstRefusal !== undefined && { attempts, firstRefusal }),
              causes,
              installCensus,
              ...(refusalRenewals.length > 0 && { renewals: refusalRenewals }),
            }
          }
          const prove = proveClicks
          if (prove && textOrigin) {
            proveClicks = undefined
            const { readInjected } = probeSource
            if (!readInjected) throw new Error("a hosted run has no reader for its own clicks")
            const { cellWidth, cellHeight, textWidth, textHeight } = textOrigin.pixelGeometry
            const fact = await prove(
              {
                write: (text) => probeSource.write(text),
                queryCursorPosition: () => probeSource.queryCursorPosition(),
                readInjected,
                query: (seq, pat, timeoutMs) => probeSource.query(seq, pat, timeoutMs),
              },
              {
                origin: textOrigin.origin,
                cell: { width: cellWidth, height: cellHeight },
                cols: Math.floor(textWidth / cellWidth),
                rows: Math.floor(textHeight / cellHeight),
              },
            )
            inputInstallFact = `${inputInstallFact ?? "installed"}; ${fact}`
            process.stderr.write(`collector.inputInstall ${fact}\n`)
          }
          return heldViewportReaderFor && { heldViewportReaderFor }
        }
      }
      preflightPixelCapture = async () => {
        const queries: CaptureCalibrationQuery[] = []
        // #30932 S1: the pre-flight runs through the recorder once, under its own key, so its replies
        // are a replayable call log beside the paint log rather than only this side list. It is
        // recorded only because it ran; a renewal reuses this report and refers to this one log.
        const traceQueries: TTYQueryTrace[] = []
        const traceEvents: TTYTraceEvent[] = []
        const report = await withTTYQueryTrace(
          traceQueries,
          traceEvents,
          () =>
            queryPixelGeometry({
              queryWithSentinelOutcome: async (sequence, pattern, timeoutMs) => {
                const outcome = await queryWithSentinelOutcome(sequence, pattern, timeoutMs)
                queries.push({
                  sequence,
                  reason: outcome.reason,
                  raw: outcome.raw,
                  rawBase64: outcome.rawBase64,
                  match: outcome.match,
                })
                return outcome
              },
            }),
          {
            onLog(log) {
              preflightCallLog = JSON.stringify(log)
            },
          },
        )
        if ("missing" in report) {
          // Only the terminal's OWN answer may complete as a no-capture run (@cto, 28785 REVISE
          // rounds 1-2). A TIMEOUT - nothing answered at all, DA1 included - is a property of THIS
          // run, never of the terminal, so the batch aborts loudly, by name, carrying the replies it
          // read: the failure itself is evidence, and the run is repeated. A sentinel is NOT this
          // case: tty.ts measures it as DA1 answered and then silence, the terminal's own negative,
          // so it completes below as a named refusal.
          if (report.transient) {
            const read = queries
              .map((query) => `${query.sequence} = ${query.reason} (${JSON.stringify(query.raw)})`)
              .join("; ")
            const error = new Error(
              `${platform} capture calibration could not be measured: ${report.missing}. A needed reply timed out, so REPEAT THE RUN. Replies read: ${read}`,
            )
            error.name = "TerminalGeometryUnmeasurable"
            throw error
          }
          // An intrinsic missing report is not a missing measurement: the existing calibration
          // now measures the complete raster. A transient query failure still aborts above.
          installCapture(undefined, queries)
          return
        }
        // Windows Terminal answers with the fixed 10x20 cell of its Sixel emulation, never the size on screen
        // (microsoft/terminal v1.25.3131.0, SixelParser::CellSizeForLevel), so only the picture tells it.
        installCapture(terminal.name === "windows-terminal" ? undefined : report.geometry, queries)
      }
    }
    /**
     * Bind OS-level injection to the owned app window (#33574). A missing helper, a missing
     * Accessibility grant or a key that does not come back through the app's own TTY names the
     * refusal on this run and installs nothing: no probe may read a row this runner never delivered.
     */
    /**
     * One installer, two routes: an owned host (keys and pointer into the asserted window and tab) or keys only
     * into the window a hosted capture install selected (34313). The caller decides what the fixture becomes.
     */
    /**
     * The same-TTY self-test both OS input installs share: post the key through the fresh adapter and
     * return what the run's own TTY echoed, matching only the self-test keys in `pattern`.
     */
    const echoSelfTest =
      (pattern: RegExp) =>
      async (inject: () => Promise<void>, read: "raw" | "cooked" = "cooked"): Promise<string | null> => {
        // Windows asks for raw: its console's cooked read is line input and returns nothing before Enter (#30723).
        if (read === "raw") {
          if (!process.stdin.isTTY) {
            throw new Error("the collector's stdin is not a console, so no posted key can be read back in raw mode")
          }
          const echoed = await withRawMode(() => readResponse(pattern, 2500, inject))
          return echoed === null ? null : echoed.join("")
        }
        // The app echoes a typed key only in cooked mode, so this read stays out of raw mode -
        // and it must restore the flowing state that withRawMode's lease restores, or the
        // collector holds the launcher's poll open long after its run.json (run 43102072805).
        try {
          const echoed = await readResponse(pattern, 2500, inject)
          return echoed === null ? null : echoed.join("")
        } finally {
          if (process.stdin.isTTY && process.stdin.readableFlowing === true) process.stdin.pause()
        }
      }
    let darwinColorScheme: DarwinColorSchemeSwitcher | undefined
    let darwinColorSchemeRefusal: string | undefined
    let darwinFontVerifier: DarwinFontLigatureVerifier | undefined
    let darwinFontVerifierRefusal: string | undefined
    let windowsFontVerifier: WindowsFontLigatureVerifier | undefined
    let windowsFontVerifierRefusal: string | undefined
    const installDarwinInput = async (
      terminal: OwnedTerminal,
      owned: { windowId?: number; windowTty?: string },
      route: "ownedHost" | "keysOnly" | { refused: string } = "ownedHost",
    ): Promise<{ input: InputFixture } | { refusal: string }> => {
      const refuse = (reason: string) => {
        inputInstallFact = `refused: ${reason}`
        out.write(`input not installed: ${reason}\n`)
        // The collector's stdout is the measured terminal, so a refusal kept only there never
        // reaches the artifact. stderr lands in collector.log and rawReplies in run.json.
        process.stderr.write(`collector.inputInstall refused: ${reason}\n`)
        return { refusal: reason }
      }
      // #48439: a route its caller already refused never reaches the helper, the signing lease or the adapter, so
      // the key cells read one named refusal instead of a fixture that would have proved less than it claimed.
      if (typeof route !== "string") return refuse(route.refused)
      const appPid = terminal.appPid
      if (!appPid) return refuse(`the verified ${kind} terminal has no measured app PID`)
      let helper: ReturnType<typeof buildDarwinInputHelper> | undefined
      try {
        // Fresh staged build remains in the run; owned input executes its verified signed copy at
        // the fixed user path under a lease retained through collector teardown (35130 CTO GO).
        const helperPath = ownedHostHelperPath(process.env[DARWIN_INPUT_HELPER_ENV], () => {
          if (!captureDirectory) {
            throw new Error("macOS input builds its helper in the run directory, and this run has none")
          }
          helper = buildDarwinInputHelper(
            join(SOURCE_ROOT, "native", "darwin-input", "main.swift"),
            join(dirname(captureDirectory), "darwin-input-helper"),
            route === "ownedHost"
              ? {
                  directory: join(homedir(), "Library", "Application Support", "terminfo.dev", "owned-mac-input"),
                  identity: process.env[DARWIN_INPUT_SIGNING_IDENTITY_ENV],
                  report: (evidence) => {
                    darwinInputBuildEvidence = JSON.stringify(evidence)
                    process.stderr.write(`collector.inputHelperBuild ${darwinInputBuildEvidence}\n`)
                  },
                }
              : undefined,
          )
          return helper.path
        })
        if (helperPath) darwinInputHelperPath = helperPath
        // #30723 (@cpo/term, runs L, M, N and O): the collector writes no Accessibility row on any route. Every one
        // of those runs recorded `databases=[]` here — the write never landed — and `accessibility=true` before the
        // app started, because the job's grant step writes the measured app's row before it launches it, which is
        // the one order macOS honours (run 51663893989 wrote it mid-run and read back 0). So the row is the job's,
        // and this route records that instead of claiming a grant it did not make: an owned Mac and a kept machine
        // have no job above them at all, and a hosted one has already been granted to by the time the app exists.
        if (route === "keysOnly" && helperPath) {
          darwinInputGrantEvidence = JSON.stringify({
            granted: false,
            reason:
              "the collector writes no Accessibility row: the job's grant step writes the measured app's row " +
              "before the app starts (#30723)",
            runnerEnvironment: process.env.RUNNER_ENVIRONMENT ?? null,
            githubActions: process.env.GITHUB_ACTIONS ?? null,
          })
          // Logged where the row it describes would have been written: a hosted run. Everywhere else the record
          // above rides in run.json's rawReplies and no line is added to a collector log that has none today.
          const hosted = process.env.RUNNER_ENVIRONMENT === "github-hosted" && process.env.GITHUB_ACTIONS === "true"
          if (hosted) process.stderr.write(`collector.inputAppGrant ${darwinInputGrantEvidence}\n`)
        }
        const installed = await createDarwinInput({
          appPid,
          appName: terminal.hostedAppId ?? kind ?? "macOS app",
          helperPath,
          // The owner assertion names the run's own window and tab; a hosted capture names only its window.
          ...owned,
          ...(route === "ownedHost" ? { ownedHost: true } : { keysOnly: true }),
          ...(route === "keysOnly" && kind === "darwinHosted" && { pointer: (prove) => (proveClicks = prove) }),
          ...(route === "keysOnly" && kind === "darwinHosted" && { resized: (size) => darwinCaptureResize?.(size) }),
          log: (line) => process.stderr.write(`collector.input ${line}\n`),
          // Both self-test probes post a printable key and expect its echo; the pattern covers
          // exactly those two (z, then x by bare keycode), so unrelated traffic cannot satisfy it.
          selfTest: echoSelfTest(/[zx]/),
          report: (fact) => {
            inputInstallFact = `installed: ${fact}`
            out.write(`${fact}\n`)
            process.stderr.write(`collector.inputInstall ${fact}\n`)
          },
        })
        disposeDarwinInputHelper = helper?.dispose
        return { input: installed }
      } catch (error) {
        helper?.dispose()
        // #34529 Piece 17(c): on a GitHub-hosted Mac, a helper that fails to build ends the run immediately
        // with non-zero status and the compiler's first error line; on a kept Mac, nothing changes.
        if (error instanceof DarwinInputHelperBuildError && isHostedGitHubDarwin(process.env, process.platform)) {
          const summary = `macOS input helper build failed: ${error.firstErrorLine}`
          inputInstallFact = `refused: ${summary}`
          process.stderr.write(`collector.inputInstall fatal: ${summary}\n`)
          throw new DarwinInputHelperBuildError(summary, error.firstErrorLine, { cause: error })
        }
        return refuse(error instanceof Error ? error.message : String(error))
      }
    }
    const windowsInputMode = process.env[WINDOWS_INPUT_ENV]
    // The launch receipt's version. Detection can name another installed Windows Terminal (run 52877649252).
    const appVersion = process.env.TERMINFO_TARGET_VERSION || undefined
    const consoleNames =
      kind === "windowsHosted" && terminal.name === "conhost" ? conhostInputSelection(options.ids) : undefined
    // The clipboard tests have their own switch: the job sets it only after it has emptied the machine's clipboard.
    const consoleSelection =
      windowsInputMode === (consoleNames === "clipboard" ? "conhost-clipboard" : "conhost") ? consoleNames : undefined
    let ownedConsole: OwnedConsole | undefined
    const consoleStop = consoleSelection ? new AbortController() : undefined
    let consoleCapture: Awaited<ReturnType<typeof createWindowsCapture>> | undefined
    let windowsTitle: (() => string) | undefined
    const installWindowsHostedInput = async (terminal: OwnedTerminal): Promise<InputFixture | undefined> => {
      const record = (fact: string, screen: boolean) => {
        inputInstallFact = fact
        if (screen) out.write(`input not installed: ${fact.replace(/^refused: /, "")}\n`)
        process.stderr.write(`collector.inputInstall ${fact}\n`)
        return undefined
      }
      const consoleWindow =
        consoleStop && terminal.hostedAppId === "conhost" ? consoleCapture?.consoleWindow : undefined
      if (windowsInputMode?.startsWith("conhost") && !consoleWindow) {
        return record("refused: classic console input needs its captured window and a selection of input tests", true)
      }
      if (!consoleWindow && windowsInputMode !== "1") {
        return record(
          `not installed: ${WINDOWS_INPUT_ENV} is not 1, so hosted Windows input is switched off for this run ` +
            "(windows-measurement windows_input=false, #30723)",
          false,
        )
      }
      if (!consoleWindow && terminal.hostedAppId !== "windows-terminal") {
        return record(
          `refused: no Windows input route for ${terminal.hostedAppId ?? "this app"}; only Windows Terminal's TermControl is bound (#30723)`,
          true,
        )
      }
      const pid = consoleWindow?.ownerPid ?? terminal.appPid
      if (!pid) return record("refused: the verified Windows window has no owner PID", true)
      try {
        if (consoleSelection === "scroll") {
          if (!consoleWindow || !consoleStop || !terminal.viewportKeys) {
            return record("refused: scrolling needs the owned console on build 10.0.26100.34029", true)
          }
          const { loadWin32InputOs } = await import("./windows-user32.ts")
          const { readWindowsConsolePosition } = await import("./windows-console-ffi.ts")
          const scroll = consoleScrollInput({
            pid,
            consoleWindow: { ...consoleWindow, lost: consoleStop },
            os: loadWin32InputOs(),
            readConsole: () => readWindowsConsolePosition(),
          })
          viewportScroll = viewportScrollRoute(terminal.viewportKeys, { input: scroll })
          return record(`installed: ${viewportScroll.route}`, false)
        }
        const installed = await installWindowsInput({
          pid,
          appVersion,
          ...(consoleWindow && consoleStop && { consoleWindow: { ...consoleWindow, lost: consoleStop } }),
          ...(consoleWindow && consoleSelection === "pointer" && { pointer: (prove) => (proveClicks = prove) }),
          selfTest: echoSelfTest(consoleWindow ? /^z$/ : /z/),
          report: (fact) => {
            inputInstallFact = `installed: ${fact}`
            out.write(`${fact}\n`)
            process.stderr.write(`collector.inputInstall ${fact}\n`)
          },
        })
        if (consoleSelection === "clipboard" && consoleWindow && consoleStop) {
          const { loadWin32ClipboardOs, loadWin32InputOs } = await import("./windows-user32.ts")
          ownedConsole = {
            hwnd: consoleWindow.hwnd,
            os: loadWin32ClipboardOs(),
            assertOwned: consoleWindow.assertOwned,
            step: consoleStep({ pid, os: loadWin32InputOs(), consoleWindow: { ...consoleWindow, lost: consoleStop } }),
          }
        }
        if ((consoleSelection === "keys" || consoleSelection === "pointer") && consoleWindow && consoleStop) {
          const { loadWin32InputOs } = await import("./windows-user32.ts")
          const owned = { ...consoleWindow, lost: consoleStop }
          return { ...installed, ...consoleWindowInput({ pid, os: loadWin32InputOs(), consoleWindow: owned }) }
        }
        return installed
      } catch (error) {
        consoleStop?.signal.throwIfAborted()
        return record(`refused: ${error instanceof Error ? error.message : String(error)}`, true)
      }
    }
    let darwinTitleRead: TermProbeSource["readTitle"]
    const readDarwinTitle = async (): Promise<string> => {
      const read = darwinTitleRead
      if (!read) throw new Error("Darwin window title read has no installed capture owner")
      const title = await read()
      if (darwinTitleRead !== read) throw new Error("Darwin window title capture owner changed during read")
      return title
    }
    const installDarwinCapture = async (terminal: OwnedTerminal) => {
      darwinTitleRead = undefined
      const nativeEditorRead = ["cursor", "com.microsoft.VSCode"].includes(terminal.hostedAppId ?? "")
      const nativeAppRead = nativeEditorRead || terminal.hostedAppId === "cmux"
      if (!captureDirectory) {
        captureInstallationRefusal = `Verified ${kind} screenshot capture requires TERMINFO_CAPTURE_DIRECTORY to retain its evidence`
        return
      }
      const appPid = terminal.appPid
      if (!appPid) throw new Error(`Verified ${kind} terminal has no measured app PID for capture`)
      // Main's structure: a pixel adapter stays primary, and the text recipe is a per-app
      // qualification on top of it. A native app read (nativeEditorRead, or the cmux hosted app)
      // installs no text capture: that app's own capture is primary.
      if (!nativeEditorRead && terminal.textRecipe && (kind === "darwinHosted" || kind === "terminalApp")) {
        installTextCapture(terminal)
      }
      const owner = kind === "process" ? options.processOwner : undefined
      const windowTitleToken =
        owner?.provider === "cli-process" &&
        owner.basis?.kind === "marker" &&
        owner.basis.marker.value === `warp://launch/terminfo-${owner.launchRunId}`
          ? `tfi-${owner.launchRunId}`
          : undefined
      if (windowTitleToken !== undefined) {
        // Ownership and the worker's output TTY have already been verified by createOwnedTerminal.
        if (out.errored) throw out.errored
        await new Promise<void>((resolve, reject) => {
          out.write(`\x1b]2;${windowTitleToken}\x07`, (error) => {
            if (error) reject(out.errored ?? error)
            else resolve()
          })
        })
      }
      const darwinCapture = await createDarwinCapture(captureDirectory, {
        appPid,
        expectedWindowId: terminal.expectedWindowId,
        windowSelection: terminal.captureWindowSelection ?? "unique",
        ...(windowTitleToken !== undefined && { windowTitleToken }),
        // The title callback shares this exact owner. Hosted declaration refusals are checked by
        // OwnedTerminal before calling it, so those subjects never request a title census.
        onRetained,
      })
      darwinTitleRead = darwinCapture.readTitle
      // #30723 rev 2 (@cto 914b7e68): keys-only input also targets the window the capture install selected, so the
      // id is kept for a hosted run with no viewport route; the pixel route still declares it only when qualified.
      darwinCaptureWindowId = darwinCapture.installCensus.window.id
      darwinInitialOtherWindowIds = darwinCapture.installCensus.ownedWindows
        .map((w) => w.window.id)
        .filter((id) => Number.isSafeInteger(id) && id > 0 && id !== darwinCaptureWindowId)
      darwinCaptureResize = darwinCapture.ownResize
      if (nativeAppRead) nativeAppCapture = async (checkpoint) => (await darwinCapture.captureRaw(checkpoint)).result
      installPixelCapture(
        darwinCapture,
        darwinCapture.installCensus,
        terminal.captureChromeBand,
        terminal.viewportKeys ? String(darwinCapture.installCensus.window.id) : undefined,
      )
    }
    const installWindowsCapture = async (terminal: OwnedTerminal) => {
      if (!captureDirectory) {
        captureInstallationRefusal = `Verified ${kind} screenshot capture requires TERMINFO_CAPTURE_DIRECTORY to retain its evidence`
        return
      }
      const appPid = terminal.appPid
      if (!appPid) throw new Error(`Verified ${kind} terminal has no measured app PID for capture`)
      const windowsCapture = await createWindowsCapture(captureDirectory, {
        appPid,
        ...(terminal.consoleWindow !== undefined && { consoleHwnd: BigInt(terminal.consoleWindow) }),
        assertTerminalOwned: async () => {
          await terminal.readGeometry()
        },
        onRetained,
      })
      windowsTitle = windowsCapture.readTitle
      if (windowsCapture.consoleWindow) consoleCapture = windowsCapture
      installPixelCapture(windowsCapture, undefined, undefined, windowsCapture.windowId)
    }
    if (captureDirectory && process.platform === "linux") {
      if (!executable) throw new Error("Configured Linux capture lacks measured executable")
      const linuxCapture = await createLinuxCapture(captureDirectory, executable, onRetained)
      installPixelCapture(linuxCapture, undefined, undefined, linuxCapture.windowId)
      captureSettleMs = linuxCapture.settleMs
      captureDuringSettle = linuxCapture.writesDuringSettle ? true : undefined
      input = await createLinuxInput(executable, { onResizeWindow: linuxCapture.declareWindowSize })
    } else if (provenancePath) {
      // A controlled Linux run with no capture directory cannot make a frame, so a probe that needs
      // one must fail BY NAME in its own result instead of reaching an absent callback (27875).
      // The stub is installed ONLY here: every other run keeps no capture callback at all, so the
      // probes' own absence branches (cursor, erase, charsets, helpers) still decide those rows
      // exactly as they do today, and no non-container row changes.
      capture = frameUnavailableCapture()
    }
    let ownedTerminal: OwnedTerminal | undefined
    let clipboard: OwnedTerminal["clipboard"]
    let attachment: OwnedTerminal["muxAttachmentProof"]
    let batch: Awaited<ReturnType<typeof runProbeBatch>>
    try {
      if (kind === "linux") {
        if (!clipboardReceipt || !executable) throw new Error("Owned clipboard receipt lacks measured executable")
        ownedTerminal = await createOwnedTerminal({
          onRetained,
          captureRunId,
          out,
          expectedLaunchRunId: process.env.TERMINFO_RUN_ID ?? "",
          linux: { receiptPath: clipboardReceipt, executable },
        })
        // 34632: xterm's viewport steps reach the held-view rows through the same handoff the Darwin arm uses (34313).
        // The route applies from the qualified subject, so nothing here can invent keys for an unqualified run; the
        // XTEST adapter installed above is what it presses. A run whose adapter was not installed keeps the route and
        // names the missing apparatus on every press instead of dropping back to no pane read.
        const viewportKeys = ownedTerminal.viewportKeys
        if (
          viewportKeys?.route === LINUX_KITTY_HOLD_ROUTE &&
          (JSON.stringify(selectedIds) !== process.env.TERMINFO_PROBE_IDS ||
            selectedIds.length !== 1 ||
            selectedIds[0] !== "scrollback.viewport-hold-output")
        ) {
          throw new Error("The hidden-scrollbar Kitty window can only measure held output")
        }
        if (
          viewportKeys?.route === LINUX_GHOSTTY_1_4_VIEWPORT_ROUTE &&
          JSON.stringify(selectedIds) !== process.env.TERMINFO_PROBE_IDS
        ) {
          throw new Error("The hidden-scrollbar Ghostty window can only measure its original history selection")
        }
        if (viewportKeys) {
          viewportScroll = viewportScrollRoute(
            viewportKeys,
            input === undefined
              ? { refusal: "the Linux input adapter was not installed for this run" }
              : { input: viewportKeyInput(viewportKeys.route, input) },
          )
        }
      } else if (kind === "terminalApp") {
        if (!options.terminalAppOwner) throw new Error("Owned Terminal.app collection lacks owner assertion")
        ownedTerminal = await createOwnedTerminal({
          onRetained,
          captureRunId,
          out,
          expectedLaunchRunId: options.expectedLaunchRunId ?? process.env.TERMINFO_RUN_ID ?? "",
          terminalApp: options.terminalAppOwner,
        })
        await installDarwinCapture(ownedTerminal)
        // An owned Mac: keys only, posted to Terminal's pid into the asserted window (@cto 60e39dfc).
        const installed = await installDarwinInput(ownedTerminal, {
          windowId: options.terminalAppOwner.windowId,
          windowTty: options.terminalAppOwner.tabTty,
        })
        if ("input" in installed) input = installed.input
      } else if (kind === "process") {
        if (!options.processOwner) throw new Error("Owned process collection lacks owner assertion")
        ownedTerminal = await createOwnedTerminal({
          onRetained,
          captureRunId,
          out,
          expectedLaunchRunId: options.expectedLaunchRunId ?? process.env.TERMINFO_RUN_ID ?? "",
          process: options.processOwner,
          readDarwinTitle,
          ...(muxSubject && outerApp && { darwinMux: { subject: muxSubject, outerApp } }),
          darwinPreflight: !muxSubject,
        })
        await installDarwinCapture(ownedTerminal)
        // #30723 (@cto PROCEED, 24 Dec): the rented Mac installed capture and no input, so its click, wheel and
        // key cells had no fixture at all — not even a per-cell refusal. It installs over the window the capture
        // just bound, and records the run's tab tty. A run whose capture bound no window refuses by name, so a
        // press reads as a named apparatus failure, never as a terminal negative.
        // What that tty proves depends on the route, and the difference is not cosmetic (@cto 2b373a97): on the
        // keys-only route it goes on the install record only, and each key is proven against the window the capture
        // selected, once per post, which holds for a machine with one window and one tab and would not hold where a
        // second tab can open; on the owned route it is sent as tabTty and the helper proves the selected tab
        // through Terminal.app only.
        // #30723 (@cto PROCEED, 24 Dec, change 2b): the route follows the identity the machine actually holds.
        // A machine with no signing identity — GitHub's hosted Mac — takes the keys-only route: no certificate,
        // no publication lease and no TCC write, and every pointer verb refuses by name. Where the identity is
        // set, the owned route runs the full fixture with its lease. Choosing by the identity means an owned Mac's
        // later (a), behind D349, needs no code change here — for Terminal.app: setting the variable is the whole
        // switch.
        const signingIdentity = process.env[DARWIN_INPUT_SIGNING_IDENTITY_ENV]?.trim() ?? ""
        // #48439 (@cto 7ebb72d0, 24 Dec): (a) has no per-program way to ask for the selected tab short of one
        // adapter each for iTerm2, Kitty and cmux, for a route that waits behind D349 — so with an identity set, a
        // program that is not Terminal.app refuses the key cells BY NAME here, before the install. Never quietly
        // keys-only: on a machine we keep a second tab may be open, and that is the one case keys-only's
        // window-per-post proof cannot see. The program is resolved where the repo resolves it, not read again.
        const ownedProgram = resolveOwnedAppId({
          platform: process.platform,
          hostedAppId: ownedTerminal.hostedAppId,
          launcherAppId: process.env.TERMINFO_TARGET_ID,
        })
        const installedInput = await installDarwinInput(
          ownedTerminal,
          {
            ...(darwinCaptureWindowId === undefined ? {} : { windowId: darwinCaptureWindowId }),
            windowTty: options.processOwner.tty,
          },
          signingIdentity === ""
            ? "keysOnly"
            : ownedProgram === "terminal-app"
              ? "ownedHost"
              : {
                  refused: `the owned route can prove the tab only in Terminal.app, and this run's program is ${ownedProgram ?? "not recorded"} (#48439)`,
                },
        )
        if ("input" in installedInput) input = installedInput.input
      } else if (kind === "darwinHosted") {
        if (!hostedReceipt) throw new Error("Owned Darwin hosted terminal requires a github-hosted-runner receipt")
        ownedTerminal = await createOwnedTerminal({
          onRetained,
          captureRunId,
          out,
          expectedLaunchRunId: process.env.TERMINFO_RUN_ID ?? "",
          darwinHosted: { receiptPath: hostedReceipt },
          readDarwinTitle,
          appSemanticCapture: async (featureId, phase) => {
            if (!nativeAppCapture) throw new Error("Native App read has no owned-window screenshot adapter")
            return nativeAppCapture({
              featureId,
              role: phase === "target" ? "target" : "control",
              label: `Native App ${phase}`,
            })
          },
        })
        assertHostedIdentity(terminal.name, ownedTerminal, "Darwin")
        await installDarwinCapture(ownedTerminal)
        // 34313: the route applies from the qualified subject (owned-terminal.ts viewportKeys), so a failed keys-only
        // install keeps the route and makes every press a named apparatus failure, never a fall back to "no pane read".
        // #30723 rev 2 (@cto 914b7e68): keys-only installs with or without a viewport route, and the install's own
        // fixture is the run's input, so a hosted run's key rows measure instead of getting nothing.
        const viewportKeys = ownedTerminal.viewportKeys
        // #37249: a route that performs its own steps carries its own key fixture. That fixture is the route's — the
        // subject types it as injectKey only — and never the run's `input`, which the pointer verbs need too; handing
        // it over made pointer rows fail "injectClick is not a function" and Ghostty's key rows "not a viewport action".
        // #30723: the fixture a route carries is the route's for scroll, and it is not a key install. Treating it as one
        // is why Ghostty, whose scroll route has its own fixture, ran every key row with no key input at all and ended
        // "The terminal stored the setting; no key was pressed" on the rented Mac. Keys are installed for the run
        // whether or not a scroll route exists; a refusal here keeps that route exactly as #37249 left it and names the
        // missing apparatus on every press, so the key rows still never read as a terminal negative.
        const installed = await installDarwinInput(
          ownedTerminal,
          darwinCaptureWindowId === undefined ? {} : { windowId: darwinCaptureWindowId },
          "keysOnly",
        )
        if ("input" in installed) input = installed.input
        if (!muxSubject && selectedIds.includes("modes.color-scheme-reporting")) {
          const switcherResult = createDarwinColorSchemeSwitcher({ helperPath: darwinInputHelperPath })
          if (switcherResult.status === "ready") {
            darwinColorScheme = switcherResult.switcher
          } else {
            darwinColorSchemeRefusal = switcherResult.reason
          }
        }
        if (
          !muxSubject &&
          selectedIds.includes("extensions.font-ligatures") &&
          process.env.TERMINFO_LIGATURE_FONT_TTF
        ) {
          const verifierResult = createDarwinFontLigatureVerifier({
            helperPath: darwinInputHelperPath,
            ttfPath: process.env.TERMINFO_LIGATURE_FONT_TTF,
            expectedSha256: process.env.TERMINFO_LIGATURE_FONT_SHA256,
            appId: measuredTerminal.name,
          })
          if (verifierResult.status === "ready") {
            darwinFontVerifier = verifierResult.verifier
          } else {
            darwinFontVerifierRefusal = verifierResult.reason
          }
        }
        if (viewportKeys !== undefined) {
          viewportScroll = viewportScrollRoute(
            viewportKeys,
            viewportKeys.input !== undefined
              ? { input: viewportKeys.input }
              : "input" in installed
                ? {
                    input:
                      viewportKeys.route === WARP_WHEEL_VIEWPORT_ROUTE
                        ? viewportWheelInput(installed.input)
                        : viewportKeyInput(viewportKeys.route, installed.input),
                  }
                : installed,
          )
        }
      } else if (kind === "windowsHosted") {
        if (!hostedReceipt) throw new Error("Owned Windows hosted terminal requires a github-hosted-runner receipt")
        ownedTerminal = await createOwnedTerminal({
          onRetained,
          captureRunId,
          out,
          expectedLaunchRunId: process.env.TERMINFO_RUN_ID ?? "",
          windowsHosted: {
            receiptPath: hostedReceipt,
            ...(captureDirectory &&
              ["conhost", "windows-terminal"].includes(terminal.name) && {
                async readCaption() {
                  if (!windowsTitle) throw new Error("Windows title read has no owned window")
                  return windowsTitle()
                },
              }),
            ...(consoleSelection === "clipboard" && {
              ownedConsole() {
                if (!ownedConsole) throw new Error(`No console window for the clipboard: ${inputInstallFact}`)
                return ownedConsole
              },
            }),
          },
        })
        assertHostedIdentity(terminal.name, ownedTerminal, "Windows")
        if (["alacritty", "conhost", "windows-terminal"].includes(ownedTerminal.hostedAppId ?? "")) {
          // #39551 (@cto bc2cf99e): Alacritty on Windows exposes no UIA TextPattern or IPC cell reader;
          // wire its verified owned window into the ONE pixel-capture + calibrateRaster seam. The
          // classic conhost window is bound to this run the same way (#41648): Windows names the first
          // program in the console (here powershell.exe) as that window's owner, not the measured
          // conhost.exe, so the run passes the window's handle into the census.
          // Windows Terminal has both: rows with a character claim read its text, every other row the picture (#45872).
          if (ownedTerminal.hostedAppId === "windows-terminal") installTextCapture(ownedTerminal)
          await installWindowsCapture(ownedTerminal)
        } else {
          installTextCapture(ownedTerminal)
        }
        const windowsInput = await installWindowsHostedInput(ownedTerminal)
        if (windowsInput) input = windowsInput
        if (
          !muxSubject &&
          ownedTerminal.hostedAppId === "conhost" &&
          selectedIds.includes("extensions.font-ligatures") &&
          process.env.TERMINFO_LIGATURE_FONT_TTF
        ) {
          const verifierResult = createWindowsFontLigatureVerifier({
            ttfPath: process.env.TERMINFO_LIGATURE_FONT_TTF,
            expectedSha256: process.env.TERMINFO_LIGATURE_FONT_SHA256,
            appId: measuredTerminal.name,
          })
          if (verifierResult.status === "ready") {
            windowsFontVerifier = verifierResult.verifier
          } else {
            windowsFontVerifierRefusal = verifierResult.reason
          }
        }
      }
      clipboard = ownedTerminal?.clipboard
      if (kind === "darwinHosted" && clipboard && input) {
        const keys = input
        const pasteRoute = darwinPasteRoute(ownedTerminal?.hostedAppId, (keysym) => keys.injectKey(keysym))
        // The batch reads the owner's own adapter, so the route goes on that one.
        if (pasteRoute) Object.assign(clipboard, { pasteRoute })
      }
      attachment = ownedTerminal?.muxAttachmentProof
      const observers = ownedTerminal?.observers?.length
        ? [...ownedTerminal.observers]
        : ownedTerminal?.hostedAppId === "iterm2" && !muxSubject
          ? ["iterm2: EnableAPIServer true"]
          : undefined
      if (observers) draft.observers = observers
      // #44175 (@cto bad6bc50): the launcher (admin prepare, Linux container, macOS CI) hands over the setting it
      // turned on and the exact launch text; a malformed hand-off fails here, never as a plain unqualified row.
      const nonDefaultSetting = process.env.TERMINFO_NON_DEFAULT_SETTING
      if (nonDefaultSetting !== undefined) {
        draft.nonDefaultSetting = parseNonDefaultSetting(
          parseJsonStrict("TERMINFO_NON_DEFAULT_SETTING", nonDefaultSetting),
          "TERMINFO_NON_DEFAULT_SETTING",
        )
      }
      if (kind === "process" && !muxSubject) {
        if (!ownedTerminal) throw new Error("Darwin outer collector has no verified owner")
        const ownership = parseJsonStrict("Darwin outer collector ownership", ownedTerminal.summary)
        if (
          !ownership ||
          typeof ownership !== "object" ||
          Array.isArray(ownership) ||
          !("preflightIdentity" in ownership)
        ) {
          throw new Error("Darwin outer collector ownership lacks measured preflight identity")
        }
        const identity = ownership.preflightIdentity
        if (!identity || typeof identity !== "object" || Array.isArray(identity)) {
          throw new Error("Darwin outer collector preflight identity is not an object")
        }
        draft.rawReplies["collector.preflightIdentity"] = JSON.stringify(identity)
      }
      if (
        muxSubject &&
        (!attachment ||
          attachment.captureRunId !== captureRunId ||
          attachment.mux !== muxSubject.id ||
          attachment.mux !== muxSubject.mux ||
          !muxAttachmentVersionMatches(attachment, muxSubject.version) ||
          !muxAttachmentConfigMatches(attachment, muxSubject.config))
      ) {
        throw new Error("Mux target differs from the verified mux attachment")
      }
      if (attachment && !muxSubject) {
        throw new Error("Verified mux attachment requires its mux runtime provenance envelope")
      }
      if (attachment && outerApp) {
        const source = outerApp.rawReplies["collector.preflightIdentity"]
        if (
          !source ||
          !isDeepStrictEqual(parseJsonStrict("mux outer preflight", source), {
            ...attachment.preflightCollector,
            launchRunId: attachment.launchRunId,
          })
        ) {
          throw new Error("Outer preflight differs from the verified mux attachment")
        }
      }
      // 37225: the app table's launch settle runs once here, before the collection and its first probe.
      if (ownedTerminal?.launchSettle) {
        launchSettledAt = await holdLaunchSettle(draft, ownedTerminal.launchSettle, options.signal)
        checkpoint()
      }
      collectionStartedAt = new Date().toISOString()
      collectionStartedMs = Date.now()
      recordCollectorAttempt(draft, {
        result: "started",
        startedAt: collectionStartedAt,
        ids: selectedIds,
      })
      if (darwinColorSchemeRefusal) draft.rawReplies["collector.darwinColorSchemeRefusal"] = darwinColorSchemeRefusal
      if (darwinFontVerifierRefusal) draft.rawReplies["collector.darwinFontProofRefusal"] = darwinFontVerifierRefusal
      if (windowsFontVerifierRefusal) draft.rawReplies["collector.windowsFontProofRefusal"] = windowsFontVerifierRefusal
      // #45040: from here a wall that cuts the run off keeps what it measured, because the checkpoint
      // already carries the measured identity the finalizer needs (the client fills the app's version).
      checkpointMeasuredIdentity(
        draft,
        muxSubject ?? {
          kind: "term",
          id: measuredTerminal.name,
          version: process.env.TERMINFO_TARGET_VERSION || "unknown",
          os: terminal.os,
          osVersion: terminal.osVersion,
        },
        collectionStartedAt,
      )
      checkpoint()
      // A delivered ASCII z cannot show whether the runtime translates special keys. Check the
      // mode on the actual measuring lease, before any test and again before leaving raw mode.
      const withBatchRawMode = (work: () => Promise<typeof batch>, stream: NodeJS.WriteStream) =>
        withRawMode(async () => {
          if (!consoleSelection || !consoleCapture?.consoleWindow) return work()
          const { readConsoleInputMode } = await import("./windows-console-ffi.ts")
          const key = "collector.consoleInputMode"
          const vt = 0x0200 // ENABLE_VIRTUAL_TERMINAL_INPUT
          const start = readConsoleInputMode()
          // Without these effects the console keeps blinking text still, and that would look like a missing feature.
          // It reads the switch when its window opens, so the job turns it on before that and names what it found.
          let animationEffects: { found?: boolean; measured: boolean; caretBlinkMs: number } | undefined
          let blinkRefusal: string | undefined
          if (options.ids?.includes("sgr.blink")) {
            const os = (await import("./windows-user32.ts")).loadWin32InputOs()
            const measured = os.animationEffects!()
            const before = process.env.TERMINFO_ANIMATION_EFFECTS_FOUND
            const caretBlinkMs = os.caretBlinkMs!()
            // Without the job's word nothing is known about the state as delivered, and the record names none.
            animationEffects = { ...(before && { found: before === "true" }), measured, caretBlinkMs }
            // Text goes on and off at half the cursor's rate (ToggleBlinkRendition, microsoft/terminal v1.22.10352.0).
            const period = caretBlinkMs * 4
            if (!measured) {
              blinkRefusal = "Windows' animation effects are off, and the console blinks text only with them on"
            } else if (period < BLINK_CLASS_MIN_PERIOD_MS || period > BLINK_CLASS_MAX_PERIOD_MS) {
              blinkRefusal = `the cursor's blink time is ${caretBlinkMs} ms, and the pictures can't rule out text blinking every ${period} ms`
            }
          }
          draft.rawReplies[key] = JSON.stringify({ start, animationEffects })
          const refusal = start & vt ? blinkRefusal : `VT input is off (mode ${start})`
          if (refusal) {
            input = undefined
            proveClicks = undefined
            if (consoleSelection === "scroll") viewportScroll = undefined
            inputInstallFact = `refused: ${refusal}. ${inputInstallFact ?? ""}`.trim()
            process.stderr.write(`collector.inputInstall ${inputInstallFact}\n`)
          }
          let result: typeof batch | undefined
          try {
            result = await work()
            return result
          } finally {
            const end = readConsoleInputMode()
            const evidence = JSON.stringify({ start, end, animationEffects })
            draft.rawReplies[key] = evidence
            if (result) result.rawReplies[key] = evidence
            if (result && (start ^ end) & vt)
              throw new Error(`VT input changed during the console run (${start} to ${end})`)
          }
        }, stream)
      batch = await withBatchRawMode(
        () =>
          withTTYOperation(
            async () => {
              let geometryCorroboration: GeometryCorroboration | undefined
              let declarationVersion: string | undefined
              let identityQuery:
                | { sequence: string; outbound: string; reason: string; raw: string; rawBase64: string }
                | undefined
              let da2Query: Awaited<ReturnType<typeof queryWithSentinelOutcome>> | undefined
              if (ownedTerminal) {
                const response = await queryWithSentinelOutcome("\x1b[18t", /\x1b\[8;([1-9][0-9]*);([1-9][0-9]*)t/, 700)
                const query = {
                  sequence: "\x1b[18t" as const,
                  outbound: "\x1b[18t\x1b[c" as const,
                  reason: response.reason,
                  raw: response.raw,
                  rawBase64: response.rawBase64,
                }
                if (response.match) {
                  const rows = Number(response.match[1])
                  const cols = Number(response.match[2])
                  const grant = ownedTerminal.geometryAtGrant
                  const status =
                    !Number.isSafeInteger(rows) || !Number.isSafeInteger(cols)
                      ? "malformed"
                      : grant?.status !== "measured"
                        ? "uncorroborated"
                        : rows === grant.rows && cols === grant.cols
                          ? "agree"
                          : // 34672 (@cto warp-geometry-ruling-1252, Q1 option 1): a reply that agrees on columns
                            // and differs only in rows is its own status, because the existing complete-raster
                            // calibration may TEST the stable owned PTY grid against it. It is never rewritten
                            // to "agree": the conflict stays an observation, and the quoted counts stay the
                            // terminal's own.
                            cols === grant.cols
                            ? "conflict-rows-only"
                            : "conflict"
                  geometryCorroboration = { status, query, ...(status !== "malformed" ? { rows, cols } : {}) }
                } else {
                  geometryCorroboration = {
                    status: response.raw.includes("\x1b[8;") ? "malformed" : "silent",
                    query,
                  }
                }
                const identity = await queryWithSentinelOutcome("\x1b[>0q", COMPLETE_XTVERSION, 700)
                identityQuery = {
                  sequence: "\x1b[>0q",
                  outbound: "\x1b[>0q\x1b[c",
                  reason: identity.reason,
                  raw: identity.raw,
                  rawBase64: identity.rawBase64,
                }
                // Collect run-level DA2 evidence whenever the target's identity rule requires DA2 (Screen, Terminal.app, #34528).
                if (terminalIdentityRequiresDa2(measuredTerminal.name)) {
                  da2Query = await queryWithSentinelOutcome("\x1b[>c", COMPLETE_DA2, 700)
                }
                declarationVersion = declaredAppVersion(
                  resolveMeasuredAppVersion(measuredTerminal.name, measuredTerminal.version, {
                    "collector.xtversion": identity.raw,
                    ...(da2Query && { "collector.da2": da2Query.raw }),
                  }),
                  process.env.TERMINFO_TARGET_VERSION,
                )
              }
              let clipboardReadAllowed: string | undefined
              if (clipboard?.profile === "allow") {
                if (measuredTerminal.name === "xterm") {
                  const response = await queryWithSentinelOutcome(
                    "\x1b]61;allowWindowOps\x1b\\",
                    /\x1b\]61;([^\x07\x1b]*)(?:\x07|\x1b\\)/,
                    700,
                  )
                  clipboardReadAllowed = JSON.stringify(parseXtermReadAllowedReply(response))
                } else if ("readAllowedInForce" in clipboard && typeof clipboard.readAllowedInForce === "string") {
                  clipboardReadAllowed = clipboard.readAllowedInForce
                }
                if (clipboardReadAllowed !== undefined) {
                  draft.rawReplies[CLIPBOARD_READ_ALLOWED_KEY] = clipboardReadAllowed
                }
              }
              // Before the batch, because the answer decides whether this run HAS a capture adapter at all:
              // a terminal whose OWN cell size cannot be mapped is refused here and installs nothing, so no
              // row is handed an adapter that can only throw: every probe takes its own no-capture branch,
              // names the refusal in its row, and the suite completes (28785). Only a timeout aborts.
              if (preflightPixelCapture) await preflightPixelCapture()
              const { lookAtConsoleTrace, parserTraceReading } = await import("./windows-console-trace.ts")
              const traced = [
                ...new Set(
                  selectedIds.flatMap((id) => TRACED_COMMANDS[id] ?? []).filter((cmd) => !cmd.startsWith("CSI ")),
                ),
              ]
              const editorAppId: EditorLogAppId | undefined =
                ownedTerminal?.hostedAppId === "com.microsoft.VSCode" || ownedTerminal?.hostedAppId === "cursor"
                  ? ownedTerminal.hostedAppId
                  : undefined
              const editorTraced = editorAppId
                ? [
                    ...new Set(
                      selectedIds
                        .filter((id) => EDITOR_LOG_TRACED_PROBES.includes(id))
                        .flatMap((id) => TRACED_COMMANDS[id] ?? []),
                    ),
                  ]
                : []
              const iterm2Traced =
                ownedTerminal?.hostedAppId === "iterm2"
                  ? [
                      ...new Set(
                        selectedIds
                          .filter((id) => ITERM2_DEBUG_LOG_PROBES.includes(id))
                          .flatMap((id) => TRACED_COMMANDS[id] ?? []),
                      ),
                    ]
                  : []
              const warpTraced =
                ownedTerminal?.hostedAppId === "warp"
                  ? [
                      ...new Set(
                        selectedIds
                          .filter((id) => WARP_DEBUG_LOG_PROBES.includes(id))
                          .flatMap((id) => TRACED_COMMANDS[id] ?? []),
                      ),
                    ]
                  : []
              const alacrittyTraced =
                ownedTerminal?.hostedAppId === "alacritty"
                  ? [
                      ...new Set(
                        selectedIds
                          .filter((id) => ALACRITTY_MACOS_DEBUG_LOG_PROBES.includes(id))
                          .flatMap((id) => TRACED_COMMANDS[id] ?? []),
                      ),
                    ]
                  : []
              let readParserTrace: TermProbeSource["readParserTrace"]
              // Only the hosted receipt names this app id, so no machine that stays is ever traced.
              if (options.ids && traced.length > 0 && ownedTerminal?.hostedAppId === "conhost") {
                const { readTitle } = ownedTerminal
                // What goes wrong in the look is recorded, the tests still run, and no result comes from it.
                const look: ConsoleTraceLook = await lookAtConsoleTrace({
                  nonce: captureRunId,
                  commands: traced,
                  readTitle: async () => readTitle?.(),
                  // The console answers in order, so a reply says that it has read everything before the question.
                  send: async (output) => {
                    const reply = await queryWithSentinelOutcome(`${output}\x1b[6n`, /\x1b\[\d+;\d+R/, 2000)
                    if (!reply.match) throw new Error("the console did not answer after the traced commands")
                  },
                }).catch((error: unknown) => ({ steps: {}, note: String(error) }))
                draft.rawReplies["collector.consoleTrace"] = JSON.stringify(look)
                const tracedSet = new Set(traced)
                readParserTrace = async (commands) =>
                  commands.length === 0 || !commands.every((body) => tracedSet.has(body))
                    ? { unavailable: "the console's trace was not asked about this command", asked: false }
                    : parserTraceReading(look, commands)
                checkpoint()
              } else if (options.ids && editorTraced.length > 0 && terminal.os === "macos" && editorAppId) {
                const { editorDisplayName, editorParserTraceReading, lookAtEditorParserLog } =
                  await import("./editor-parser-log.ts")
                const logLevel = process.env.TERMINFO_EDITOR_LOG_LEVEL
                const look: EditorParserLogLook = await lookAtEditorParserLog({
                  appId: editorAppId,
                  nonce: captureRunId,
                  commands: editorTraced,
                  editorRunDirectory: process.env.TERMINFO_EDITOR_RUN_DIRECTORY,
                  launchRunId: process.env.TERMINFO_RUN_ID,
                  logLevel,
                  send: async (output) => {
                    const reply = await queryWithSentinelOutcome(`${output}\x1b[6n`, /\x1b\[\d+;\d+R/, 2000)
                    if (!reply.match) {
                      throw new Error(`${editorDisplayName(editorAppId)} did not answer after the traced commands`)
                    }
                  },
                  queryColor200: async (terminator) => {
                    const reply = await queryWithSentinelOutcome(
                      `\x1b]4;200;?${terminator}`,
                      /\x1b\]4;200;(rgb:[0-9a-f]{1,4}\/[0-9a-f]{1,4}\/[0-9a-f]{1,4})(?:\x07|\x1b\\)/i,
                      2000,
                    )
                    return reply.match?.[1]
                  },
                }).catch((error: unknown) => ({
                  app: editorDisplayName(editorAppId),
                  ...(logLevel === "debug" && { logSwitch: ["--log", "debug"] as const }),
                  logLevel: logLevel === "debug" ? ("debug" as const) : ("not-enabled" as const),
                  logFile: "absent" as const,
                  note: String(error),
                }))
                draft.rawReplies["collector.editorParserLog"] = JSON.stringify(look)
                const editorTracedSet = new Set(editorTraced)
                readParserTrace = async (commands) =>
                  commands.length === 0 || !commands.every((body) => editorTracedSet.has(body))
                    ? {
                        unavailable: `no parser log from ${editorDisplayName(editorAppId)}: this command was not sent`,
                        asked: false,
                      }
                    : editorParserTraceReading(look, commands)
                checkpoint()
              } else if (options.ids && iterm2Traced.length > 0 && terminal.os === "macos") {
                const { iterm2ParserTraceReading } = await import("./iterm2-parser-log.ts")
                const logJsonPath = process.env.TERMINFO_ITERM2_PARSER_LOG_PATH
                const expectedNonce = process.env.TERMINFO_RUN_ID ?? captureRunId
                let look: ITerm2ParserLogLook
                if (!logJsonPath || !existsSync(logJsonPath)) {
                  look = {
                    app: "iTerm2",
                    nonce: expectedNonce,
                    logSwitch: "not-enabled",
                    logFile: "absent",
                    note: "TERMINFO_ITERM2_PARSER_LOG_PATH was not provided by the launcher",
                  }
                } else {
                  try {
                    look = JSON.parse(readFileSync(logJsonPath, "utf8")) as ITerm2ParserLogLook
                  } catch (error) {
                    look = {
                      app: "iTerm2",
                      nonce: expectedNonce,
                      logSwitch: "not-enabled",
                      logFile: "absent",
                      note: `Could not parse iTerm2 parser-log record: ${error instanceof Error ? error.message : String(error)}`,
                    }
                  }
                }
                draft.rawReplies["collector.iterm2ParserLog"] = JSON.stringify(look)
                const iterm2TracedSet = new Set(iterm2Traced)
                readParserTrace = async (commands) =>
                  commands.length === 0 || !commands.every((body) => iterm2TracedSet.has(body))
                    ? { unavailable: "iTerm2's debug log was not asked about this command", asked: false }
                    : iterm2ParserTraceReading(look, commands, {
                        nonce: expectedNonce,
                        ...(terminal.version && { appVersion: terminal.version }),
                      })
                checkpoint()
              } else if (options.ids && warpTraced.length > 0 && terminal.os === "macos") {
                const { lookAtWarpParserLog, warpParserTraceReading, WarpLogLeftBehind } =
                  await import("./warp-parser-log.ts")
                const expectedNonce = process.env.TERMINFO_RUN_ID ?? captureRunId
                const logSwitch = process.env.TERMINFO_WARP_LOG_SWITCH
                const rawLogPath = process.env.TERMINFO_WARP_RAW_LOG_PATH
                const look: WarpParserLogLook = await lookAtWarpParserLog({
                  nonce: expectedNonce,
                  commands: warpTraced,
                  logSwitch,
                  ...(rawLogPath && { rawLogPath }),
                  send: async (output) => {
                    const reply = await queryWithSentinelOutcome(`${output}\x1b[6n`, /\x1b\[\d+;\d+R/, 2000)
                    return Boolean(reply.match)
                  },
                }).catch((error: unknown) => {
                  if (error instanceof WarpLogLeftBehind) throw error
                  return {
                    app: "Warp" as const,
                    nonce: expectedNonce,
                    logSwitch: "not-enabled" as const,
                    logFile: "absent" as const,
                    positionAnswersOk: false,
                    note: "The look at Warp's debug log stopped before its end",
                  }
                })
                draft.rawReplies["collector.warpParserLog"] = JSON.stringify(look)
                const warpTracedSet = new Set(warpTraced)
                readParserTrace = async (commands) =>
                  commands.length === 0 || !commands.every((body) => warpTracedSet.has(body))
                    ? { unavailable: "Warp's debug log was not asked about this command", asked: false }
                    : warpParserTraceReading(look, commands, { nonce: expectedNonce })
                checkpoint()
              } else if (options.ids && alacrittyTraced.length > 0 && terminal.os === "macos") {
                const { lookAtAlacrittyParserLog, alacrittyParserTraceReading, AlacrittyLogLeftBehind } =
                  await import("./alacritty-parser-log.ts")
                const expectedNonce = process.env.TERMINFO_RUN_ID ?? captureRunId
                const logSwitch = process.env.TERMINFO_ALACRITTY_LOG_SWITCH
                const rawLogPath = process.env.TERMINFO_ALACRITTY_RAW_LOG_PATH
                const look: AlacrittyParserLogLook = await lookAtAlacrittyParserLog({
                  nonce: expectedNonce,
                  commands: alacrittyTraced,
                  logSwitch,
                  ...(rawLogPath && { rawLogPath }),
                  send: async (output) => {
                    const reply = await queryWithSentinelOutcome(`${output}\x1b[6n`, /\x1b\[\d+;\d+R/, 2000)
                    return Boolean(reply.match)
                  },
                }).catch((error: unknown) => {
                  if (error instanceof AlacrittyLogLeftBehind) throw error
                  return {
                    app: "Alacritty" as const,
                    nonce: expectedNonce,
                    logSwitch: "not-enabled" as const,
                    logFile: "absent" as const,
                    positionAnswersOk: false,
                    note: "The look at Alacritty's debug log stopped before its end",
                  }
                })
                draft.rawReplies["collector.alacrittyParserLog"] = JSON.stringify(look)
                const alacrittyTracedSet = new Set(alacrittyTraced)
                readParserTrace = async (commands) =>
                  commands.length === 0 || !commands.every((body) => alacrittyTracedSet.has(body))
                    ? { unavailable: "Alacritty's debug log was not asked about this command", asked: false }
                    : alacrittyParserTraceReading(look, commands, { nonce: expectedNonce })
                checkpoint()
              }
              let readCmuxNotifications: TermProbeSource["readCmuxNotifications"]
              if (
                terminal.os === "macos" &&
                ownedTerminal?.hostedAppId === "cmux" &&
                ownedTerminal.cmuxNotifications &&
                selectedIds.some((id) => CMUX_NOTIFICATION_PROBES.includes(id))
              ) {
                const cmuxInfo = ownedTerminal.cmuxNotifications
                const { lookAtCmuxNotifications } = await import("./cmux-notifications.ts")
                const look = await cmuxInfo
                  .verifyOwner()
                  .then(() =>
                    lookAtCmuxNotifications({
                      executable: cmuxInfo.executable,
                      surface: cmuxInfo.surface,
                      appPid: cmuxInfo.appPid,
                      configAtLaunch: cmuxInfo.configAtLaunch,
                      observeConfig: cmuxInfo.observeConfig,
                      sendAndConfirm: async (sequence) => {
                        const reply = await queryWithSentinelOutcome(`${sequence}\x1b[6n`, /\x1b\[\d+;\d+R/, 2000)
                        return Boolean(reply.match)
                      },
                    }),
                  )
                  .catch((error: unknown) => ({ unavailable: String(error) }))
                draft.rawReplies["collector.cmuxNotifications"] = JSON.stringify(look)
                readCmuxNotifications = async () => look
                checkpoint()
              }
              const sessionBus = terminal.os === "linux" ? readSessionBus() : undefined
              const fontVersion =
                declarationVersion ?? declaredAppVersion(measuredTerminal.version, process.env.TERMINFO_TARGET_VERSION)
              const linuxProvenanceFont =
                capture && provenancePath && !muxSubject && terminal.os === "linux" && fontVersion !== "unknown"
                  ? parseRunProvenance(
                      provenanceSource,
                      { ...appSubject, version: fontVersion },
                      { probeHash, sourceRevision },
                      provenancePath,
                    )?.fixture.font
                  : undefined
              const qualifiedLigatureFont =
                linuxProvenanceFont &&
                terminal.name === "alacritty" &&
                selectedIds.includes("extensions.font-ligatures")
                  ? launchedLigatureFont(linuxProvenanceFont)
                  : undefined
              const linuxXtermLigatureReceipt =
                linuxProvenanceFont &&
                terminal.name === "xterm" &&
                selectedIds.length === 1 &&
                selectedIds[0] === "extensions.font-ligatures"
                  ? parseLinuxXtermLigatureFont(linuxProvenanceFont)
                  : undefined
              const linuxFontVerifier = linuxXtermLigatureReceipt
                ? createLinuxXtermLigatureVerifier(linuxXtermLigatureReceipt)
                : undefined
              const xtermBuildPreset =
                !muxSubject && terminal.os === "linux" && measuredTerminal.name === "xterm"
                  ? process.env.TERMINFO_TARGET_PRESET
                  : undefined
              const xtermTraceCapture = xtermBuildPreset === "trace" && process.env.TERMINFO_XTERM_TRACE_BUILD === "1"
              const xtermDeliveredBuild =
                !muxSubject && terminal.os === "linux" && measuredTerminal.name === "xterm"
                  ? resolveEnvXtermDeliveredBuild(declarationVersion)
                  : undefined
              const xtermConfigureFlagsRaw =
                !muxSubject && terminal.os === "linux" && measuredTerminal.name === "xterm"
                  ? process.env.TERMINFO_XTERM_CONFIGURE_FLAGS
                  : undefined
              if (xtermConfigureFlagsRaw) {
                try {
                  const parsedFlags: unknown = JSON.parse(xtermConfigureFlagsRaw)
                  if (Array.isArray(parsedFlags) && parsedFlags.every((flag) => typeof flag === "string")) {
                    draft.rawReplies["collector.xtermBuild"] = JSON.stringify({
                      preset: xtermBuildPreset ?? "default",
                      configureFlags: parsedFlags,
                    })
                  }
                } catch {
                  // Malformed flags are not recorded; trace control comparison will refuse and stay open.
                }
              }
              const xtermTraceControlRecordPath =
                !xtermTraceCapture && !muxSubject && terminal.os === "linux" && measuredTerminal.name === "xterm"
                  ? process.env.TERMINFO_XTERM_TRACE_CONTROL_RECORD?.trim() || undefined
                  : undefined
              const ghosttyDeliveredBuild =
                !muxSubject && terminal.os === "linux" && measuredTerminal.name === "ghostty"
                  ? resolveEnvGhosttyDeliveredBuild(declarationVersion)
                  : undefined
              const ghosttyParserControlRecordPath =
                !muxSubject && terminal.os === "linux" && measuredTerminal.name === "ghostty"
                  ? process.env.TERMINFO_GHOSTTY_PARSER_CONTROL_RECORD?.trim() || undefined
                  : undefined
              const warpTabStop = new AbortController()
              const activeSignals = [options.signal, consoleStop?.signal, warpTabStop.signal].filter(
                (entry): entry is AbortSignal => entry !== undefined,
              )
              const signal =
                activeSignals.length === 0
                  ? undefined
                  : activeSignals.length === 1
                    ? activeSignals[0]
                    : AbortSignal.any(activeSignals)
              const macLinkClick =
                kind === "darwinHosted" &&
                isMacLinkAppId(measuredTerminal.name) &&
                darwinCaptureWindowId !== undefined &&
                darwinInputHelperPath !== undefined &&
                input !== undefined &&
                ownedTerminal?.appPid !== undefined &&
                selectedIds.includes("extensions.osc8")
                  ? createDarwinLinkClickDriver({
                      appId: measuredTerminal.name,
                      helperPath: darwinInputHelperPath,
                      appPid: ownedTerminal.appPid,
                      windowId: darwinCaptureWindowId,
                      ...(capture && {
                        captureDialog: async (label) => {
                          const shot = await capture!({
                            featureId: "extensions.osc8",
                            role: "control",
                            label,
                            noOtherWindow: true,
                          }).catch(() => undefined)
                          return shot?.frame.ref
                        },
                      }),
                      log: (line) => process.stderr.write(`collector.input ${line}\n`),
                    })
                  : undefined
              const macCmuxMarks =
                kind === "darwinHosted" &&
                !muxSubject &&
                measuredTerminal.name === "cmux" &&
                darwinCaptureWindowId !== undefined &&
                darwinInputHelperPath !== undefined &&
                input !== undefined &&
                ownedTerminal?.appPid !== undefined &&
                ownedTerminal.clipboard?.pasteboard === "darwin" &&
                ownedTerminal.clipboard.pasteboardApp === "cmux" &&
                selectedIds.some((id) => CMUX_SHELL_MARK_FEATURES.has(id))
                  ? createDarwinCmuxShellMarksDriver({
                      helperPath: darwinInputHelperPath,
                      appPid: ownedTerminal.appPid,
                      windowId: darwinCaptureWindowId,
                      log: (line) => process.stderr.write(`collector.input ${line}\n`),
                    })
                  : undefined
              const macTerminalAppMark =
                kind === "darwinHosted" &&
                !muxSubject &&
                measuredTerminal.name === "terminal-app" &&
                capture !== undefined &&
                input !== undefined &&
                selectedIds.some((id) => TERMINAL_APP_PROMPT_MARK_FEATURES.has(id))
                  ? {
                      markKey: "super+u" as const,
                      postMarkKey: async () => {
                        await input!.injectKey("super+u")
                      },
                    }
                  : undefined
              const macOsc9Progress =
                kind === "darwinHosted" &&
                !muxSubject &&
                MAC_OSC9_PROGRESS_APPS.has(measuredTerminal.name) &&
                capture !== undefined &&
                darwinCaptureWindowId !== undefined &&
                darwinInputHelperPath !== undefined &&
                ownedTerminal?.appPid !== undefined &&
                selectedIds.includes("extensions.osc9-progress")
                  ? createDarwinProgressSurfaceReader({
                      helperPath: darwinInputHelperPath,
                      appPid: ownedTerminal.appPid,
                      windowId: darwinCaptureWindowId,
                      log: (line) => process.stderr.write(`collector.input ${line}\n`),
                    })
                  : undefined
              const cmuxOsc9Progress =
                kind === "darwinHosted" &&
                !muxSubject &&
                measuredTerminal.name === "cmux" &&
                capture !== undefined &&
                ownedTerminal?.cmuxNotifications !== undefined &&
                selectedIds.includes("extensions.osc9-progress")
                  ? createCmuxOsc9ProgressDriver({
                      executable: ownedTerminal.cmuxNotifications.executable,
                      surface: ownedTerminal.cmuxNotifications.surface,
                      ...(ownedTerminal.cmuxNotifications.workspaceId !== undefined && {
                        workspaceId: ownedTerminal.cmuxNotifications.workspaceId,
                      }),
                      appPid: ownedTerminal.cmuxNotifications.appPid,
                      configAtLaunch: ownedTerminal.cmuxNotifications.configAtLaunch,
                      observeConfig: ownedTerminal.cmuxNotifications.observeConfig,
                      verifyOwner: ownedTerminal.cmuxNotifications.verifyOwner,
                    })
                  : undefined
              const conhostOsc52ReadWindowCheck =
                kind === "windowsHosted" &&
                !muxSubject &&
                measuredTerminal.name === "conhost" &&
                consoleSelection === "clipboard" &&
                consoleCapture?.consoleWindow !== undefined &&
                selectedIds.includes("extensions.osc52-read")
                  ? {
                      assertOwned: consoleCapture.consoleWindow.assertOwned,
                      listVisibleWindows: async () => consoleCapture!.consoleWindow!.listVisibleWindows(),
                    }
                  : undefined
              const windowsOsc8Link =
                kind === "windowsHosted" &&
                !muxSubject &&
                measuredTerminal.name === "conhost" &&
                consoleSelection === "pointer" &&
                consoleCapture?.consoleWindow !== undefined &&
                input !== undefined &&
                input.injectMove !== undefined &&
                input.injectCtrlClick !== undefined &&
                selectedIds.includes("extensions.osc8")
                  ? createWindowsOsc8LinkDriver({
                      injectMove: input.injectMove.bind(input),
                      injectClick: (button, position) => input!.injectClick(button, position),
                      injectCtrlClick: input.injectCtrlClick.bind(input),
                      injectKey: input.injectKey.bind(input),
                      listVisibleWindows: async () => consoleCapture!.consoleWindow!.listVisibleWindows(),
                    })
                  : undefined
              const editorOsc9Notification =
                kind === "darwinHosted" &&
                !muxSubject &&
                EDITOR_OSC9_NOTIFICATION_APPS.has(measuredTerminal.name) &&
                capture !== undefined &&
                !textCapture &&
                selectedIds.includes("extensions.notifications")
                  ? {
                      listVisibleWindows: async () => {
                        const { readMacOsNotificationWindowState } = await import("./cmux-notifications.ts")
                        return readMacOsNotificationWindowState().visibleWindows
                      },
                    }
                  : undefined
              const macOsc440Audio =
                kind === "darwinHosted" &&
                !muxSubject &&
                MAC_OSC440_AUDIO_APPS.has(measuredTerminal.name) &&
                darwinInputHelperPath !== undefined &&
                selectedIds.includes("extensions.osc440-audio")
                  ? createDarwinAudioOutputReader({
                      helperPath: darwinInputHelperPath,
                      log: (line) => process.stderr.write(`collector.input ${line}\n`),
                    })
                  : undefined
              const macOsc5522Write =
                kind === "darwinHosted" &&
                !muxSubject &&
                MAC_OSC5522_WRITE_APPS.has(measuredTerminal.name) &&
                darwinCaptureWindowId !== undefined &&
                darwinInputHelperPath !== undefined &&
                input !== undefined &&
                ownedTerminal?.appPid !== undefined &&
                ownedTerminal.clipboard?.pasteboard === "darwin" &&
                selectedIds.includes("extensions.osc5522-clipboard")
                  ? createDarwinOsc5522WriteDriver({
                      helperPath: darwinInputHelperPath,
                      appPid: ownedTerminal.appPid,
                      windowId: darwinCaptureWindowId,
                      initialOtherWindowIds: darwinInitialOtherWindowIds,
                      postKey: async (keysym) => {
                        await input!.injectKey(keysym)
                      },
                      log: (line) => process.stderr.write(`collector.input ${line}\n`),
                    })
                  : undefined
              const macOsc22PointerSetup =
                kind === "darwinHosted" &&
                !muxSubject &&
                darwinCaptureWindowId !== undefined &&
                darwinInputHelperPath !== undefined &&
                ownedTerminal?.appPid !== undefined &&
                selectedIds.includes("extensions.osc22-pointer")
                  ? createDarwinPointerShapeDriver({
                      helperPath: darwinInputHelperPath,
                      appPid: ownedTerminal.appPid,
                      windowId: darwinCaptureWindowId,
                      log: (line) => process.stderr.write(`collector.input ${line}\n`),
                    })
                  : undefined
              const macOsc22Pointer = macOsc22PointerSetup?.status === "ready" ? macOsc22PointerSetup.driver : undefined
              const macOsc555Stream =
                kind === "darwinHosted" &&
                !muxSubject &&
                process.env.GITHUB_ACTIONS === "true" &&
                process.env.RUNNER_ENVIRONMENT === "github-hosted" &&
                captureDirectory !== undefined &&
                darwinCaptureWindowId !== undefined &&
                darwinInputHelperPath !== undefined &&
                ownedTerminal?.appPid !== undefined &&
                selectedIds.includes("extensions.osc555-flash")
                  ? createDarwinOsc555StreamDriver({
                      helperPath: darwinInputHelperPath,
                      appPid: ownedTerminal.appPid,
                      windowId: darwinCaptureWindowId,
                      captureDirectory,
                      onRetained,
                    })
                  : undefined
              const macSmoothScrollStream =
                kind === "darwinHosted" &&
                !muxSubject &&
                process.env.GITHUB_ACTIONS === "true" &&
                process.env.RUNNER_ENVIRONMENT === "github-hosted" &&
                captureDirectory !== undefined &&
                darwinCaptureWindowId !== undefined &&
                darwinInputHelperPath !== undefined &&
                ownedTerminal?.appPid !== undefined &&
                selectedIds.includes("modes.decsclm")
                  ? createDarwinSmoothScrollStreamDriver({
                      helperPath: darwinInputHelperPath,
                      appPid: ownedTerminal.appPid,
                      windowId: darwinCaptureWindowId,
                      captureDirectory,
                      onRetained,
                      readGrid: async () => {
                        const measured = await ownedTerminal?.readGeometry()
                        return measured?.status === "measured" ? { rows: measured.rows, cols: measured.cols } : null
                      },
                    })
                  : undefined
              // #34529 Piece 67 Rule 7: runs that stand as Yes today (cmux, iTerm2, VS Code, Cursor) aren't touched;
              // use the fast SCStream for mode 2026 only in Terminal.app and Warp for now.
              // #34529 Piece 74 Part C: fast PrintWindow reader for mode 2026 in classic Windows console (conhost).
              const windowsSyncOutputStream =
                kind === "windowsHosted" &&
                !muxSubject &&
                measuredTerminal.name === "conhost" &&
                captureDirectory !== undefined &&
                consoleCapture?.createSyncOutputStream !== undefined &&
                selectedIds.includes("modes.synchronized-output")
                  ? consoleCapture.createSyncOutputStream({
                      captureDirectory,
                      appLabel: "Windows Console",
                      readGrid: async () => {
                        const measured = await ownedTerminal?.readGeometry()
                        return measured?.status === "measured" ? { rows: measured.rows, cols: measured.cols } : null
                      },
                    })
                  : undefined
              const macSyncOutputStream =
                kind === "darwinHosted" &&
                !muxSubject &&
                (measuredTerminal.name === "terminal-app" || measuredTerminal.name === "warp") &&
                process.env.GITHUB_ACTIONS === "true" &&
                process.env.RUNNER_ENVIRONMENT === "github-hosted" &&
                captureDirectory !== undefined &&
                darwinCaptureWindowId !== undefined &&
                darwinInputHelperPath !== undefined &&
                ownedTerminal?.appPid !== undefined &&
                selectedIds.includes("modes.synchronized-output")
                  ? createDarwinSyncOutputStreamDriver({
                      helperPath: darwinInputHelperPath,
                      appPid: ownedTerminal.appPid,
                      windowId: darwinCaptureWindowId,
                      captureDirectory,
                      onRetained,
                      appLabel: measuredTerminal.name === "warp" ? "Warp" : "Terminal",
                      readGrid: async () => {
                        const measured = await ownedTerminal?.readGeometry()
                        return measured?.status === "measured" ? { rows: measured.rows, cols: measured.cols } : null
                      },
                    })
                  : undefined
              const macOsc0 =
                kind === "darwinHosted" &&
                isMacTitleAppId(measuredTerminal.name) &&
                ownedTerminal?.readMacWindowTitle !== undefined &&
                selectedIds.includes("extensions.osc0-icon-title")
                  ? {
                      appId: measuredTerminal.name,
                      readTitle: ownedTerminal.readMacWindowTitle.bind(ownedTerminal),
                    }
                  : undefined
              const macOsc1 =
                kind === "darwinHosted" &&
                isMacTitleAppId(measuredTerminal.name) &&
                ownedTerminal?.readMacWindowTitle !== undefined &&
                darwinCaptureWindowId !== undefined &&
                darwinInputHelperPath !== undefined &&
                ownedTerminal?.appPid !== undefined &&
                selectedIds.includes("extensions.osc1-icon")
                  ? {
                      appId: measuredTerminal.name,
                      readTitle: ownedTerminal.readMacWindowTitle.bind(ownedTerminal),
                      ...(ownedTerminal.readMacOuterWindowTitle && {
                        readOuterWindowTitle: ownedTerminal.readMacOuterWindowTitle.bind(ownedTerminal),
                      }),
                      ...(ownedTerminal.readITermTabTitleState && {
                        readITermTabState: ownedTerminal.readITermTabTitleState.bind(ownedTerminal),
                      }),
                      ...(captureChromeFrame && {
                        captureChrome: (phase: "before-A" | "after-A" | "after-7999" | "after-B") =>
                          captureChromeFrame!("extensions.osc1-icon", phase),
                      }),
                      windowControl: createDarwinOsc1WindowControl({
                        helperPath: darwinInputHelperPath,
                        appPid: ownedTerminal.appPid,
                        windowId: darwinCaptureWindowId,
                        log: (line) => process.stderr.write(`collector.input ${line}\n`),
                      }),
                    }
                  : undefined
              const warpNewTabOsc7 =
                kind === "darwinHosted" &&
                !muxSubject &&
                measuredTerminal.name === "warp" &&
                input !== undefined &&
                ownedTerminal?.appPid !== undefined &&
                captureDirectory !== undefined &&
                isAbsolute(captureDirectory) &&
                selectedIds.includes("extensions.osc7-cwd")
                  ? {
                      warpPid: ownedTerminal.appPid,
                      ...(ownedTerminal.tabTty ? { ownTty: ownedTerminal.tabTty } : {}),
                      folderParent: dirname(captureDirectory),
                      privateWrite: (text: string) => {
                        out.write(text)
                      },
                      postActiveLetterKey: async () => {
                        await input!.injectKey("z")
                      },
                      postNewTabKey: async () => {
                        await input!.injectKey("super+t")
                      },
                      onStopRun: (reason: string) => {
                        process.stderr.write(`collector.warpNewTabOsc7 stopRun: ${reason}\n`)
                        warpTabStop.abort(new Error(reason))
                      },
                    }
                  : undefined
              const result = await runProbeBatch({
                ids: options.ids === undefined ? undefined : selectedIds,
                askReader: true,
                out,
                ...(signal && { signal }),
                captureRunId,
                // #44175 12 (@cpo/term, Zellij 0.46.1 in Kitty): the messages of this run go to the log beside its
                // draft, never to stderr — inside a multiplexer the pane shows stderr too, so a diagnostic written
                // there lands in the very picture the run compares. The line names the run: this log is shared.
                runMessage: (line) => {
                  appendFileSync(join(dirname(probeDraftPath(captureRunId)), "daemon.log"), `${captureRunId} ${line}`)
                },
                // The batch mutates the supplied rows. Hold console input results until the
                // second mode read succeeds, even if the collector is cut off at a checkpoint.
                draft: consoleSelection ? { ...draft, results: structuredClone(draft.results) } : draft,
                onCheckpoint: (progress) => {
                  Object.assign(draft, {
                    results: consoleSelection ? draft.results : progress.results,
                    rawReplies: { ...draft.rawReplies, ...progress.rawReplies },
                    assertions: progress.assertions,
                    screenshotRefs: progress.screenshotRefs,
                    textSnapshotRefs: progress.textSnapshotRefs,
                  })
                  checkpoint()
                },
                // The run's own target, from the launched app: the receipt is bound to this before any write.
                subject: {
                  ...muxSubject,
                  kind: muxSubject?.kind ?? "term",
                  id: measuredTerminal.name,
                  os: terminal.os,
                  ...(declarationVersion !== undefined && { version: declarationVersion }),
                },
                ...(colourControl === undefined ? {} : { colourControl }),
                appDeclarations:
                  declarationVersion === undefined
                    ? {}
                    : appSemanticDeclarations(
                        {
                          kind: muxSubject?.kind ?? "term",
                          id: measuredTerminal.name,
                          version: declarationVersion,
                          os: terminal.os,
                        },
                        sessionBus,
                        undefined,
                        {
                          hasOsc8ClickReader: macLinkClick !== undefined,
                          hasCmuxShellMarksReader: macCmuxMarks !== undefined,
                        },
                      ),
                ...(capture && { capture }),
                ...(capture && !textCapture && captureSeries && { captureSeries }),
                ...(qualifiedLigatureFont && { qualifiedLigatureFont }),
                ...(darwinFontVerifier && {
                  darwinLigatureFont: {
                    family: darwinFontVerifier.fontFamily,
                    verify: async ({ ref, cellWidth, cellHeight }) => {
                      const region = getComparisonRegion(ref)
                      if (!region) {
                        throw new Error(`No retained RGBA region for font fingerprint capture ${ref}`)
                      }
                      return darwinFontVerifier!.verify({
                        rgba: region.rgba,
                        stripWidth: region.width,
                        cellWidth,
                        cellHeight,
                      })
                    },
                  },
                }),
                ...(windowsFontVerifier && {
                  windowsLigatureFont: {
                    family: windowsFontVerifier.fontFamily,
                    verify: async ({ ref, cellWidth, cellHeight }) => {
                      const region = getComparisonRegion(ref)
                      if (!region) {
                        throw new Error(`No retained RGBA region for font fingerprint capture ${ref}`)
                      }
                      return windowsFontVerifier!.verify({
                        rgba: region.rgba,
                        stripWidth: region.width,
                        cellWidth,
                        cellHeight,
                      })
                    },
                  },
                }),
                ...(linuxFontVerifier && {
                  linuxLigatureFont: {
                    family: linuxFontVerifier.fontFamily,
                    verify: async ({ ref, cellWidth, cellHeight }) => {
                      const region = getComparisonRegion(ref)
                      if (!region) {
                        throw new Error(`No retained RGBA region for font fingerprint capture ${ref}`)
                      }
                      return linuxFontVerifier!.verify({
                        rgba: region.rgba,
                        stripWidth: region.width,
                        cellWidth,
                        cellHeight,
                      })
                    },
                  },
                }),
                ...(captureInstallationRefusal && { captureGeometryRefusal: captureInstallationRefusal }),
                ...(capture && !textCapture && captureSettleMs !== undefined && { captureSettleMs }),
                ...(capture && !textCapture && captureDuringSettle !== undefined && { captureDuringSettle }),
                ...(textCapture && { captureKind: "text-cells" as const }),
                ...(!textCapture && textCellsCapture && { textCellsCapture }),
                ...(input && { input }),
                ...(macLinkClick && { macLinkClick }),
                ...(macCmuxMarks && { macCmuxMarks }),
                ...(macTerminalAppMark && { macTerminalAppMark }),
                ...(macOsc9Progress && { macOsc9Progress }),
                ...(cmuxOsc9Progress && { cmuxOsc9Progress }),
                ...(conhostOsc52ReadWindowCheck && { conhostOsc52ReadWindowCheck }),
                ...(kind === "windowsHosted" &&
                  !muxSubject &&
                  measuredTerminal.name === "conhost" &&
                  process.env.GITHUB_ACTIONS === "true" &&
                  process.env.RUNNER_ENVIRONMENT === "github-hosted" &&
                  selectedIds.includes("extensions.osc9-progress") &&
                  consoleCapture?.createTaskbarProgress && {
                    conhostTaskbarProgress: consoleCapture.createTaskbarProgress(),
                  }),
                ...(windowsOsc8Link && { windowsOsc8Link }),
                ...(editorOsc9Notification && { editorOsc9Notification }),
                ...(macOsc440Audio && { macOsc440Audio }),
                ...(macOsc5522Write && { macOsc5522Write }),
                ...(macOsc22Pointer && { macOsc22Pointer }),
                ...(macOsc555Stream && { macOsc555Stream }),
                ...(macSmoothScrollStream && { macSmoothScrollStream }),
                ...(macSyncOutputStream && { macSyncOutputStream }),
                ...(windowsSyncOutputStream && { windowsSyncOutputStream }),
                ...(macOsc0 && { macOsc0 }),
                ...(macOsc1 && { macOsc1 }),
                ...(warpNewTabOsc7 && { warpNewTabOsc7 }),
                ...(viewportScroll && { viewportScroll }),
                ...(darwinColorScheme && { darwinColorScheme }),
                ...(ownedTerminal && { ownedTerminal }),
                ...(xtermTraceCapture && { xtermTraceCapture: true }),
                ...(xtermTraceControlRecordPath && { xtermTraceControlRecordPath }),
                ...(xtermDeliveredBuild && { xtermDeliveredBuild }),
                ...(ghosttyParserControlRecordPath && { ghosttyParserControlRecordPath }),
                ...(ghosttyDeliveredBuild && { ghosttyDeliveredBuild }),
                ...(readParserTrace && { readParserTrace }),
                ...(readCmuxNotifications && { readCmuxNotifications }),
                ...(ownedTerminal?.observeWrite && { onWrite: ownedTerminal.observeWrite.bind(ownedTerminal) }),
                ...(geometryCorroboration && { geometryCorroboration }),
                ...(prepareCapture && { prepareCapture }),
                ...(finishCapture && { finishCapture }),
              })
              consoleStop?.signal.throwIfAborted()
              warpTabStop.signal.throwIfAborted()
              if (sessionBus) result.rawReplies["collector.sessionBus"] = JSON.stringify(sessionBus)
              const drift =
                declarationVersion === undefined
                  ? undefined
                  : declarationDrift({
                      kind: muxSubject?.kind ?? "term",
                      id: measuredTerminal.name,
                      version: declarationVersion,
                      os: terminal.os,
                    })
              // 34555: the run file names a version with no reviewed rows next to the versions that have them.
              if (drift) result.rawReplies["collector.declarationDrift"] = JSON.stringify(drift)
              if (inputInstallFact) result.rawReplies["collector.inputInstall"] = inputInstallFact
              if (sentinelFallbackFact) {
                result.rawReplies["collector.sentinelFallback"] = sentinelFallbackFact
                for (const featureId of sentinelFallbackRows) {
                  result.rawReplies[`${featureId}.sentinelFallback`] = sentinelFallbackFact
                }
              }
              if (identityQuery) {
                result.rawReplies["collector.xtversion"] = identityQuery.raw
                result.rawReplies["collector.xtversionQuery"] = JSON.stringify(identityQuery)
              }
              if (da2Query) {
                result.rawReplies["collector.da2"] = da2Query.raw
                result.rawReplies["collector.da2Query"] = JSON.stringify({ sequence: "\x1b[>c", ...da2Query })
              }
              if (clipboardReadAllowed !== undefined) {
                result.rawReplies[CLIPBOARD_READ_ALLOWED_KEY] = clipboardReadAllowed
              }
              if (captureCalibration) {
                result.rawReplies["collector.captureCalibration"] = JSON.stringify(captureCalibration)
              }
              if (preflightCallLog !== undefined) result.rawReplies[CAPTURE_PREFLIGHT_LOG] = preflightCallLog
              // Cut 0 SCStream diagnostic (#34529 Piece 48): hosted Mac only, after the last row, only when
              // modes.synchronized-output ran. Writes ONLY numbers to $OUT/scstream-cut0.json, cleans the
              // screen afterwards, and never alters any probe row or exit code. Removed once the number is read.
              if (
                kind === "darwinHosted" &&
                !muxSubject &&
                process.env.GITHUB_ACTIONS === "true" &&
                process.env.RUNNER_ENVIRONMENT === "github-hosted" &&
                captureDirectory !== undefined &&
                darwinCaptureWindowId !== undefined &&
                darwinInputHelperPath !== undefined &&
                ownedTerminal?.appPid !== undefined &&
                selectedIds.includes("modes.synchronized-output")
              ) {
                const cut0OutDir = dirname(captureDirectory)
                try {
                  await runDarwinCaptureProbe({
                    helperPath: darwinInputHelperPath,
                    appPid: ownedTerminal.appPid,
                    windowId: darwinCaptureWindowId,
                    outDir: cut0OutDir,
                    durationMs: 1_500,
                    fps: 60,
                    sentinelRgb: [255, 0, 255],
                    sentinelCycles: 10,
                    sentinelIntervalMs: 100,
                    writeSentinel: (_cycle, on) => {
                      if (on) {
                        out.write(
                          "\x1b[?25l\x1b[48;2;255;0;255m" +
                            Array.from({ length: 5 }, (_, row) => `\x1b[${row + 2};2H          `).join("") +
                            "\x1b[0m",
                        )
                      } else {
                        out.write("\x1b[0m\x1b[2J\x1b[H")
                      }
                    },
                  })
                } catch (error) {
                  if (!(error instanceof DarwinCaptureProbeRefusalError)) {
                    const refusal = error instanceof Error ? error.message : String(error)
                    writeFileSync(
                      join(cut0OutDir, "scstream-cut0.json"),
                      `${JSON.stringify(
                        {
                          cut: "scstream-cut0",
                          hostedOnly: true,
                          permission: false,
                          promptDetected: null,
                          helperState: "unknown",
                          errorCode: null,
                          refusal,
                          targetWindowId: darwinCaptureWindowId,
                          durationMs: 1_500,
                          requestedFps: 60,
                          elapsedMs: 0,
                          preCensusMs: null,
                          postCensusMs: null,
                          frameCount: 0,
                          achievedFps: 0,
                          gapsMs: null,
                          attemptedCycles: 10,
                          countedCycles: 0,
                          droppedCycles: 10,
                          sufficientSamples: false,
                          statement: "no-statement",
                          writeToDisplayedMs: null,
                          writeToReceivedMs: null,
                          probeResultsEmitted: 0,
                        },
                        null,
                        2,
                      )}\n`,
                      "utf8",
                    )
                  }
                } finally {
                  out.write("\x1b[0m\x1b[2J\x1b[H\x1b[?25h")
                }
              }
              if (!disposeQualifiedWindow) await drainStdin(1000)
              return result
            },
            out,
            clipboard ? clipboard.assertOwned.bind(clipboard) : undefined,
          ),
        out,
      )
    } catch (error) {
      if (consoleStop?.signal.aborted && consoleCapture?.consoleWindow) {
        // The foreground may now belong to another app. Only the original console may be pictured.
        const featureId = "collector.consoleInputStopped"
        try {
          consoleCapture.consoleWindow.assertOwned()
          const { result } = await consoleCapture.captureRaw({ featureId, role: "control", label: featureId })
          draft.screenshotRefs = [...(draft.screenshotRefs ?? []), result.frame.ref]
          draft.rawReplies[featureId] = result.frame.ref
        } catch (captureError) {
          draft.rawReplies[featureId] = `Owned window picture refused: ${String(captureError)}`
        }
        consoleStop.signal.throwIfAborted()
      }
      throw error
    } finally {
      darwinTitleRead = undefined
      try {
        await ownedTerminal?.dispose()
      } finally {
        disposeDarwinInputHelper?.()
      }
    }
    if (darwinInputBuildEvidence) batch.rawReplies["collector.inputHelperBuild"] = darwinInputBuildEvidence
    // Named for what it is now: the row names the measured app, not the helper (@cto 2cbd8483).
    if (darwinInputGrantEvidence) batch.rawReplies["collector.inputAppGrant"] = darwinInputGrantEvidence
    if (ownedTerminal) batch.rawReplies["collector.terminalOwnership"] = ownedTerminal.summary
    if (clipboard) batch.rawReplies["collector.clipboardFixture"] = clipboard.summary
    const measuredVersion =
      (terminal.name === "windows-terminal" || terminal.name === "alacritty") && batch.appLaunch?.platform === "win32"
        ? batch.appLaunch.productVersion
        : resolveMeasuredAppVersion(measuredTerminal.name, measuredTerminal.version, batch.rawReplies)
    const subject: ProbeSubject = muxSubject
      ? { ...muxSubject, version: measuredVersion }
      : {
          ...appSubject,
          // Windows Terminal uses its parsed launched-executable ProductVersion; other apps use terminal
          // identity replies. alacritty reports none at all -
          // XTVERSION answers with nothing and neither TERM_PROGRAM nor TERM_PROGRAM_VERSION is set - so
          // it is "unknown" here, which provenance can never agree with. When the APPARATUS declared a
          // version for this target (the launcher passes TERMINFO_TARGET_VERSION in the image
          // environment; it is never read back out of the ownership receipt), write that declaration
          // instead. The value is NOT a version the terminal reported - the raw replies show it reported
          // none - and the provenance check still does its work: the binary's own `--version` must agree
          // with the declaration. A non-apparatus run has no declaration, so "unknown" stays as before.
          version: declaredAppVersion(measuredVersion, process.env.TERMINFO_TARGET_VERSION),
        }
    const provenance =
      provenancePath && !muxSubject
        ? parseRunProvenance(provenanceSource, subject, { probeHash, sourceRevision }, provenancePath)
        : undefined
    if (provenancePath && !provenance && !outerApp?.provenance) {
      throw new Error(`Missing runtime provenance in ${provenancePath}`)
    }
    if (provenance) subject.config = provenance.fixture.config
    if (clipboard) {
      clipboardConfigAgrees(outerApp?.provenance ?? provenance, clipboard)
      if (clipboard.profile !== "default") subject.permissions = clipboard.permissions
    }
    // Retain owned binary proof for placement; collector drafts never claim verified identity.
    const historyIdentity = ownedTerminal?.getScrollback
      ? verifyTerminalIdentity(subject.id, batch.rawReplies)
      : undefined
    const historyControl = ownedTerminal?.historyControl?.()
    if (historyControl) batch.rawReplies["collector.historyControl"] = JSON.stringify(historyControl)
    // The cmux arm's evidence belongs in the persisted run, not only on the object the collector keeps
    // (@dev/1 peer read 2026-11-13): the grant's outcome and the last read reduced to facts. Serializing
    // here evaluates the live getter, so the record carries the read that happened — never its text, which
    // is the pane transcript (@cto REVISE 2026-11-13).
    const cmuxEvidence = cmuxHistoryEvidence(ownedTerminal?.cmuxHistory)
    if (cmuxEvidence !== undefined) Object.assign(batch.rawReplies, cmuxEvidence)
    // An arm that reads through a separate CLI (WezTerm, 31741) names THAT program: the launched
    // shell's bytes cannot explain a count the terminal's own CLI produced — and when that CLI's proof was
    // not measured, naming the shell's binary instead would be the silent substitution this comment
    // forbids (@dev/18 peer read). A CLI arm therefore reports unmeasured rather than borrowing.
    const historyExecutable =
      ownedTerminal?.historyReadsThroughCli === true
        ? ownedTerminal.historyExecutable
        : (ownedTerminal?.muxAttachmentProof?.executable ?? provenance?.executable)
    const hasHistoryExecutable = Boolean(
      historyExecutable?.path && /^[a-f0-9]{64}$/u.test(historyExecutable.sha256) && historyExecutable.version,
    )
    // One reason, chosen once: an unproven CLI arm says so in its own words instead of reading like an arm
    // that simply never needed a binary.
    const historyIdentityReason = hasHistoryExecutable
      ? undefined
      : ownedTerminal?.historyReadsThroughCli === true
        ? (ownedTerminal.historyExecutableUnmeasured ??
          "owned scrollback CLI proof unmeasured: this arm reads through the terminal's own CLI, and no other binary explains its count")
        : "owned scrollback binary path, sha256 and version unavailable"
    if (historyIdentity) {
      batch.rawReplies["collector.historyIdentityCheck"] = JSON.stringify({
        ...historyIdentity,
        ...(historyExecutable && { executable: historyExecutable }),
        ...(historyIdentityReason !== undefined && { reason: historyIdentityReason }),
      })
    }
    const captured: CapturedRunDraft = {
      ...draft,
      subject,
      ...(provenance && { provenance }),
      ...(outerApp && { outerApp }),
      identity: "unverified",
      measuredAt: new Date().toISOString(),
      origin: { kind: "collector", ...(batch.appLaunch && { appLaunch: batch.appLaunch }) },
      rawReplies: { ...draft.rawReplies, ...batch.rawReplies },
      assertions: batch.assertions,
      screenshotRefs: batch.screenshotRefs,
      ...((batch.textSnapshotRefs?.length ?? 0) > 0 && { textSnapshotRefs: batch.textSnapshotRefs }),
      ...(textQualification === undefined ? {} : { textQualification }),
      results: batch.results,
    }
    if (disposeQualifiedWindow) {
      captured.rawReplies["collector.windowDisposal"] =
        kind === "darwinHosted"
          ? "owned-window-disposal: measured prior modes not restored; pending the hosted workflow's exact-window close and absence proof"
          : "owned-window-disposal: measured prior modes not restored; pending launcher daemon stop, exact-window close and absence proof"
      captured.rawReplies["collector.collectionStatus"] =
        `Collected selected probe results; draft ${captured.runId} awaits final writer`
    }
    const fontResult = captured.results.find((result) => result.featureId === "extensions.font-ligatures")
    const fontReview = fontResult?.tests.find((test) => test.id === "review")
    if (fontResult && fontReview) {
      const fontSource = provenance?.fixture.font
      if (fontSource !== undefined) {
        captured.rawReplies["collector.fontSource"] = fontSource
        // Current evidence projections bind explicit cell references, not unrelated collector fields.
        fontReview.rawReplyRef = "collector.fontSource"
      }
      if (fontReview.status === "probe-todo") {
        let proofState = "absent"
        let detail = "no structured native font source proof retained"
        if (fontSource !== undefined) {
          try {
            const receipt: unknown = JSON.parse(fontSource)
            if (
              receipt !== null &&
              typeof receipt === "object" &&
              "proofState" in receipt &&
              typeof receipt.proofState === "string"
            ) {
              proofState = ["absent", "failed to load", "inconclusive", "source-capable"].includes(receipt.proofState)
                ? receipt.proofState
                : "inconclusive"
              detail = `retained proof state ${receipt.proofState}; it does not decide the ligature`
              if ("reason" in receipt && typeof receipt.reason === "string" && receipt.reason !== "") {
                detail += `: ${receipt.reason}`
              }
            }
          } catch (error) {
            detail = `cannot read structured fixture.font: ${error instanceof Error ? error.message : String(error)}`
          }
        }
        fontReview.reason = `#32062 font control: ${proofState}; ${detail}`
        fontResult.reason = fontReview.reason
      }
    }
    recordTextQualificationTests(
      captured,
      manifest,
      retainedTextSnapshots,
      textQualificationStartedAt ? { scope: "probe", startedAt: textQualificationStartedAt } : undefined,
    )
    if (retainedArtifacts.size > 0) {
      captured.rawReplies["collector.traceManifest"] = JSON.stringify({ blobs: [...retainedArtifacts.values()] })
    }
    if (launchSettledAt !== undefined) stampMsAfterLaunchSettle(captured.results, launchSettledAt)
    recordCollectorAttempt(captured, { ids: selectedIds, startedAt: collectionStartedAt, result: "completed" })
    if (collectionStartedMs !== undefined) captured.collectorDurationMs = Date.now() - collectionStartedMs
    Object.assign(draft, captured)
    checkpoint()
    return captured
  } catch (error) {
    const diagnostic = error instanceof Error ? error.message : String(error)
    const result = error instanceof Error && error.name === "AbortError" ? "cancelled" : "failed"
    recordCollectorAttempt(draft, {
      ids: selectedIds,
      ...(collectionStartedAt && { startedAt: collectionStartedAt }),
      result,
      error: diagnostic,
    })
    if (result === "failed" && collectionStartedAt) {
      recordCollectionFailure(draft, collectionStartedAt, diagnostic, delegatedIds)
    } else if (result === "failed") {
      draft.rawReplies["collector.prerequisite"] = diagnostic
      draft.rawReplies["collector.failure"] = JSON.stringify({
        name: error instanceof Error ? error.name : "Error",
        error: diagnostic,
        nothingMeasured: true,
        ...(error instanceof Error && "captureCommand" in error ? { captureCommand: error.captureCommand } : {}),
      })
      for (const row of draft.results) {
        if (row.status === "probe-todo" && selectedIds.includes(row.featureId)) row.reason = diagnostic
      }
    }
    if (launchSettledAt !== undefined) stampMsAfterLaunchSettle(draft.results, launchSettledAt)
    checkpoint()
    throw error
  }
}

interface DaemonInfo {
  pid: number
  port: number
  terminal: string
  terminalVersion: string
  os: string
  osVersion: string
  started: string
  token: string
  runId: string
}

function register(info: DaemonInfo): string {
  mkdirSync(DAEMON_DIR, { recursive: true, mode: 0o700 })
  const filename = `${info.terminal}-${info.pid}.json`
  const filepath = join(DAEMON_DIR, filename)
  writeFileSync(filepath, JSON.stringify(info, null, 2), { flag: "wx", mode: 0o600 })
  return filepath
}

function unregister(filepath: string) {
  try {
    unlinkSync(filepath)
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return
    throw new Error(
      `Could not remove daemon registration ${filepath}: ${err instanceof Error ? err.message : String(err)}`,
    )
  }
}

export function listDaemons(): DaemonInfo[] {
  let files: string[]
  try {
    files = readdirSync(DAEMON_DIR).filter((f) => f.endsWith(".json"))
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return []
    throw new Error(
      `Could not list daemon registrations in ${DAEMON_DIR}: ${err instanceof Error ? err.message : String(err)}`,
    )
  }
  return files.map((file) => {
    const filepath = join(DAEMON_DIR, file)
    try {
      const data = JSON.parse(readFileSync(filepath, "utf-8")) as DaemonInfo
      if (!Number.isInteger(data.pid) || !Number.isInteger(data.port) || !/^[0-9a-f]{64}$/.test(data.token)) {
        throw new Error("missing or invalid pid, port, or token")
      }
      return data
    } catch (err) {
      throw new Error(`Invalid daemon registration ${filepath}: ${err instanceof Error ? err.message : String(err)}`)
    }
  })
}

/**
 * A handed run identity is the draft's identity, so a capture identity naming another run is refused by
 * name before any collection, rather than discovered by the composer a pass later (#34018). A daemon
 * started by hand serves many runs, so each of its collections mints its own identity instead.
 */
function daemonCaptureIdentity(launchedRunId: string | undefined): { captureRunId: string } | { refusal: string } {
  const captureRunId = resolveCaptureRunId({ expectedLaunchRunId: launchedRunId })
  if (launchedRunId === undefined || captureRunId === launchedRunId) return { captureRunId }
  return {
    refusal: `Capture identity ${captureRunId} differs from this daemon's launch run ${launchedRunId}; TERMINFO_CAPTURE_RUN_ID must name the same run or the draft cannot carry the run's identity`,
  }
}

/**
 * A draft is created with `wx`: one run holds one draft. A second collection under the same run would
 * fork that custody, so name the second attempt and say what to do about it, instead of surfacing the
 * filesystem's EEXIST and an internal absolute draft path.
 */
async function collectOrRefuseRepeatedRun<T>(
  res: ServerResponse,
  captureRunId: string,
  collect: () => Promise<T>,
): Promise<T | undefined> {
  try {
    return await collect()
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code !== "EEXIST") throw error
    res.statusCode = 409
    res.end(
      JSON.stringify({
        error: `Run ${captureRunId} already holds a draft; a second collection in the same run would fork its custody — start a new run (a new daemon) instead of collecting again`,
      }),
    )
    return undefined
  }
}

export function startDaemon(port = 0): void {
  let ids: string[] | undefined
  if (process.env.TERMINFO_PROBE_IDS !== undefined) {
    let value: unknown
    try {
      value = JSON.parse(process.env.TERMINFO_PROBE_IDS)
    } catch {
      throw new Error("Invalid TERMINFO_PROBE_IDS JSON")
    }
    ids = collectorIds(value, "TERMINFO_PROBE_IDS")
    const resolved = resolveProbeIds(ids)
    if (resolved.result === "invalid") {
      if (resolved.unknownIds.length) {
        throw new Error(`Unknown or inapplicable TERMINFO_PROBE_IDS: ${JSON.stringify(resolved.unknownIds)}`)
      }
      throw new Error(`Duplicate TERMINFO_PROBE_IDS: ${JSON.stringify(ids)}`)
    }
  }
  const terminal = detectTerminal()
  const token = randomBytes(32).toString("hex")
  // A launcher hands the run's identity; a daemon started by hand serves as many collections as the
  // operator asks for, and each of those is its own run. Which one this is decides whether a draft may
  // be named by the launch identity at all (#34018).
  const launchedRunId =
    process.env.TERMINFO_RUN_ID && /^[0-9a-f]{32}$/.test(process.env.TERMINFO_RUN_ID)
      ? process.env.TERMINFO_RUN_ID
      : undefined
  const runId = launchedRunId ?? randomBytes(16).toString("hex")

  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    // 34753: named outside the request body so a post-admission failure can point the log at the
    // draft record it left behind, even though its HTTP body is terminated instead of answered.
    let captureRunId: string | undefined
    // 34995: set only by THIS request's admission (its own draft reservation), never inferred from a draft
    // file existing, which another request in the same run may have written.
    let draftReserved = false
    const admitted = (stream: { admitted: () => void }) => () => {
      draftReserved = true
      stream.admitted()
    }
    void (async () => {
      res.setHeader("Content-Type", "application/json")

      const url = new URL(req.url ?? "/", `http://localhost`)
      const mutatesTTY = url.pathname === "/probe" || url.pathname === "/probe/single" || url.pathname === "/query"
      if (mutatesTTY) {
        const supplied = req.headers.authorization?.replace(/^Bearer /, "") ?? ""
        const expected = Buffer.from(token)
        const actual = Buffer.from(supplied)
        const authorized = actual.length === expected.length && timingSafeEqual(actual, expected)
        const origin = req.headers.origin
        const sameOrigin = !origin || origin === `http://${req.headers.host}`
        if (!authorized || !sameOrigin) {
          res.statusCode = 403
          res.end(JSON.stringify({ error: "TTY mutation requires this daemon's token and same origin" }))
          return
        }
      }

      if (url.pathname === "/info") {
        res.end(
          JSON.stringify({
            terminal: terminal.name,
            terminalVersion: terminal.version,
            pid: process.pid,
            runId,
            os: terminal.os,
            osVersion: terminal.osVersion,
            probes: "loaded-at-start",
          }),
        )
        return
      }

      if (url.pathname === "/probe") {
        let requestedIds = ids
        let terminalAppOwner: TerminalAppOwnerAssertion | undefined
        let processOwner: ProcessOwnerAssertion | undefined
        if (req.method === "POST") {
          try {
            const body: unknown = JSON.parse(await readBody(req))
            // A client still built for the retired arm is told so by name, not given a shape error.
            if (body && typeof body === "object" && ("ownedAppOwner" in body || "ownedApp" in body)) {
              throw new Error(RETIRED_OWNED_APP_REFUSAL)
            }
            if (
              !body ||
              typeof body !== "object" ||
              Array.isArray(body) ||
              Object.keys(body).some((key) => key !== "terminalAppOwner" && key !== "processOwner" && key !== "ids") ||
              ["terminalAppOwner", "processOwner"].filter((key) => key in body).length > 1
            ) {
              throw new Error("Invalid probe request shape")
            }
            if ("ids" in body) requestedIds = collectorIds(body.ids, "probe request ids")
            if ("terminalAppOwner" in body) {
              terminalAppOwner = parseTerminalAppOwner(body.terminalAppOwner)
              if (terminalAppOwner.launchRunId !== runId || terminalAppOwner.workerPid !== process.pid) {
                throw new Error("Terminal.app owner assertion differs from this daemon's launch run or PID")
              }
            }
            if ("processOwner" in body) {
              processOwner = parseProcessOwnerAssertion(body.processOwner)
              if (processOwner.launchRunId !== runId || processOwner.workerPid !== process.pid) {
                throw new Error("Process owner assertion differs from this daemon's launch run or PID")
              }
            }
          } catch (error) {
            res.statusCode = 400
            res.end(JSON.stringify({ error: error instanceof Error ? error.message : String(error) }))
            return
          }
        } else if (req.method !== "GET") {
          res.statusCode = 405
          res.end(JSON.stringify({ error: "Probe collection requires GET or POST" }))
          return
        }
        const identity = daemonCaptureIdentity(launchedRunId)
        if ("refusal" in identity) {
          res.statusCode = 400
          res.end(JSON.stringify({ error: identity.refusal }))
          return
        }
        captureRunId = identity.captureRunId
        console.log(
          s.dim(`[${new Date().toISOString()}] Running ${requestedIds?.length ?? ALL_PROBES.length} probes...`),
        )
        // 34753: stream this response once the draft reservation admits it, so a long collection is
        // not a silent socket; a client that leaves mid-run aborts the collection below.
        const stream = openProbeResponse(res, captureRunId)
        const collected = await collectOrRefuseRepeatedRun(res, captureRunId, () =>
          collectProbeRun({
            ...(requestedIds !== undefined && { ids: requestedIds }),
            terminalAppOwner,
            processOwner,
            expectedLaunchRunId: runId,
            captureRunId,
            onAdmitted: admitted(stream),
            signal: stream.signal,
          }),
        ).finally(() => stream.release())
        if (collected === undefined) return
        const run = collected
        if (!run.rawReplies["collector.windowDisposal"]) {
          console.log(
            s.dim(
              requestedIds?.length === 0
                ? `Empty selection; draft ${run.runId} retained; no probes executed`
                : `Collected selected probe results; draft ${run.runId} awaits final writer`,
            ),
          )
        }
        const payload = JSON.stringify(run)
        if (payload.length >= 4 * 1024 * 1024 && typeof Bun !== "undefined") Bun.gc(true)
        res.end(payload)
        return
      }

      if (url.pathname === "/probe/single") {
        const probeId = url.searchParams.get("id")
        if (!probeId) {
          res.statusCode = 400
          res.end(JSON.stringify({ error: "Missing ?id= parameter" }))
          return
        }
        const probes = ALL_PROBES
        const probe = probes.find((p) => p.id === probeId)
        if (!probe) {
          res.statusCode = 404
          res.end(JSON.stringify({ error: `Unknown probe: ${probeId}` }))
          return
        }

        const identity = daemonCaptureIdentity(launchedRunId)
        if ("refusal" in identity) {
          res.statusCode = 400
          res.end(JSON.stringify({ error: identity.refusal }))
          return
        }
        captureRunId = identity.captureRunId // 35014: the failure line names this run, as /probe does
        const stream = openProbeResponse(res, identity.captureRunId)
        const collected = await collectOrRefuseRepeatedRun(res, identity.captureRunId, () =>
          collectProbeRun({
            ids: [probeId],
            expectedLaunchRunId: launchedRunId,
            captureRunId: identity.captureRunId,
            onAdmitted: admitted(stream),
            signal: stream.signal,
          }),
        ).finally(() => stream.release())
        if (collected === undefined) return
        res.end(JSON.stringify(collected))
        return
      }

      if (url.pathname === "/query" && req.method === "POST") {
        // Execute raw escape sequence commands in this terminal
        // POST body: { commands: [{ write: "\\x1b[6n", read: "\\x1b\\[(\\d+);(\\d+)R", timeout?: 1000 }, ...] }
        try {
          const body = await readBody(req)
          const { commands } = JSON.parse(body) as {
            commands: Array<{ write?: string; read?: string; timeout?: number; measure?: string }>
          }
          if (!Array.isArray(commands)) {
            res.statusCode = 400
            res.end(JSON.stringify({ error: "commands must be an array" }))
            return
          }
          if (
            commands.length > 64 ||
            commands.some(
              (cmd) =>
                typeof cmd !== "object" ||
                cmd === null ||
                (cmd.write !== undefined && (typeof cmd.write !== "string" || cmd.write.length > 16384)) ||
                (cmd.measure !== undefined && (typeof cmd.measure !== "string" || cmd.measure.length > 16384)) ||
                (cmd.read !== undefined && (typeof cmd.read !== "string" || cmd.read.length > 512)) ||
                (cmd.timeout !== undefined &&
                  (!Number.isInteger(cmd.timeout) || cmd.timeout < 1 || cmd.timeout > 5000)),
            )
          ) {
            res.statusCode = 400
            res.end(JSON.stringify({ error: "commands exceed count, size, or timeout limits" }))
            return
          }

          const results: Array<{
            response?: string | null
            width?: Awaited<ReturnType<TermProbeSource["measureRenderedWidth"]>>
            error?: string
          }> = []

          await withRawMode(async () => {
            process.stdout.write("\x1b[0m\x1b[2J\x1b[H")
            for (const cmd of commands) {
              try {
                if (cmd.measure) {
                  // Measure rendered width of a string
                  const { measureRenderedWidth } = await import("./tty.ts")
                  const width = await measureRenderedWidth(cmd.measure)
                  results.push({ width })
                } else if (cmd.write && cmd.read) {
                  // Write sequence, read response
                  const { query } = await import("./tty.ts")
                  const match = await query(unescapeSequence(cmd.write), new RegExp(cmd.read), cmd.timeout ?? 1000)
                  results.push({ response: match ? match[0] : null })
                } else if (cmd.write) {
                  // Just write, no response expected
                  process.stdout.write(unescapeSequence(cmd.write))
                  results.push({ response: "ok" })
                } else {
                  results.push({ error: "command needs write, read, or measure" })
                }
              } catch (err) {
                results.push({ error: err instanceof Error ? err.message : String(err) })
              }
            }
            process.stdout.write("\x1b[0m\x1b[2J\x1b[H")
            await drainStdin(500)
          })
          console.log(s.dim(`[${new Date().toISOString()}] Executed ${commands.length} commands`))
          res.end(JSON.stringify({ terminal: terminal.name, results }))
        } catch (err) {
          res.statusCode = err instanceof RangeError ? 413 : 400
          res.end(JSON.stringify({ error: err instanceof Error ? err.message : String(err) }))
        }
        return
      }

      // Default: show help
      res.end(
        JSON.stringify({
          endpoints: {
            "/info": "Terminal info",
            "/probe": "Run all probes loaded at daemon startup",
            "/probe/single?id=sgr.bold": "Run single probe",
            "/query": "POST — execute raw escape sequence commands",
          },
          terminal: terminal.name,
          version: terminal.version,
        }),
      )
    })().catch((err) => {
      console.error(requestFailurePrefix(captureRunId, draftReserved), err)
      if (res.headersSent) res.destroy(err instanceof Error ? err : new Error(String(err)))
      else {
        res.statusCode = 500
        res.end(
          JSON.stringify({
            name: err instanceof Error ? err.name : "Error",
            error: err instanceof Error ? err.message : String(err),
            ...(err instanceof Error && "captureCommand" in err ? { captureCommand: err.captureCommand } : {}),
          }),
        )
      }
    })
  })

  server.listen(port, "127.0.0.1", () => {
    const addr = server.address()
    if (!addr || typeof addr === "string") return
    const actualPort = addr.port

    const info: DaemonInfo = {
      pid: process.pid,
      port: actualPort,
      terminal: terminal.name,
      terminalVersion: terminal.version,
      os: terminal.os,
      osVersion: terminal.osVersion,
      started: new Date().toISOString(),
      token,
      runId,
    }

    const filepath = register(info)

    console.log(s.yellow(`! Probe daemon listening on localhost:${actualPort}; stop with Ctrl+C when done.\n`))
    console.log(`${s.bold("terminfo.dev")} daemon running\n`)
    console.log(`  Terminal:  ${s.bold(terminal.name)} ${terminal.version}`)
    console.log(`  Port:      ${s.bold(String(actualPort))}`)
    console.log(`  Probes:    loaded at startup (restart after definitions change)`)
    console.log(``)
    console.log(`  Test:   use the registered daemon token to authorize /probe`)
    console.log(`  Info:   curl http://localhost:${actualPort}/info`)
    console.log(`  Single: /probe/single?id=sgr.bold (token required)`)

    // Clean up on exit
    const cleanup = () => {
      let exitCode = 0
      try {
        unregister(filepath)
      } catch (err) {
        console.error(err)
        exitCode = 1
      }
      server.close()
      process.exit(exitCode)
    }
    process.on("SIGINT", cleanup)
    process.on("SIGTERM", cleanup)
  })
}

/** Read full request body */
function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let size = 0
    req.on("data", (chunk: Buffer) => {
      size += chunk.length
      if (size > 65536) {
        reject(new RangeError("Query body exceeds 64 KiB"))
      } else chunks.push(chunk)
    })
    req.on("end", () => resolve(Buffer.concat(chunks).toString()))
    req.on("error", reject)
  })
}

/** Convert \\x1b notation to actual escape characters */
function unescapeSequence(s: string): string {
  return s
    .replace(/\\x([0-9a-fA-F]{2})/g, (_: string, hex: string) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/\\e/g, "\x1b")
    .replace(/\\n/g, "\n")
    .replace(/\\r/g, "\r")
    .replace(/\\t/g, "\t")
}
