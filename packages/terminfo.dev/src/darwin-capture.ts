import { spawn } from "node:child_process"
import { createHash, randomBytes } from "node:crypto"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  MAC_SMOOTH_SCROLL_MARKER_RGB,
  MAC_SYNC_OUTPUT_MARKER_RGB,
  OTHER_WINDOW_OPENED,
  type MacOsc555RetainedPicture,
  type MacSmoothScrollFrameSummary,
  type MacStreamFrameStatus,
  type MacStreamFrameSummary,
  type TermProbeSource,
} from "@terminfo/probe-defs"
import {
  HeldMemoryBuffers,
  command,
  convertCapture,
  converterIdentity,
  finishCapture,
  retain,
  type CapturedFrame,
  type NamedTextOrigin,
  type OriginResolver,
} from "./capture-core.ts"
import { decodePngBytes, encodeRgbaPng } from "./png-decode.ts"
import type { ProbeCapture } from "./probes/unified.ts"

/**
 * The window census and the restore confirmation are one osascript query each and normally answer in
 * milliseconds. They own this budget (#34892): a cold WebGPU first paint can consume the calibration
 * paint deadline, and sharing that one budget let our own timeout kill the census, which then read back
 * as the app's bare SIGKILL in 71 rows of run 44267909484.
 */
const DARWIN_CENSUS_TIMEOUT_MS = 10_000
const DARWIN_TITLE_SETTLE_TIMEOUT_MS = 2_000

/**
 * The window image owns its own budget too (#35043). Giving the census its own 10 s (#34892) let the
 * census legally outlive the caller's paint deadline, and the image that followed was then handed a
 * deadline already in the past: `command` refuses "deadline expired before invocation" before it
 * spawns, so the collection died before grading a single cell. Anchored where the image runs, the
 * 0.12 s a screencapture actually takes always fits.
 */
const DARWIN_IMAGE_TIMEOUT_MS = 10_000

export interface DarwinWindow {
  id: number
  ownerPid: number
  layer: number
  bounds: { x: number; y: number; width: number; height: number }
}

/** One layer-0 window the measured app owns, as the census saw it, and why it was or was not the capture target. */
export interface DarwinOwnedWindow {
  window: DarwinWindow
  /** Null in a row that predates the all-windows census or whose window server omitted the key. */
  alpha: number | null
  onscreen: boolean | null
  sharingState: number | null
  memoryUsage: number | null
  /**
   * The window's title as the window server returned it, with the two failure shapes kept apart:
   * `present` false means the key was withheld (no Screen Recording grant for the caller, or the API
   * did not supply it) and is never a title; `present` true with `value` `""` is a real empty title,
   * which only a control can tell from a reader that failed. Names need the Screen Recording grant
   * the hosted workflow already makes; reading one spawns no AppleScript and asks no permission.
   */
  name: { present: boolean; value: string | null }
  /** Exactly one owned window is `selected`; every other names the rule that passed it over. */
  disposition: "selected" | "offscreen" | "transparent" | "smaller" | "rival"
}

/** The selection and the census it was made from: the proof that no other owned window was the terminal (30685). */
export interface DarwinWindowCensus {
  selected: DarwinOwnedWindow
  /** Every layer-0 window the app owns, largest first, the selected one included. */
  ownedWindows: DarwinOwnedWindow[]
  /** Foreign visible windows listed ahead of the selected window in CG z-order whose bounds overlap it (#34529). */
  frontForeignWindows: readonly DarwinWindow[]
}

/** The census the adapter measured when it was installed, before any pre-flight query: the existing
 * census object (the selected window, its observations, and every owned layer-0 window) plus the
 * moment it was taken. It proves the app owned exactly one visible layer-0 window AT INSTALL; it says
 * nothing about a frame's content or about a later window (@cto 2026-10-22, #30392 C1). */
export interface DarwinInstallCensus {
  /** The selected owned window, exactly as the install census measured it. */
  window: DarwinWindow
  observations: {
    sharingState: number | null
    memoryUsage: number | null
    alpha: number | null
    onscreen: boolean | null
  }
  ownedWindows: DarwinOwnedWindow[]
  takenAt: string
}

type DarwinCensusRow = Omit<DarwinOwnedWindow, "disposition">

/** Foreign, unclaimed windows still carry validated identities, without unrelated field decoding. */
interface DarwinIdentityOnly {
  id: number
  ownerPid: number
  identityOnly: true
  layer?: number | null
  bounds?: DarwinWindow["bounds"] | null
  alpha?: number | null
  onscreen?: boolean | null
}

function boundsOverlap(a: DarwinWindow["bounds"], b: DarwinWindow["bounds"]): boolean {
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height
}

const SCREENCAPTURE = "/usr/sbin/screencapture"
const WINDOW_IMAGE_REFUSAL = "could not create image from window"

/**
 * Select the app's one visible window: owned by `appPid`, layer 0, onscreen and not fully transparent.
 * An app that keeps several such windows (cmux keeps two or three, 30390) measures its largest; two
 * sharing the largest area are indistinguishable and refuse. The census of every owned layer-0 window
 * is returned beside the selection, so a run shows which windows were passed over and why (30685).
 */
export function censusDarwinWindows(
  rows: unknown,
  appPid: number,
  /** The window id the launch receipt recorded for THIS run, when the arm has one. */
  expectedWindowId?: number,
  windowSelection: "largest" | "unique" = "largest",
  windowTitleToken?: string,
): DarwinWindowCensus {
  if (!Number.isSafeInteger(appPid) || appPid < 2 || !Array.isArray(rows)) {
    throw new Error("Darwin owned window census requires a measured app PID and window list")
  }
  const foreignCandidates: Array<{
    index: number
    window: DarwinWindow
    alpha: number | null
    onscreen: boolean | null
  }> = []
  const rowIndexById = new Map<number, number>()
  const census = rows.flatMap((row: unknown, rowIndex: number): DarwinCensusRow[] => {
    if (!row || typeof row !== "object" || Array.isArray(row)) {
      throw new Error("Darwin owned window census contains a non-object row")
    }
    const value = row as Record<string, unknown>
    if (value.identityOnly === true) {
      if (typeof value.id !== "number" || typeof value.ownerPid !== "number") {
        throw new Error("Darwin owned window census contains malformed identity or point bounds")
      }
      const identity: DarwinIdentityOnly = { id: value.id, ownerPid: value.ownerPid, identityOnly: true }
      if (identity.ownerPid === appPid || identity.id === expectedWindowId) {
        throw new Error(
          `Darwin census identity-only row matches an owned or claimed window: ${JSON.stringify(identity)}`,
        )
      }
      const fBounds = value.bounds
      if (fBounds && typeof fBounds === "object" && !Array.isArray(fBounds)) {
        const box = fBounds as Record<string, unknown>
        if (
          typeof box.x === "number" &&
          typeof box.y === "number" &&
          typeof box.width === "number" &&
          typeof box.height === "number" &&
          box.width > 0 &&
          box.height > 0
        ) {
          foreignCandidates.push({
            index: rowIndex,
            window: {
              id: value.id,
              ownerPid: value.ownerPid,
              layer: typeof value.layer === "number" ? value.layer : 0,
              bounds: { x: box.x, y: box.y, width: box.width, height: box.height },
            },
            alpha: typeof value.alpha === "number" ? value.alpha : null,
            onscreen: typeof value.onscreen === "boolean" ? value.onscreen : null,
          })
        }
      }
      return []
    }
    const bounds = value.bounds
    if (!bounds || typeof bounds !== "object" || Array.isArray(bounds)) {
      throw new Error("Darwin owned window census row lacks point bounds")
    }
    const box = bounds as Record<string, unknown>
    if (
      typeof value.id !== "number" ||
      typeof value.ownerPid !== "number" ||
      typeof value.layer !== "number" ||
      typeof box.x !== "number" ||
      typeof box.y !== "number" ||
      typeof box.width !== "number" ||
      typeof box.height !== "number"
    ) {
      throw new Error("Darwin owned window census contains malformed identity or point bounds")
    }
    rowIndexById.set(value.id, rowIndex)
    if (value.ownerPid !== appPid && box.width > 0 && box.height > 0) {
      foreignCandidates.push({
        index: rowIndex,
        window: {
          id: value.id,
          ownerPid: value.ownerPid,
          layer: value.layer,
          bounds: { x: box.x, y: box.y, width: box.width, height: box.height },
        },
        alpha: typeof value.alpha === "number" ? value.alpha : null,
        onscreen: typeof value.onscreen === "boolean" ? value.onscreen : null,
      })
    }
    return [
      {
        window: {
          id: value.id,
          ownerPid: value.ownerPid,
          layer: value.layer,
          bounds: { x: box.x, y: box.y, width: box.width, height: box.height },
        },
        alpha: typeof value.alpha === "number" ? value.alpha : null,
        onscreen: typeof value.onscreen === "boolean" ? value.onscreen : null,
        sharingState: typeof value.sharingState === "number" ? value.sharingState : null,
        memoryUsage: typeof value.memoryUsage === "number" ? value.memoryUsage : null,
        name: {
          present: value.namePresent === true,
          value: typeof value.name === "string" ? value.name : null,
        },
      },
    ]
  })
  const area = (row: DarwinCensusRow) => row.window.bounds.width * row.window.bounds.height
  const owned = census
    .filter((row) => row.window.ownerPid === appPid && row.window.layer === 0)
    .sort((a, b) => area(b) - area(a))
  const passedOver = (row: DarwinCensusRow): "offscreen" | "transparent" | null =>
    row.onscreen === false ? "offscreen" : row.alpha !== null && row.alpha <= 0 ? "transparent" : null
  const visible = owned.filter((row) => passedOver(row) === null)
  /**
   * A launch receipt's window id is the strongest identity this census can get, and it is a claim to
   * CHECK, never a shortcut past ownership: a named window that is absent, other-owned, layered,
   * offscreen or fully transparent refuses by name instead of falling back to the largest window.
   */
  const named = (id: number): DarwinCensusRow => {
    if (!Number.isSafeInteger(id) || id < 1) {
      throw new Error(`Darwin capture expected window id is not a positive integer: ${JSON.stringify(id)}`)
    }
    const row = census.find((candidate) => candidate.window.id === id)
    if (!row) {
      throw new Error(
        `Darwin capture expected owned window ${id}, but the window server census names no window with that id for app PID ${appPid}; owned layer-0 windows: ${JSON.stringify(owned)}`,
      )
    }
    const exclusion = passedOver(row)
    const refusal =
      row.window.ownerPid !== appPid
        ? `is owned by PID ${row.window.ownerPid}, not the launched app PID ${appPid}`
        : row.window.layer !== 0
          ? `is layer ${row.window.layer}, not layer 0`
          : exclusion === "offscreen"
            ? "is offscreen"
            : exclusion === "transparent"
              ? "is fully transparent"
              : null
    if (refusal) {
      throw new Error(
        `Darwin capture expected window ${id} ${refusal}; owned layer-0 windows for app PID ${appPid}: ${JSON.stringify(owned)}`,
      )
    }
    return row
  }
  let expected = expectedWindowId === undefined ? undefined : named(expectedWindowId)
  if (windowTitleToken !== undefined) {
    const matches = visible.filter(
      (row) =>
        row.onscreen === true &&
        row.alpha !== null &&
        row.alpha > 0 &&
        row.name.present &&
        row.name.value?.includes(windowTitleToken),
    )
    const [match] = matches
    if (matches.length !== 1 || !match) {
      const error = new Error(
        `Darwin capture requires one owned visible window with title token ${JSON.stringify(windowTitleToken)} for app PID ${appPid}; found ${matches.length} matches; owned layer-0 windows: ${JSON.stringify(owned)}`,
      )
      if (matches.length === 0) error.name = "DarwinWindowTitleMissing"
      throw error
    }
    if (expected !== undefined && expected !== match) {
      throw new Error(
        `Darwin capture title token matched window ${match.window.id}, but the owner named window ${expectedWindowId}`,
      )
    }
    expected = match
  }
  const best = expected ?? visible[0]
  // Two equal windows are indistinguishable only when nothing named one of them.
  const tied =
    expected === undefined && best !== undefined && visible.some((row) => row !== best && area(row) === area(best))
  if (!best || tied || (expected === undefined && windowSelection === "unique" && visible.length !== 1)) {
    // The macOS workflow greps collector.log for this wording (30624; scripts/measurement-workflows.test.ts pins it).
    throw new Error(
      `Darwin capture requires one owned visible window for app PID ${appPid}; found ${visible.length} candidates (owned, layer 0, onscreen, alpha > 0)${tied ? " sharing the largest area" : ""}; owned layer-0 windows with point bounds, alpha, onscreen, sharingState and memoryUsage: ${JSON.stringify(owned)}`,
    )
  }
  const window = best.window
  if (
    !Number.isSafeInteger(window.id) ||
    window.id < 1 ||
    !window.bounds ||
    ![window.bounds.x, window.bounds.y, window.bounds.width, window.bounds.height].every(Number.isFinite) ||
    !Number.isSafeInteger(window.bounds.width) ||
    !Number.isSafeInteger(window.bounds.height) ||
    window.bounds.width < 1 ||
    window.bounds.height < 1
  ) {
    throw new Error(`Darwin owned window has invalid point bounds: ${JSON.stringify(window)}`)
  }
  const selected: DarwinOwnedWindow = { ...best, disposition: "selected" }
  const ownedWindows: DarwinOwnedWindow[] = owned.map((row) =>
    row === best
      ? selected
      : { ...row, disposition: passedOver(row) ?? (expected === undefined ? "smaller" : "rival") },
  )
  const selectedIndex = rowIndexById.get(window.id) ?? Infinity
  // CGWindowListCopyWindowInfo lists windows front-to-back: a visible foreign window earlier in the
  // list whose bounds overlap ours sits in front of our window. Restrict to layers [0, 20) (below
  // kCGDockWindowLevel = 20) so normal, floating, and modal/alert windows reject while macOS system
  // chrome (Dock, MenuBar, Status items) cannot false-fail a run.
  const frontForeignWindows = foreignCandidates
    .filter(
      (candidate) =>
        candidate.index < selectedIndex &&
        candidate.window.layer >= 0 &&
        candidate.window.layer < 20 &&
        candidate.onscreen === true &&
        (candidate.alpha === null || candidate.alpha > 0) &&
        boundsOverlap(candidate.window.bounds, window.bounds),
    )
    .map((candidate) => candidate.window)
  return { selected, ownedWindows, frontForeignWindows }
}

export function requireDarwinScale(window: DarwinWindow, pixels: { width: number; height: number }): void {
  if (pixels.width !== window.bounds.width || pixels.height !== window.bounds.height) {
    throw new Error(
      `Darwin capture requires scale 1: capture ${pixels.width}x${pixels.height} differs from window point bounds ${window.bounds.width}x${window.bounds.height}`,
    )
  }
}

/**
 * Enumerate every window, retaining full fields for the measured app and the claimed window.
 * Capture supplies scope as JSON and receives rows plus inner elapsed time; unscoped discovery
 * keeps the full row-array result.
 * Owned offscreen/transparent/layered rivals remain full rows for the existing selector and refusals.
 */
export const CENSUS = `var censusStartedAt = Date.now();
ObjC.import('CoreGraphics'); ObjC.import('Foundation');
var scope = typeof scope === 'undefined' ? null : scope;
function value(dict, key) { var ref = dict.objectForKey(key); return ref ? ref.js : null; }
function bounds(dict) {
  var b = dict.objectForKey('kCGWindowBounds');
  if (!b) return null;
  function n(k) { var v = b.objectForKey(k); return v ? Number(v.js) : null; }
  return { x: n('X'), y: n('Y'), width: n('Width'), height: n('Height') };
}
function onscreen(dict) { var v = value(dict, 'kCGWindowIsOnscreen'); return v === true || v === 1; }
var raw = $.CGWindowListCopyWindowInfo($.kCGWindowListOptionAll | $.kCGWindowListExcludeDesktopElements, $.kCGNullWindowID);
if (!raw) throw new Error('CGWindowListCopyWindowInfo returned null');
var rows = [], count = $.CFArrayGetCount(raw), seenTarget = false;
for (var i = 0; i < count; i++) {
  var w = ObjC.castRefToObject($.CFArrayGetValueAtIndex(raw, i));
  var id = value(w, 'kCGWindowNumber'), ownerPid = value(w, 'kCGWindowOwnerPID');
  if (scope !== null && id === scope.expectedWindowId) seenTarget = true;
  if (scope !== null && ownerPid !== scope.appPid && id !== scope.expectedWindowId) {
    if (scope.checkFront === true && !seenTarget) {
      rows.push({ id: id, ownerPid: ownerPid, identityOnly: true, layer: value(w, 'kCGWindowLayer'), bounds: bounds(w), alpha: value(w, 'kCGWindowAlpha'), onscreen: onscreen(w) });
    } else {
      rows.push({ id: id, ownerPid: ownerPid, identityOnly: true });
    }
    continue;
  }
  var nameRef = w.objectForKey('kCGWindowName');
  rows.push({ id: id, ownerPid: ownerPid, layer: value(w, 'kCGWindowLayer'), bounds: bounds(w), alpha: value(w, 'kCGWindowAlpha'), onscreen: onscreen(w), sharingState: value(w, 'kCGWindowSharingState'), memoryUsage: value(w, 'kCGWindowMemoryUsage'), namePresent: nameRef ? true : false, name: nameRef ? nameRef.js : null });
}
JSON.stringify(scope === null ? rows : { rows: rows, innerMs: Date.now() - censusStartedAt });`

interface ScreencaptureAttempt {
  file: string
  args: string[]
  outputPath: string
  stdout: Buffer | undefined
  stderr: Buffer
  cause?: unknown
  bytes?: Buffer
}

/** One screenshot per request. Paint currency belongs to the collector's witness, not this adapter. */
/**
 * #33204 (@cto 14ecc7a0 item B): a capture request's duringSettle bytes are written by the CAPTURE ADAPTER
 * inside its own settle, from a writer that reaches the owned terminal. This route has no such writer, so
 * the field is refused BY NAME rather than ignored: a probe that asked for the write must be told its read
 * carried no write, or it would grade a hold that was never painted.
 */
export function duringSettleRefused(label: string): Error {
  return new Error(
    `${label}: duringSettle is not supported by this capture route; it has no terminal writer inside the capture settle, so the field is refused rather than ignored`,
  )
}

/**
 * #39364 (@cto 08997476): a request's own wait before the frame is sound only where the same adapter writes
 * its duringSettle bytes inside that wait. This route has no such writer, so a shortened or lengthened wait
 * would grade a read at a cadence the row never asked for; the field is refused BY NAME rather than ignored.
 */
export function settleMsRefused(label: string): Error {
  return new Error(
    `${label}: settleMs is not supported by this capture route; it has no terminal writer inside the capture settle, so it cannot certify a per-request wait and the field is refused rather than ignored`,
  )
}

export async function createDarwinCapture(
  directory: string,
  {
    appPid,
    expectedWindowId,
    windowSelection,
    windowTitleToken,
    onRetained,
  }: {
    appPid: number
    /** The launch receipt window id this run owns, when the caller already resolved it. */
    expectedWindowId?: number
    /** PID-only routes that cannot prove one launch window require a unique visible owned window. */
    windowSelection?: "largest" | "unique"
    /** The title written by this run before installation, for a PTY whose window id was unavailable at launch. */
    windowTitleToken?: string
    onRetained: Parameters<typeof finishCapture>[0]["onRetained"]
  },
) {
  let targetWindowId = expectedWindowId
  /**
   * `windowId` pins the selection to one identity instead of re-selecting by size: a measurement poll
   * that re-ran the size rule could follow a rival window that grew after install and record ITS name
   * beside this window's install census.
   */
  const census = async (
    step: "window census" | "restore confirmation",
    windowId: number | undefined = targetWindowId,
    titleToken?: string,
    checkFront = false,
  ) => {
    const measured: unknown = JSON.parse(
      (
        await command(
          "/usr/bin/osascript",
          [
            "-l",
            "JavaScript",
            "-e",
            `var scope = ${JSON.stringify({ appPid, expectedWindowId: windowId ?? null, ...(checkFront && { checkFront: true }) })};\n${CENSUS}`,
          ],
          undefined,
          Date.now() + DARWIN_CENSUS_TIMEOUT_MS,
          undefined,
          undefined,
          { step, budgetMs: DARWIN_CENSUS_TIMEOUT_MS },
        )
      ).toString(),
    )
    if (
      typeof measured !== "object" ||
      measured === null ||
      !("rows" in measured) ||
      !("innerMs" in measured) ||
      typeof measured.innerMs !== "number" ||
      !Number.isFinite(measured.innerMs) ||
      measured.innerMs < 0
    ) {
      throw new Error("Darwin census returned invalid inner elapsed time")
    }
    const { selected, ownedWindows, frontForeignWindows } = censusDarwinWindows(
      measured.rows,
      appPid,
      windowId,
      windowSelection,
      titleToken,
    )
    const { window, alpha, onscreen, sharingState, memoryUsage, name } = selected
    return {
      window,
      name,
      innerMs: measured.innerMs,
      // Observations may change without changing window identity; null means the census did not return a value.
      observations: { sharingState, memoryUsage, alpha, onscreen },
      // Every owned layer-0 window and why only one was the target: the proof the frame shows the terminal (30685).
      ownedWindows,
      frontForeignWindows,
    }
  }
  const initialCensus = async () => {
    const deadline = Date.now() + DARWIN_TITLE_SETTLE_TIMEOUT_MS
    while (true) {
      try {
        return await census("window census", expectedWindowId, windowTitleToken)
      } catch (error) {
        // The window server can still have the pre-write title. Ambiguity and read errors refuse immediately.
        if (!(error instanceof Error) || error.name !== "DarwinWindowTitleMissing" || Date.now() >= deadline) {
          throw error
        }
        await Bun.sleep(50)
      }
    }
  }
  const installed = await initialCensus()
  if (windowTitleToken !== undefined) targetWindowId = installed.window.id
  const {
    name: _installedName,
    innerMs: _installedInnerMs,
    frontForeignWindows: _installedFront,
    ...installedCensus
  } = installed
  const installCensus: DarwinInstallCensus = {
    ...installedCensus,
    takenAt: new Date().toISOString(),
  }
  let { window } = installed
  await converterIdentity()
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  const assertOwned = async (
    step: "window census" | "restore confirmation",
    windowId?: number,
    options?: { checkFront?: boolean },
  ) => {
    const current = await census(step, windowId, undefined, options?.checkFront === true)
    if (JSON.stringify(current.window) !== JSON.stringify(window)) {
      throw new Error(`Darwin owned window ${window.id} identity or bounds changed during capture`)
    }
    if (options?.checkFront && current.frontForeignWindows.length > 0) {
      const [front] = current.frontForeignWindows
      throw new Error(
        `Darwin capture refused: foreign window ${front!.id} (PID ${front!.ownerPid}, layer ${front!.layer}) overlaps owned window ${window.id} in front during ${step}`,
      )
    }
    return current
  }
  /** The size the run's own resize step proved. Place, owner and id still have to be the installed ones. */
  const ownResize = (size: { width: number; height: number }): void => {
    window = {
      ...window,
      bounds: { ...window.bounds, width: Math.round(size.width), height: Math.round(size.height) },
    }
  }
  const windowArgs = ["-l", String(window.id), "-o", "-x", "-t", "png"]
  const describe = (attempt: ScreencaptureAttempt) => {
    const cause = attempt.cause
    return {
      file: attempt.file,
      args: attempt.args,
      outputPath: attempt.outputPath,
      stdout: attempt.stdout?.toString() ?? null,
      stdoutBase64: attempt.stdout?.toString("base64") ?? null,
      stderr: attempt.stderr.toString(),
      stderrBase64: attempt.stderr.toString("base64"),
      cause: cause instanceof Error ? { name: cause.name, message: cause.message } : { message: String(cause) },
    }
  }
  const runWindowCapture = async (args: string[], deadline?: number): Promise<ScreencaptureAttempt> => {
    // Not in `directory`: that folder is uploaded, and an interrupted run would leave this picture behind in it.
    const outputPath = join(tmpdir(), `terminfo-capture-${randomBytes(16).toString("hex")}.png`)
    const attempt: ScreencaptureAttempt = {
      file: SCREENCAPTURE,
      args: [...args, outputPath],
      outputPath,
      stdout: undefined,
      stderr: Buffer.alloc(0),
    }
    try {
      // #35043: never hand the image a deadline the census has already spent. The census owns its own
      // budget (#34892) and may use all of it, so the caller's paint deadline can be in the past by the
      // time this spawns; the image step takes its own budget from this moment, and a caller whose
      // deadline is further out still bounds it.
      const imageDeadline = Math.max(deadline ?? 0, Date.now() + DARWIN_IMAGE_TIMEOUT_MS)
      attempt.stdout = await command(
        attempt.file,
        attempt.args,
        undefined,
        imageDeadline,
        (output) => {
          attempt.stderr = output
        },
        undefined,
        { step: "window image", budgetMs: DARWIN_IMAGE_TIMEOUT_MS },
      )
      attempt.bytes = readFileSync(outputPath)
    } catch (cause) {
      attempt.cause = cause
    } finally {
      try {
        unlinkSync(outputPath)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error
      }
    }
    return attempt
  }
  const failWindowCapture = (
    preCapture: Awaited<ReturnType<typeof assertOwned>>,
    summary: string,
    attempt: ScreencaptureAttempt,
  ): never => {
    const captureContext = {
      measuredAppPid: appPid,
      selectedWindow: { ...window, ...installed.observations },
      preCaptureWindow: { ...preCapture.window, ...preCapture.observations },
      ownedWindows: preCapture.ownedWindows,
    }
    const cause = attempt.cause
    const error = new Error(`${summary}: ${JSON.stringify({ captureContext, ...describe(attempt) })}`, { cause })
    error.name = attempt.stdout === undefined ? "DarwinCaptureCommandFailed" : "DarwinCaptureOutputMissing"
    if (cause instanceof Error && "captureCommand" in cause) {
      Object.assign(error, { captureCommand: cause.captureCommand })
    }
    throw error
  }
  const acquire = async (
    { featureId, noOtherWindow }: Pick<Parameters<ProbeCapture>[0], "featureId" | "noOtherWindow">,
    deadline?: number,
  ) => {
    const censusStart = performance.now()
    // Named by its id, so a second window is listed beside it instead of ending the census.
    const windowId = noOtherWindow ? window.id : undefined
    const preCapture = await assertOwned("window census", windowId)
    const censusMs = Math.round(performance.now() - censusStart)
    const run = (args: string[]) => runWindowCapture(args, deadline)
    const fail = (summary: string, attempt: ScreencaptureAttempt): never =>
      failWindowCapture(preCapture, summary, attempt)
    if (noOtherWindow) {
      const visible = ({ disposition }: DarwinOwnedWindow) =>
        disposition !== "offscreen" && disposition !== "transparent"
      const before = new Set(installed.ownedWindows.filter(visible).map((row) => row.window.id))
      const opened = preCapture.ownedWindows.filter((row) => visible(row) && !before.has(row.window.id))
      const seen: string[] = []
      for (const { window: other, name } of opened) {
        const { bytes } = await run(["-l", String(other.id), "-o", "-x", "-t", "png"])
        const file = `other-window-${other.id}.png`
        if (bytes) writeFileSync(join(directory, file), bytes, { mode: 0o600 })
        seen.push(
          `${other.bounds.width}x${other.bounds.height}, title ${JSON.stringify(name.value)}, ${bytes ? `picture ${file}` : "no picture"}`,
        )
      }
      if (seen.length > 0) throw new Error(`${OTHER_WINDOW_OPENED} (${seen.join("; ")})`)
    }
    const held = new HeldMemoryBuffers()
    try {
      const imageStart = performance.now()
      const producing = await run(windowArgs)
      if (producing.bytes) held.track(producing.bytes)
      // The window server can refuse the image of a window it holds no backing store for (an Electron window under the
      // macOS 26 VM compositor, 30390). A piece of the screen in its place could show another window, on any Mac.
      const refused = producing.stdout === undefined && producing.stderr.toString().includes(WINDOW_IMAGE_REFUSAL)
      const bytes =
        producing.bytes ??
        fail(
          refused
            ? "Darwin window server refused the image of the selected window, and no screen region is taken in its place"
            : "Darwin screenshot capture failed",
          producing,
        )
      const imageMs = Math.round(performance.now() - imageStart)
      const capturedAt = Date.now()
      const restoreStart = performance.now()
      const postCapture = await assertOwned("restore confirmation", windowId)
      const restoreMs = Math.round(performance.now() - restoreStart)
      // The one converter owner reads the screenshot's own extent, then decodes it (two processes); the
      // screencapture PNG is retained as acquired (#34549). Scale acceptance stays this adapter's.
      // #35129 (Ghostty run 45287200654): do not hand the paint deadline to convertCapture — screencapture
      // and the restore census can leave only a few milliseconds (e.g. 5 ms) on the paint budget, causing
      // magick to be SIGKILLed mid-decode instead of returning the already-captured frame to calibration's
      // own `late` check. Omitting deadline gives each magick subprocess command()'s own 10 s budget,
      // matching DARWIN_CENSUS_TIMEOUT_MS above.
      const convertStart = performance.now()
      const { png, frame: decoded } = await convertCapture({
        bytes,
        format: "png",
        retain: "original",
        featureId,
      })
      held.track(png)
      held.track(decoded.rgba)
      const convertMs = Math.round(performance.now() - convertStart)
      requireDarwinScale(window, decoded)
      const trace = {
        platform: "darwin",
        window,
        // The census the frame was taken under: the other owned windows and why each was passed over (30685).
        ownedWindows: preCapture.ownedWindows,
        measuredAppPid: appPid,
        scale: 1,
        // Disjoint elapsed acquisition steps for this frame. Installation and conversion are separate.
        censusMs,
        // Inner JXA includes imports, CG enumeration and projection; the outer residual also
        // contains process/transport/serialization work and is not an isolated startup measurement.
        censusInnerMs: preCapture.innerMs,
        imageMs,
        restoreMs,
        restoreInnerMs: postCapture.innerMs,
        // The converter's wall time for this frame: extent query plus decode (#34549).
        convertMs,
        captureCommand: [producing.file, ...producing.args.slice(0, -1)],
      }
      const source = { bytes, format: "png" as const, width: decoded.width, height: decoded.height, capturedAt }
      return { source, png, decoded, trace, held }
    } catch (cause) {
      held.wipe()
      throw cause
    }
  }
  const capture = async (checkpoint: Parameters<ProbeCapture>[0], origin: NamedTextOrigin | OriginResolver) => {
    if (checkpoint.duringSettle !== undefined) throw duringSettleRefused(checkpoint.label)
    if (checkpoint.settleMs !== undefined) throw settleMsRefused(checkpoint.label)
    const { held, ...acquired } = await acquire(checkpoint)
    try {
      const result = await finishCapture({ directory, onRetained, checkpoint, ...acquired, origin })
      held.release()
      return result
    } finally {
      held.wipeIfHeld()
    }
  }
  const acquireRaw = async (checkpoint: Parameters<ProbeCapture>[0], deadline?: number) => {
    if (checkpoint.duringSettle !== undefined) throw duringSettleRefused(checkpoint.label)
    if (checkpoint.settleMs !== undefined) throw settleMsRefused(checkpoint.label)
    const { source, png, decoded, trace, held } = await acquire(checkpoint, deadline)
    let committed = false
    const encodeRedacted = (overrideDecoded: CapturedFrame): Buffer => {
      if (
        overrideDecoded.width !== decoded.width ||
        overrideDecoded.height !== decoded.height ||
        overrideDecoded.rgba.byteLength !== decoded.rgba.byteLength
      ) {
        held.wipe()
        throw new Error(
          `Redacted frame dimensions ${overrideDecoded.width}x${overrideDecoded.height} (${overrideDecoded.rgba.byteLength} bytes) do not match captured ${decoded.width}x${decoded.height} (${decoded.rgba.byteLength} bytes)`,
        )
      }
      const redactedPng = encodeRgbaPng(overrideDecoded)
      held.wipe()
      return redactedPng
    }
    return {
      decoded,
      supportsRedactedCommit: true as const,
      discard: () => held.wipe(),
      writeRedacted: async (overrideDecoded: CapturedFrame) => {
        if (committed) {
          throw new Error(`Darwin raw capture ${checkpoint.label} was already committed`)
        }
        committed = true
        const redactedPng = encodeRedacted(overrideDecoded)
        const hash = createHash("sha256").update(redactedPng).digest("hex")
        const storedPath = join(directory, `${hash}.png`)
        const createdByThisWrite = !existsSync(storedPath)
        const stagedArtifacts: Array<{ path: string; sha256: string }> = []
        const removeIfCreated = () => {
          if (!createdByThisWrite) return
          try {
            unlinkSync(storedPath)
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error
          }
        }
        let result: Awaited<ReturnType<typeof finishCapture>>
        try {
          result = await finishCapture({
            directory,
            onRetained: (artifact) => stagedArtifacts.push(artifact),
            checkpoint: { ...checkpoint, cells: undefined, controlCells: undefined, pixelGeometry: undefined },
            source: { ...source, bytes: redactedPng, width: overrideDecoded.width, height: overrideDecoded.height },
            png: redactedPng,
            decoded: overrideDecoded,
            origin: () => {
              throw new Error("Darwin calibration raw capture cannot map cells before a named origin")
            },
            trace,
          })
        } catch (cause) {
          removeIfCreated()
          throw cause
        }
        return {
          result,
          storedPath,
          createdByThisWrite,
          readBackFromDisk: () => decodePngBytes(readFileSync(storedPath)),
          finalize: () => {
            for (const artifact of stagedArtifacts) onRetained(artifact)
          },
          rollback: removeIfCreated,
        }
      },
      commit: (overrideDecoded?: CapturedFrame) => {
        if (committed) {
          throw new Error(`Darwin raw capture ${checkpoint.label} was already committed`)
        }
        committed = true
        if (overrideDecoded !== undefined) {
          const redactedPng = encodeRedacted(overrideDecoded)
          return finishCapture({
            directory,
            onRetained,
            checkpoint: { ...checkpoint, cells: undefined, controlCells: undefined, pixelGeometry: undefined },
            source: { ...source, bytes: redactedPng, width: overrideDecoded.width, height: overrideDecoded.height },
            png: redactedPng,
            decoded: overrideDecoded,
            origin: () => {
              throw new Error("Darwin calibration raw capture cannot map cells before a named origin")
            },
            trace,
          })
        }
        return finishCapture({
          directory,
          onRetained,
          checkpoint: { ...checkpoint, cells: undefined, controlCells: undefined, pixelGeometry: undefined },
          source,
          png,
          decoded,
          origin: () => {
            throw new Error("Darwin calibration raw capture cannot map cells before a named origin")
          },
          trace,
        })
      },
    }
  }
  const captureRaw = async (checkpoint: Parameters<ProbeCapture>[0], deadline?: number) => {
    const acquired = await acquireRaw(checkpoint, deadline)
    const result = await acquired.commit()
    return { decoded: acquired.decoded, result }
  }
  /**
   * Timed series capture for `sgr.blink` (#34529, @cpo/term 994b9426): checks the owned window once
   * before and once after the whole series (and converts every PNG at the end) so screencapture runs
   * at its own pace without 2× osascript + magick between frames.
   *
   * All-or-nothing: if any single shot fails, or the window moved/resized, or a foreign window sits
   * in front before or after, or the closing sentinel check fails, the whole series throws and never
   * returns a shorter series.
   */
  const captureSeries = async (
    requests: readonly {
      offsetMs: number
      checkpoint: Parameters<ProbeCapture>[0]
      beforeShot?: () => void
    }[],
    origin: NamedTextOrigin | OriginResolver,
    verifyEndOrigin?: () => Promise<void>,
  ) => {
    for (const { checkpoint } of requests) {
      if (checkpoint.duringSettle !== undefined) throw duringSettleRefused(checkpoint.label)
      if (checkpoint.settleMs !== undefined) throw settleMsRefused(checkpoint.label)
    }
    if (requests.length === 0) return []
    // screencapture -l reads our own window's picture, so a window that flashes up in between can't change it.
    const censusStart = performance.now()
    const preCapture = await assertOwned("window census", window.id, { checkFront: true })
    const censusMs = Math.round(performance.now() - censusStart)
    const shots: Array<{
      checkpoint: Parameters<ProbeCapture>[0]
      bytes: Buffer
      captureStartedAt: number
      capturedAt: number
      imageMs: number
      captureCommand: string[]
    }> = []
    const seriesStart = performance.now()
    for (const { offsetMs, checkpoint, beforeShot } of requests) {
      const waitMs = Math.round(seriesStart + offsetMs - performance.now())
      if (waitMs > 0) await Bun.sleep(waitMs)
      beforeShot?.()
      const captureStartedAt = Date.now()
      const imageStart = performance.now()
      const producing = await runWindowCapture(windowArgs)
      const imageMs = Math.round(performance.now() - imageStart)
      const capturedAt = Date.now()
      const refused = producing.stdout === undefined && producing.stderr.toString().includes(WINDOW_IMAGE_REFUSAL)
      const bytes =
        producing.bytes ??
        failWindowCapture(
          preCapture,
          refused
            ? "Darwin window server refused the image of the selected window, and no screen region is taken in its place"
            : "Darwin screenshot capture failed",
          producing,
        )
      shots.push({
        checkpoint,
        bytes,
        captureStartedAt,
        capturedAt,
        imageMs,
        captureCommand: [producing.file, ...producing.args.slice(0, -1)],
      })
    }
    // screencapture -l reads our own window's picture, so a window that flashes up in between can't change it.
    const restoreStart = performance.now()
    const postCapture = await assertOwned("restore confirmation", window.id, { checkFront: true })
    if (JSON.stringify(postCapture.window) !== JSON.stringify(preCapture.window)) {
      throw new Error(`Darwin owned window ${window.id} changed between start and end of series`)
    }
    const restoreMs = Math.round(performance.now() - restoreStart)
    if (verifyEndOrigin) await verifyEndOrigin()
    const results: Awaited<ReturnType<ProbeCapture>>[] = []
    for (const shot of shots) {
      const convertStart = performance.now()
      const { png, frame: decoded } = await convertCapture({
        bytes: shot.bytes,
        format: "png",
        retain: "original",
        featureId: shot.checkpoint.featureId,
      })
      const convertMs = Math.round(performance.now() - convertStart)
      requireDarwinScale(window, decoded)
      const trace = {
        platform: "darwin",
        window,
        ownedWindows: preCapture.ownedWindows,
        measuredAppPid: appPid,
        scale: 1,
        series: true,
        censusMs,
        censusInnerMs: preCapture.innerMs,
        imageMs: shot.imageMs,
        restoreMs,
        restoreInnerMs: postCapture.innerMs,
        convertMs,
        captureCommand: shot.captureCommand,
      }
      const source = {
        bytes: shot.bytes,
        format: "png" as const,
        width: decoded.width,
        height: decoded.height,
        captureStartedAt: shot.captureStartedAt,
        capturedAt: shot.capturedAt,
      }
      results.push(
        await finishCapture({
          directory,
          onRetained,
          checkpoint: shot.checkpoint,
          source,
          png,
          decoded,
          origin,
          trace,
        }),
      )
    }
    return results
  }
  const readTitle = async (): Promise<string> => {
    const current = await assertOwned("window census")
    if (!current.name.present) throw new Error("Darwin owned window title is unavailable: window name key withheld")
    if (typeof current.name.value !== "string") {
      throw new Error("Darwin owned window title is unavailable: window name is not a string")
    }
    return current.name.value
  }
  return {
    capture,
    captureRaw,
    acquireRaw,
    captureSeries,
    installCensus,
    readTitle,
    ownResize,
    writesDuringSettle: false,
  }
}

/**
 * The exact Terminal.app window this run launched, from the launch receipt the workflow writes beside
 * the artifacts directory. Run 42560226484 is why size is not identity: the cold start opens its own
 * startup window at the same place, so a size-based census either ties and refuses or photographs a
 * window this run never created. An absent or foreign record refuses by name rather than falling back.
 */

export interface DarwinCaptureProbeGaps {
  readonly min: number
  readonly p50: number
  readonly p95: number
  readonly max: number
}

export interface DarwinCaptureProbeFrameTiming {
  readonly displayMs: number | null
  readonly receivedMs: number
  readonly sentinelPixels: number
}

export interface DarwinCaptureProbeReadyEvent {
  readonly ready: true
  readonly startedAtEpochMs: number
}

export interface DarwinCaptureProbeHelperOutput {
  readonly permission: boolean
  readonly promptDetected: boolean
  readonly errorCode: number | null
  readonly refusal: string | null
  readonly hostedOnly: boolean
  readonly targetWindowId: number
  readonly durationMs: number
  readonly requestedFps: number
  readonly elapsedMs: number
  readonly preCensusMs: number | null
  readonly postCensusMs: number | null
  readonly frameCount: number
  readonly achievedFps: number
  readonly gapsMs: DarwinCaptureProbeGaps | null
  readonly frameTimings: readonly DarwinCaptureProbeFrameTiming[]
}

export interface DarwinCaptureProbeSummary {
  readonly cut: "scstream-cut0"
  readonly hostedOnly: true
  readonly permission: boolean
  readonly promptDetected: boolean | null
  /** Confirmed helper process state: "stopped" only after the helper actually closed; "unknown" if still alive after cancel. */
  readonly helperState: "stopped" | "unknown"
  readonly errorCode: number | null
  readonly refusal: string | null
  readonly targetWindowId: number
  readonly durationMs: number
  readonly requestedFps: number
  readonly elapsedMs: number
  readonly preCensusMs: number | null
  readonly postCensusMs: number | null
  readonly frameCount: number
  readonly achievedFps: number
  readonly gapsMs: DarwinCaptureProbeGaps | null
  readonly attemptedCycles: number
  readonly countedCycles: number
  readonly droppedCycles: number
  readonly sufficientSamples: boolean
  readonly statement: "measured" | "no-statement"
  readonly writeToDisplayedMs: (DarwinCaptureProbeGaps & { readonly samples: number }) | null
  readonly writeToReceivedMs: (DarwinCaptureProbeGaps & { readonly samples: number }) | null
  /** Cut 0 emits zero probe results; existing 50 ms / 100 ms limits stay untouched. */
  readonly probeResultsEmitted: 0
}

export interface DarwinCaptureProbeHelperResult {
  readonly status: number | null
  readonly stdout: string
  readonly stderr: string
}

export interface DarwinCaptureProbeHandle {
  readonly result: Promise<DarwinCaptureProbeHelperResult>
  readonly cancel: () => void
}

export type DarwinCaptureProbeRunner = (
  helperPath: string,
  args: readonly string[],
  timeoutMs: number,
  onReady: (ready: DarwinCaptureProbeReadyEvent) => void,
) => DarwinCaptureProbeHandle

export interface DarwinCaptureProbeOptions {
  readonly helperPath: string
  readonly appPid: number
  readonly windowId: number
  /** When set, writes ONLY the numeric summary JSON (`scstream-cut0.json`), never any image file. */
  readonly outDir?: string
  readonly durationMs?: number
  readonly fps?: number
  readonly readyTimeoutMs?: number
  /** How long to wait after `cancel()` for confirmed helper close (defaults to 2000 ms). */
  readonly closeTimeoutMs?: number
  readonly sentinelRgb?: readonly [number, number, number]
  readonly sentinelCycles?: number
  readonly sentinelIntervalMs?: number
  readonly sentinelPixelThreshold?: number
  readonly writeSentinel?: (cycle: number, on: boolean) => void | Promise<void>
  readonly env?: Readonly<Record<string, string | undefined>>
  /** Wall-clock ms matching the helper's `startedAtEpochMs` (defaults to `Date.now`). */
  readonly epochNow?: () => number
  readonly sleep?: (ms: number) => Promise<void>
  readonly runHelper?: DarwinCaptureProbeRunner
}

export class DarwinCaptureProbeRefusalError extends Error {
  readonly summary: DarwinCaptureProbeSummary
  constructor(message: string, summary: DarwinCaptureProbeSummary) {
    super(message)
    this.name = "DarwinCaptureProbeRefusalError"
    this.summary = summary
  }
}

export const DARWIN_CAPTURE_PROBE_READY_TIMEOUT_MS = 10_000
export const DARWIN_CAPTURE_PROBE_CLOSE_TIMEOUT_MS = 2_000
export const DARWIN_CAPTURE_PROBE_MIN_SAMPLE_RATIO = 0.8

function roundTwo(value: number): number {
  return Math.round(value * 100) / 100
}

function summarizeSortedNumbers(values: readonly number[]): DarwinCaptureProbeGaps | null {
  if (values.length === 0) return null
  const sorted = [...values].sort((a, b) => a - b)
  const at = (p: number) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.round((sorted.length - 1) * p)))]!
  return {
    min: roundTwo(sorted[0]!),
    p50: roundTwo(at(0.5)),
    p95: roundTwo(at(0.95)),
    max: roundTwo(sorted[sorted.length - 1]!),
  }
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value)
}

function parseReadyLine(line: string): DarwinCaptureProbeReadyEvent | null {
  const trimmed = line.trim()
  if (!trimmed.startsWith("{")) return null
  try {
    const raw: unknown = JSON.parse(trimmed)
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null
    const obj = raw as Record<string, unknown>
    if (obj.ready === true && isFiniteNumber(obj.startedAtEpochMs)) {
      return { ready: true, startedAtEpochMs: obj.startedAtEpochMs }
    }
    return null
  } catch {
    return null
  }
}

function parseGaps(raw: unknown): DarwinCaptureProbeGaps | null {
  if (raw === null || raw === undefined) return null
  if (typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("capture-probe gapsMs is not an object or null")
  }
  const obj = raw as Record<string, unknown>
  if (!isFiniteNumber(obj.min) || !isFiniteNumber(obj.p50) || !isFiniteNumber(obj.p95) || !isFiniteNumber(obj.max)) {
    throw new Error("capture-probe gapsMs lacks numeric min/p50/p95/max")
  }
  return { min: obj.min, p50: obj.p50, p95: obj.p95, max: obj.max }
}

/** Strict parser for `darwin-input-helper capture-probe` final JSON line (numbers/booleans/static refusal only). */
export function parseDarwinCaptureProbeOutput(stdout: string): DarwinCaptureProbeHelperOutput {
  const nonReadyLines = stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && parseReadyLine(line) === null)
  const payloadText = nonReadyLines.at(-1) ?? ""
  let raw: unknown
  try {
    raw = JSON.parse(payloadText)
  } catch {
    throw new Error(`capture-probe returned non-JSON output (length ${stdout.trim().length})`)
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("capture-probe output is not a JSON object")
  }
  const obj = raw as Record<string, unknown>
  if (
    typeof obj.permission !== "boolean" ||
    typeof obj.promptDetected !== "boolean" ||
    typeof obj.hostedOnly !== "boolean" ||
    !isFiniteNumber(obj.targetWindowId) ||
    !isFiniteNumber(obj.durationMs) ||
    !isFiniteNumber(obj.requestedFps) ||
    !isFiniteNumber(obj.elapsedMs) ||
    !isFiniteNumber(obj.frameCount) ||
    !isFiniteNumber(obj.achievedFps) ||
    !Array.isArray(obj.frameTimings)
  ) {
    throw new Error("capture-probe output is missing required numeric/boolean fields")
  }
  if (obj.errorCode !== null && !isFiniteNumber(obj.errorCode)) {
    throw new Error("capture-probe errorCode must be a number or null")
  }
  if (obj.refusal !== null && typeof obj.refusal !== "string") {
    throw new Error("capture-probe refusal must be a string or null")
  }
  if (obj.preCensusMs !== null && !isFiniteNumber(obj.preCensusMs)) {
    throw new Error("capture-probe preCensusMs must be a number or null")
  }
  if (obj.postCensusMs !== null && !isFiniteNumber(obj.postCensusMs)) {
    throw new Error("capture-probe postCensusMs must be a number or null")
  }
  const frameTimings: DarwinCaptureProbeFrameTiming[] = obj.frameTimings.map((entry, index) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      throw new Error(`capture-probe frameTimings[${index}] is not an object`)
    }
    const item = entry as Record<string, unknown>
    if (
      (item.displayMs !== null && !isFiniteNumber(item.displayMs)) ||
      !isFiniteNumber(item.receivedMs) ||
      !isFiniteNumber(item.sentinelPixels)
    ) {
      throw new Error(`capture-probe frameTimings[${index}] lacks numeric timings`)
    }
    return {
      displayMs: item.displayMs,
      receivedMs: item.receivedMs,
      sentinelPixels: item.sentinelPixels,
    }
  })
  return {
    permission: obj.permission,
    promptDetected: obj.promptDetected,
    errorCode: obj.errorCode,
    refusal: obj.refusal,
    hostedOnly: obj.hostedOnly,
    targetWindowId: obj.targetWindowId,
    durationMs: obj.durationMs,
    requestedFps: obj.requestedFps,
    elapsedMs: obj.elapsedMs,
    preCensusMs: obj.preCensusMs,
    postCensusMs: obj.postCensusMs,
    frameCount: obj.frameCount,
    achievedFps: obj.achievedFps,
    gapsMs: parseGaps(obj.gapsMs),
    frameTimings,
  }
}

function defaultRunCaptureProbeHelper(
  helperPath: string,
  args: readonly string[],
  timeoutMs: number,
  onReady: (ready: DarwinCaptureProbeReadyEvent) => void,
): DarwinCaptureProbeHandle {
  const child = spawn(helperPath, [...args], {
    stdio: ["ignore", "pipe", "pipe"],
    timeout: timeoutMs,
  })
  const cancel = () => {
    try {
      child.kill("SIGKILL")
    } catch {
      // Child already exited.
    }
  }
  const result = new Promise<DarwinCaptureProbeHelperResult>((resolve, reject) => {
    let stdout = ""
    let stderr = ""
    let partial = ""
    let readyFired = false
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
      stdout += chunk
      partial += chunk
      const lines = partial.split(/\r?\n/)
      partial = lines.pop() ?? ""
      if (!readyFired) {
        for (const line of lines) {
          const ready = parseReadyLine(line)
          if (ready) {
            readyFired = true
            onReady(ready)
            break
          }
        }
      }
    })
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
      stderr += chunk
    })
    child.on("error", reject)
    child.on("close", (status) => {
      if (!readyFired && partial.trim().length > 0) {
        const ready = parseReadyLine(partial)
        if (ready) {
          readyFired = true
          onReady(ready)
        }
      }
      resolve({ status, stdout, stderr })
    })
  })
  return { result, cancel }
}

/**
 * Cancel a live helper immediately and wait up to `closeTimeoutMs` for its confirmed close.
 * Returns `true` only once the helper's `result` promise resolves on close; a rejection (such as
 * `child.on("error")` from a failed kill without a close event) or timeout returns `false` ("unknown").
 */
async function cancelAndConfirmClose(helper: DarwinCaptureProbeHandle, closeTimeoutMs: number): Promise<boolean> {
  try {
    helper.cancel()
  } catch {
    // Best-effort cancel; confirmed close still depends on `helper.result` resolving on close.
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const settled = await Promise.race([
      helper.result.then(
        () => true as const,
        () => false as const,
      ),
      new Promise<false>((resolve) => {
        timer = setTimeout(() => resolve(false), closeTimeoutMs)
      }),
    ])
    return settled
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}

/**
 * Compute write-to-displayed and write-to-received latencies from helper-aligned write timestamps.
 *
 * Clear-frame gating (#34529 Piece 48 repair 3):
 * A cycle counts ONLY if at least one clear frame (`sentinelPixels < pixelThreshold`) arrived after
 * the previous cycle's colored frame and before this cycle's colored frame. If a stale colored frame
 * lingers past the clear window into the next cycle with no intervening clear frame, that cycle is
 * dropped (never attributed to the stale frame) and counted in `droppedCycles`.
 * Fewer than 8 of 10 counted cycles (`< ceil(0.8 * attemptedCycles)`) yields `statement: "no-statement"`.
 */
function computeWriteToFrameLatencies(
  writeHelperMs: readonly number[],
  frames: readonly DarwinCaptureProbeFrameTiming[],
  pixelThreshold: number,
): {
  readonly attemptedCycles: number
  readonly countedCycles: number
  readonly droppedCycles: number
  readonly sufficientSamples: boolean
  readonly statement: "measured" | "no-statement"
  readonly writeToDisplayedMs: (DarwinCaptureProbeGaps & { readonly samples: number }) | null
  readonly writeToReceivedMs: (DarwinCaptureProbeGaps & { readonly samples: number }) | null
} {
  const attemptedCycles = writeHelperMs.length
  if (attemptedCycles === 0) {
    return {
      attemptedCycles: 0,
      countedCycles: 0,
      droppedCycles: 0,
      sufficientSamples: true,
      statement: "measured",
      writeToDisplayedMs: null,
      writeToReceivedMs: null,
    }
  }
  const receivedDeltas: number[] = []
  const displayedDeltas: number[] = []
  let frameCursor = 0
  let sawClearSinceLastColor = false
  let countedCycles = 0

  for (let i = 0; i < attemptedCycles; i += 1) {
    const writeAt = writeHelperMs[i]!
    const nextWriteAt = writeHelperMs[i + 1] ?? Infinity

    // Advance through all frames strictly before this cycle's write to see whether the screen cleared.
    while (frameCursor < frames.length && frames[frameCursor]!.receivedMs < writeAt) {
      const f = frames[frameCursor]!
      if (f.sentinelPixels < pixelThreshold) {
        sawClearSinceLastColor = true
      } else {
        // Color is still present right before this cycle's write -> require a clear frame before counting.
        sawClearSinceLastColor = false
      }
      frameCursor += 1
    }

    // Search this cycle's window [writeAt, nextWriteAt).
    let matchedIndex = -1
    for (let j = frameCursor; j < frames.length; j += 1) {
      const f = frames[j]!
      if (f.receivedMs >= nextWriteAt) break
      if (f.sentinelPixels < pixelThreshold) {
        sawClearSinceLastColor = true
        continue
      }
      // Colored frame: counts ONLY if a clear frame came after the previous colored frame.
      if (!sawClearSinceLastColor) {
        // Old colored frame lingered without an intervening clear frame: drop this cycle.
        frameCursor = j + 1
        matchedIndex = -2
        break
      }
      matchedIndex = j
      break
    }

    if (matchedIndex >= 0) {
      const matched = frames[matchedIndex]!
      countedCycles += 1
      receivedDeltas.push(Math.max(0, matched.receivedMs - writeAt))
      if (matched.displayMs !== null) {
        displayedDeltas.push(Math.max(0, matched.displayMs - writeAt))
      }
      sawClearSinceLastColor = false
      frameCursor = matchedIndex + 1
    }
  }

  const droppedCycles = attemptedCycles - countedCycles
  const minRequired = Math.ceil(attemptedCycles * DARWIN_CAPTURE_PROBE_MIN_SAMPLE_RATIO)
  const sufficientSamples = countedCycles >= minRequired
  const statement: "measured" | "no-statement" = sufficientSamples ? "measured" : "no-statement"
  const recSummary = sufficientSamples ? summarizeSortedNumbers(receivedDeltas) : null
  const dispSummary = sufficientSamples ? summarizeSortedNumbers(displayedDeltas) : null

  return {
    attemptedCycles,
    countedCycles,
    droppedCycles,
    sufficientSamples,
    statement,
    writeToDisplayedMs: dispSummary ? { ...dispSummary, samples: displayedDeltas.length } : null,
    writeToReceivedMs: recSummary ? { ...recSummary, samples: receivedDeltas.length } : null,
  }
}

/**
 * Cut 0 diagnostic caller for ScreenCaptureKit `capture-probe` (#34529 Piece 48):
 * - Runs ONLY on a disposable GitHub-hosted macOS runner (`GITHUB_ACTIONS=true` & `RUNNER_ENVIRONMENT=github-hosted`).
 * - Waits for the helper's `{"ready":true,"startedAtEpochMs":...}` line (10 s timeout) before writing anything,
 *   then maps every write into the helper's `startNs` clock through `startedAtEpochMs`.
 * - Hard-stops on `-3801`, `permission === false`, any macOS prompt, missing ready line, or any refusal.
 * - Keeps pictures strictly in memory (zero image files written to disk); writes ONLY numbers to `$OUT/scstream-cut0.json`.
 * - Emits ZERO probe results and leaves the existing 50 ms and 100 ms limits untouched.
 */
export async function runDarwinCaptureProbe(options: DarwinCaptureProbeOptions): Promise<DarwinCaptureProbeSummary> {
  const env = options.env ?? process.env
  const hosted = env.GITHUB_ACTIONS === "true" && env.RUNNER_ENVIRONMENT === "github-hosted"
  if (!hosted) {
    throw new Error("capture-probe runs only on a GitHub-hosted macOS runner (refused outside github-hosted CI)")
  }
  if (!Number.isSafeInteger(options.appPid) || options.appPid < 2) {
    throw new Error(`capture-probe requires a valid app PID; got ${String(options.appPid)}`)
  }
  if (!Number.isSafeInteger(options.windowId) || options.windowId < 1) {
    throw new Error(`capture-probe requires a positive window id; got ${String(options.windowId)}`)
  }
  const durationMs = options.durationMs ?? 1_500
  const fps = options.fps ?? 60
  const readyTimeoutMs = options.readyTimeoutMs ?? DARWIN_CAPTURE_PROBE_READY_TIMEOUT_MS
  const closeTimeoutMs = options.closeTimeoutMs ?? DARWIN_CAPTURE_PROBE_CLOSE_TIMEOUT_MS
  if (!Number.isSafeInteger(durationMs) || durationMs < 100 || durationMs > 10_000) {
    throw new Error(`capture-probe durationMs must be 100..10000; got ${String(durationMs)}`)
  }
  if (!Number.isSafeInteger(fps) || fps < 1 || fps > 120) {
    throw new Error(`capture-probe fps must be 1..120; got ${String(fps)}`)
  }
  const sentinelRgb = options.sentinelRgb ?? ([255, 0, 255] as const)
  const sentinelCycles = options.writeSentinel ? (options.sentinelCycles ?? 10) : 0
  const sentinelIntervalMs = options.sentinelIntervalMs ?? 100
  const sentinelPixelThreshold = options.sentinelPixelThreshold ?? 4
  const epochNow = options.epochNow ?? (() => Date.now())
  const sleep = options.sleep ?? ((ms: number) => Bun.sleep(ms))
  const runHelper = options.runHelper ?? defaultRunCaptureProbeHelper

  const persistSummary = (summary: DarwinCaptureProbeSummary) => {
    if (!options.outDir) return
    mkdirSync(options.outDir, { recursive: true })
    writeFileSync(join(options.outDir, "scstream-cut0.json"), `${JSON.stringify(summary, null, 2)}\n`, "utf8")
  }

  const args = [
    "capture-probe",
    String(options.appPid),
    String(options.windowId),
    "--duration-ms",
    String(durationMs),
    "--fps",
    String(fps),
    "--sentinel-rgb",
    sentinelRgb.join(","),
  ]

  let resolveReady!: (event: DarwinCaptureProbeReadyEvent) => void
  let readyResolved = false
  const readyPromise = new Promise<DarwinCaptureProbeReadyEvent>((resolve) => {
    resolveReady = (event) => {
      if (!readyResolved) {
        readyResolved = true
        resolve(event)
      }
    }
  })

  const helper = runHelper(options.helperPath, args, durationMs + readyTimeoutMs + 10_000, resolveReady)

  // Wait for either the helper's `{"ready":true,"startedAtEpochMs":...}` line, early exit, or the 10 s timeout.
  let readyTimer: ReturnType<typeof setTimeout> | undefined
  const readyOutcome = await Promise.race([
    readyPromise.then((event) => ({ kind: "ready" as const, event })),
    helper.result.then((result) => ({ kind: "exited" as const, result })),
    new Promise<{ readonly kind: "timeout" }>((resolve) => {
      readyTimer = setTimeout(() => resolve({ kind: "timeout" }), readyTimeoutMs)
    }),
  ])
  if (readyTimer !== undefined) clearTimeout(readyTimer)

  if (readyOutcome.kind === "timeout") {
    // Cancel immediately from the start handle and wait up to `closeTimeoutMs` for confirmed close.
    // Only a confirmed close reports helperState="stopped"; an unclosed helper reports "unknown", never "stopped".
    const confirmedClosed = await cancelAndConfirmClose(helper, closeTimeoutMs)
    const helperState: "stopped" | "unknown" = confirmedClosed ? "stopped" : "unknown"
    const refusal = confirmedClosed
      ? `capture-probe emitted no ready line within ${readyTimeoutMs}ms; helper cancelled and confirmed closed`
      : `capture-probe emitted no ready line within ${readyTimeoutMs}ms; helper close not confirmed after cancel (state unknown)`
    const summary: DarwinCaptureProbeSummary = {
      cut: "scstream-cut0",
      hostedOnly: true,
      permission: false,
      promptDetected: null,
      helperState,
      errorCode: null,
      refusal,
      targetWindowId: options.windowId,
      durationMs,
      requestedFps: fps,
      elapsedMs: 0,
      preCensusMs: null,
      postCensusMs: null,
      frameCount: 0,
      achievedFps: 0,
      gapsMs: null,
      attemptedCycles: sentinelCycles,
      countedCycles: 0,
      droppedCycles: sentinelCycles,
      sufficientSamples: false,
      statement: "no-statement",
      writeToDisplayedMs: null,
      writeToReceivedMs: null,
      probeResultsEmitted: 0,
    }
    persistSummary(summary)
    throw new DarwinCaptureProbeRefusalError(`capture-probe hard stop: ${refusal}`, summary)
  }

  const writeHelperMs: number[] = []
  if (readyOutcome.kind === "ready" && options.writeSentinel && sentinelCycles > 0) {
    const toggle = options.writeSentinel
    const helperEpochZero = readyOutcome.event.startedAtEpochMs
    const readyWallAt = epochNow()
    let sentinelThrew = false
    try {
      for (let cycle = 0; cycle < sentinelCycles; cycle += 1) {
        const targetOffset = (cycle + 1) * sentinelIntervalMs
        const wait = targetOffset - (epochNow() - readyWallAt)
        if (wait > 0) await sleep(wait)
        // Map write wall-clock time into the helper's startNs clock via startedAtEpochMs.
        writeHelperMs.push(epochNow() - helperEpochZero)
        await toggle(cycle, true)
        await sleep(Math.max(10, Math.floor(sentinelIntervalMs / 2)))
        await toggle(cycle, false)
      }
    } catch (error) {
      sentinelThrew = true
      throw error
    } finally {
      try {
        await toggle(sentinelCycles, false)
      } catch {
        // Best-effort clear of sentinel cell if the caller's stream closed.
      }
      if (sentinelThrew) {
        await cancelAndConfirmClose(helper, closeTimeoutMs)
      }
    }
  }

  const helperResult = readyOutcome.kind === "exited" ? readyOutcome.result : await helper.result

  let parsed: DarwinCaptureProbeHelperOutput
  try {
    parsed = parseDarwinCaptureProbeOutput(helperResult.stdout)
  } catch (error) {
    const refusal = `capture-probe helper failed (status=${String(helperResult.status)}, stderrLength=${helperResult.stderr.length}): ${
      error instanceof Error ? error.message : "invalid output"
    }`
    const summary: DarwinCaptureProbeSummary = {
      cut: "scstream-cut0",
      hostedOnly: true,
      permission: false,
      promptDetected: null,
      helperState: "stopped",
      errorCode: null,
      refusal,
      targetWindowId: options.windowId,
      durationMs,
      requestedFps: fps,
      elapsedMs: 0,
      preCensusMs: null,
      postCensusMs: null,
      frameCount: 0,
      achievedFps: 0,
      gapsMs: null,
      attemptedCycles: sentinelCycles,
      countedCycles: 0,
      droppedCycles: sentinelCycles,
      sufficientSamples: false,
      statement: "no-statement",
      writeToDisplayedMs: null,
      writeToReceivedMs: null,
      probeResultsEmitted: 0,
    }
    persistSummary(summary)
    throw new DarwinCaptureProbeRefusalError(refusal, summary)
  }

  const latency = computeWriteToFrameLatencies(writeHelperMs, parsed.frameTimings, sentinelPixelThreshold)
  const summary: DarwinCaptureProbeSummary = {
    cut: "scstream-cut0",
    hostedOnly: true,
    permission: parsed.permission,
    promptDetected: parsed.promptDetected,
    helperState: "stopped",
    errorCode: parsed.errorCode,
    refusal: parsed.refusal,
    targetWindowId: parsed.targetWindowId,
    durationMs: parsed.durationMs,
    requestedFps: parsed.requestedFps,
    elapsedMs: parsed.elapsedMs,
    preCensusMs: parsed.preCensusMs,
    postCensusMs: parsed.postCensusMs,
    frameCount: parsed.frameCount,
    achievedFps: parsed.achievedFps,
    gapsMs: parsed.gapsMs,
    attemptedCycles: latency.attemptedCycles,
    countedCycles: latency.countedCycles,
    droppedCycles: latency.droppedCycles,
    sufficientSamples: latency.sufficientSamples,
    statement: latency.statement,
    writeToDisplayedMs: latency.writeToDisplayedMs,
    writeToReceivedMs: latency.writeToReceivedMs,
    probeResultsEmitted: 0,
  }

  persistSummary(summary)

  const hardStopReason =
    parsed.errorCode === -3801
      ? "SCStreamError -3801 (permission declined)"
      : !parsed.permission
        ? (parsed.refusal ?? "Screen Recording permission absent")
        : parsed.promptDetected
          ? (parsed.refusal ?? "macOS prompt window appeared during capture-probe")
          : parsed.errorCode !== null
            ? (parsed.refusal ?? `SCStream error ${parsed.errorCode}`)
            : parsed.refusal !== null
              ? parsed.refusal
              : helperResult.status !== 0
                ? `capture-probe exited with status ${String(helperResult.status)} (stderrLength=${helperResult.stderr.length})`
                : !readyResolved
                  ? "capture-probe exited without emitting a ready line"
                  : null

  if (hardStopReason !== null) {
    throw new DarwinCaptureProbeRefusalError(`capture-probe hard stop: ${hardStopReason}`, summary)
  }

  return summary
}

const VALID_STREAM_FRAME_STATUSES = new Set<MacStreamFrameStatus>([
  "complete",
  "idle",
  "blank",
  "suspended",
  "started",
  "stopped",
  "decode-failed",
  "unknown",
])

export interface DarwinCaptureStreamRetainedEntry {
  readonly path: string
  readonly pixelsSha256: string
  readonly frameIndex: number
  readonly tMs: number
}

export interface DarwinCaptureStreamHelperOutput {
  readonly permission: boolean
  readonly promptDetected: boolean
  readonly streamStopped: boolean
  readonly errorCode: number | null
  readonly refusal: string | null
  readonly hostedOnly: boolean
  readonly targetWindowId: number
  readonly requestedFps: number
  readonly elapsedMs: number
  readonly preCensusMs: number | null
  readonly postCensusMs: number | null
  readonly stillSha256: string | null
  readonly beforeY: number | null
  readonly afterY: number | null
  readonly frameCount: number
  readonly frames: readonly (MacStreamFrameSummary & {
    readonly markerY?: number | null
    readonly markerPixels?: number | null
  })[]
  readonly retained: Readonly<Record<string, DarwinCaptureStreamRetainedEntry>>
}

export interface DarwinCaptureStreamHandle extends DarwinCaptureProbeHandle {
  readonly writeLine: (line: string) => void
}

export type DarwinCaptureStreamRunner = (
  helperPath: string,
  args: readonly string[],
  timeoutMs: number,
  onReady: (ready: DarwinCaptureProbeReadyEvent) => void,
  onProbeMarker?: (tMs: number | null) => void,
) => DarwinCaptureStreamHandle

function parseProbeMarkerLine(line: string): { readonly probeMarkerTMs: number | null } | null {
  const trimmed = line.trim()
  if (!trimmed.startsWith("{") || !trimmed.includes('"probeMarkerTMs"')) return null
  try {
    const parsed: unknown = JSON.parse(trimmed)
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null
    const val = (parsed as Record<string, unknown>).probeMarkerTMs
    if (val === null) return { probeMarkerTMs: null }
    if (isFiniteNumber(val)) return { probeMarkerTMs: val }
    return null
  } catch {
    return null
  }
}

function errorCodeOf(error: unknown): string {
  if (error && typeof error === "object" && "code" in error) {
    const code = (error as { code?: unknown }).code
    if (typeof code === "string" || typeof code === "number") return String(code)
  }
  return "unknown"
}

/** Whatever else ended the run, a private folder that could not be removed is always named beside it. */
function withCleanupError(reason: string, cleanupError: string | null): string
function withCleanupError(reason: string | null, cleanupError: string | null): string | null
function withCleanupError(reason: string | null, cleanupError: string | null): string | null {
  if (cleanupError === null) return reason
  return reason === null ? cleanupError : `${reason}; ${cleanupError}`
}

/**
 * What a stopped stream throws on. A system error has a code and may name a path, so only its code is kept. Our own
 * errors have none; the run recognises some of them by their words, so those stay as they are.
 */
function captureStreamError(error: unknown, cleanupError: string | null): unknown {
  const code = errorCodeOf(error)
  if (code === "unknown" && cleanupError === null) return error
  const reason =
    code === "unknown" && error instanceof Error ? error.message : `capture-stream stopped by an error (code ${code})`
  const stopped = new Error(withCleanupError(reason, cleanupError))
  if (error instanceof Error) stopped.name = error.name
  return stopped
}

/** Parse the final JSON line from `darwin-input-helper capture-stream` (#34529 Piece 64). */
export function parseDarwinCaptureStreamOutput(stdout: string): DarwinCaptureStreamHelperOutput {
  const lines = stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !parseReadyLine(line) && !parseProbeMarkerLine(line))
  const last = lines[lines.length - 1]
  if (!last) throw new Error("capture-stream produced no JSON summary line")
  let raw: unknown
  try {
    raw = JSON.parse(last)
  } catch {
    throw new Error("capture-stream JSON summary is invalid JSON")
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("capture-stream JSON summary is not an object")
  }
  const obj = raw as Record<string, unknown>
  if (
    typeof obj.permission !== "boolean" ||
    typeof obj.promptDetected !== "boolean" ||
    typeof obj.streamStopped !== "boolean" ||
    typeof obj.hostedOnly !== "boolean" ||
    !isFiniteNumber(obj.targetWindowId) ||
    !isFiniteNumber(obj.requestedFps) ||
    !isFiniteNumber(obj.elapsedMs) ||
    !isFiniteNumber(obj.frameCount) ||
    !Array.isArray(obj.frames) ||
    !obj.retained ||
    typeof obj.retained !== "object" ||
    Array.isArray(obj.retained)
  ) {
    throw new Error("capture-stream summary is missing required fields")
  }
  if (obj.errorCode !== null && !isFiniteNumber(obj.errorCode)) {
    throw new Error("capture-stream errorCode must be a number or null")
  }
  if (obj.refusal !== null && typeof obj.refusal !== "string") {
    throw new Error("capture-stream refusal must be a string or null")
  }
  if (obj.preCensusMs !== null && !isFiniteNumber(obj.preCensusMs)) {
    throw new Error("capture-stream preCensusMs must be a number or null")
  }
  if (obj.postCensusMs !== null && !isFiniteNumber(obj.postCensusMs)) {
    throw new Error("capture-stream postCensusMs must be a number or null")
  }
  if (obj.stillSha256 !== null && typeof obj.stillSha256 !== "string") {
    throw new Error("capture-stream stillSha256 must be a string or null")
  }
  if (obj.beforeY !== undefined && obj.beforeY !== null && !isFiniteNumber(obj.beforeY)) {
    throw new Error("capture-stream beforeY must be a number or null")
  }
  if (obj.afterY !== undefined && obj.afterY !== null && !isFiniteNumber(obj.afterY)) {
    throw new Error("capture-stream afterY must be a number or null")
  }
  const frames: Array<
    MacStreamFrameSummary & { readonly markerY?: number | null; readonly markerPixels?: number | null }
  > = obj.frames.map((entry, index) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      throw new Error(`capture-stream frames[${index}] is not an object`)
    }
    const item = entry as Record<string, unknown>
    if (
      !isFiniteNumber(item.index) ||
      typeof item.status !== "string" ||
      !VALID_STREAM_FRAME_STATUSES.has(item.status as MacStreamFrameStatus) ||
      !isFiniteNumber(item.tMs) ||
      (item.displayMs !== null && !isFiniteNumber(item.displayMs)) ||
      !isFiniteNumber(item.receivedMs) ||
      (item.sha256 !== null && typeof item.sha256 !== "string") ||
      (item.markerY !== undefined && item.markerY !== null && !isFiniteNumber(item.markerY)) ||
      (item.markerPixels !== undefined && item.markerPixels !== null && !isFiniteNumber(item.markerPixels))
    ) {
      throw new Error(`capture-stream frames[${index}] is malformed`)
    }
    return {
      index: item.index,
      status: item.status as MacStreamFrameStatus,
      tMs: item.tMs,
      displayMs: item.displayMs,
      receivedMs: item.receivedMs,
      sha256: item.sha256,
      ...(item.markerY !== undefined && { markerY: item.markerY }),
      ...(item.markerPixels !== undefined && { markerPixels: item.markerPixels }),
    }
  })
  const retained: Record<string, DarwinCaptureStreamRetainedEntry> = {}
  for (const [slot, value] of Object.entries(obj.retained as Record<string, unknown>)) {
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      throw new Error(`capture-stream retained.${slot} is not an object`)
    }
    const item = value as Record<string, unknown>
    if (
      typeof item.path !== "string" ||
      typeof item.pixelsSha256 !== "string" ||
      !isFiniteNumber(item.frameIndex) ||
      !isFiniteNumber(item.tMs)
    ) {
      throw new Error(`capture-stream retained.${slot} is malformed`)
    }
    retained[slot] = {
      path: item.path,
      pixelsSha256: item.pixelsSha256,
      frameIndex: item.frameIndex,
      tMs: item.tMs,
    }
  }
  return {
    permission: obj.permission,
    promptDetected: obj.promptDetected,
    streamStopped: obj.streamStopped,
    errorCode: obj.errorCode,
    refusal: obj.refusal,
    hostedOnly: obj.hostedOnly,
    targetWindowId: obj.targetWindowId,
    requestedFps: obj.requestedFps,
    elapsedMs: obj.elapsedMs,
    preCensusMs: obj.preCensusMs,
    postCensusMs: obj.postCensusMs,
    stillSha256: obj.stillSha256,
    beforeY: (obj.beforeY as number | null | undefined) ?? null,
    afterY: (obj.afterY as number | null | undefined) ?? null,
    frameCount: obj.frameCount,
    frames,
    retained,
  }
}

function defaultRunCaptureStreamHelper(
  helperPath: string,
  args: readonly string[],
  timeoutMs: number,
  onReady: (ready: DarwinCaptureProbeReadyEvent) => void,
  onProbeMarker?: (tMs: number | null) => void,
): DarwinCaptureStreamHandle {
  const child = spawn(helperPath, [...args], {
    stdio: ["pipe", "pipe", "pipe"],
    timeout: timeoutMs,
  })
  const cancel = () => {
    try {
      child.kill("SIGKILL")
    } catch {
      // Child already exited.
    }
  }
  const writeLine = (line: string) => {
    try {
      if (!child.stdin.destroyed && child.stdin.writable) {
        child.stdin.write(`${line}\n`)
      }
    } catch {
      // Helper already closed stdin; its exit status and output report the stop.
    }
  }
  const result = new Promise<DarwinCaptureProbeHelperResult>((resolve, reject) => {
    let stdout = ""
    let stderr = ""
    let partial = ""
    let readyFired = false
    const handleLine = (line: string) => {
      if (!readyFired) {
        const ready = parseReadyLine(line)
        if (ready) {
          readyFired = true
          onReady(ready)
          return
        }
      }
      const probe = parseProbeMarkerLine(line)
      if (probe) onProbeMarker?.(probe.probeMarkerTMs)
    }
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
      stdout += chunk
      partial += chunk
      const lines = partial.split(/\r?\n/)
      partial = lines.pop() ?? ""
      for (const line of lines) handleLine(line)
    })
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
      stderr += chunk
    })
    child.on("error", reject)
    child.on("close", (code) => {
      if (partial.length > 0) handleLine(partial)
      resolve({ status: code, stdout, stderr })
    })
  })
  return { result, writeLine, cancel }
}

interface DarwinCaptureStreamBaseOptions {
  readonly helperPath: string
  readonly appPid: number
  readonly windowId: number
  readonly captureDirectory: string
  readonly onRetained: Parameters<typeof retain>[3]
  readonly fps?: number
  readonly maxDurationMs?: number
  readonly readyTimeoutMs?: number
  readonly closeTimeoutMs?: number
  readonly env?: Readonly<Record<string, string | undefined>>
  readonly epochNow?: () => number
  readonly waitMs?: (ms: number) => Promise<void>
  readonly runHelper?: DarwinCaptureStreamRunner
  readonly removeTempDir?: (dir: string) => void
}

interface DarwinCaptureStreamSessionOutcome<T> {
  readonly permission: boolean
  readonly promptDetected: boolean | null
  readonly streamStopped: boolean
  readonly errorCode: number | null
  readonly refusal: string | null
  readonly startedAtEpochMs?: number
  readonly parsed: DarwinCaptureStreamHelperOutput | null
  readonly timing: T
  readonly pictures: Readonly<Record<string, MacOsc555RetainedPicture | null>>
}

function createStreamFrameCommitter(
  driverName: string,
  captureDirectory: string,
  onRetained: Parameters<typeof retain>[3],
  pendingPngs: Map<string, Buffer>,
): (frames: readonly { readonly ref: string }[]) => void {
  const committedRefs = new Set<string>()
  return (frames) => {
    mkdirSync(captureDirectory, { recursive: true, mode: 0o700 })
    for (const frame of frames) {
      if (committedRefs.has(frame.ref)) continue
      const bytes = pendingPngs.get(frame.ref)
      if (!bytes) {
        throw new Error(`${driverName}.commitFrames missing PNG bytes for ${frame.ref}`)
      }
      const storedRef = retain(captureDirectory, bytes, "png", onRetained)
      if (storedRef !== frame.ref) {
        throw new Error(`${driverName} retained ref mismatch: expected ${frame.ref}, got ${storedRef}`)
      }
      committedRefs.add(frame.ref)
    }
  }
}

/** Which part of our window differs between two pictures of it, in numbers only. */
function changedArea(before: Buffer | undefined, after: Buffer | undefined): string {
  if (!before || !after) return "changed area unknown (picture missing)"
  try {
    const [a, b] = [decodePngBytes(before), decodePngBytes(after)]
    if (a.width !== b.width || a.height !== b.height) return "the window changed its size"
    let [left, top, right, bottom, pixels] = [a.width, a.height, -1, -1, 0]
    for (let at = 0; at < a.rgba.length; at += 4) {
      if (a.rgba[at] === b.rgba[at] && a.rgba[at + 1] === b.rgba[at + 1] && a.rgba[at + 2] === b.rgba[at + 2]) continue
      const [x, y] = [(at / 4) % a.width, Math.floor(at / 4 / a.width)]
      pixels++
      left = Math.min(left, x)
      right = Math.max(right, x)
      top = Math.min(top, y)
      bottom = Math.max(bottom, y)
    }
    if (pixels === 0) return "no pixel differs from the still picture"
    return `${pixels} pixels differ from the still picture, x ${left} to ${right}, y ${top} to ${bottom} of ${a.width}x${a.height}`
  } catch (error) {
    return `changed area unknown (picture unreadable, code ${errorCodeOf(error)})`
  }
}

/**
 * Shared hosted-macOS ScreenCaptureKit stream session lifecycle used by OSC 555 (Piece 64 Commit 1),
 * smooth scrolling (Piece 64 Commit 2), and synchronized output (Piece 67).
 */
async function runDarwinCaptureStreamSession<T>(
  options: DarwinCaptureStreamBaseOptions,
  config: {
    readonly markerRgb?: readonly [number, number, number]
    readonly retainedSlots: readonly string[]
    readonly emptyTiming: T
    readonly pendingPngs: Map<string, Buffer>
  },
  execute: (session: {
    readonly startedAtEpochMs: number
    readonly mark: (phase: string) => void
    readonly queryMarkerTMs: () => Promise<number | null>
  }) => Promise<T>,
): Promise<DarwinCaptureStreamSessionOutcome<T>> {
  const env = options.env ?? process.env
  const fps = options.fps ?? 60
  const maxDurationMs = options.maxDurationMs ?? 20_000
  const readyTimeoutMs = options.readyTimeoutMs ?? DARWIN_CAPTURE_PROBE_READY_TIMEOUT_MS
  const closeTimeoutMs = options.closeTimeoutMs ?? DARWIN_CAPTURE_PROBE_CLOSE_TIMEOUT_MS
  const runHelper = options.runHelper ?? defaultRunCaptureStreamHelper
  const removeTempDir = options.removeTempDir ?? ((dir: string) => rmSync(dir, { recursive: true, force: true }))
  const emptyPictures: Record<string, MacOsc555RetainedPicture | null> = {}
  for (const slot of config.retainedSlots) emptyPictures[slot] = null

  config.pendingPngs.clear()
  const hosted = env.GITHUB_ACTIONS === "true" && env.RUNNER_ENVIRONMENT === "github-hosted"
  if (!hosted) {
    return {
      permission: false,
      promptDetected: null,
      streamStopped: false,
      errorCode: null,
      refusal: "capture-stream runs only on a GitHub-hosted macOS runner",
      parsed: null,
      timing: config.emptyTiming,
      pictures: emptyPictures,
    }
  }
  let tempDir: string
  try {
    tempDir = mkdtempSync(join(tmpdir(), "terminfo-scstream-"))
  } catch (error) {
    return {
      permission: false,
      promptDetected: null,
      streamStopped: false,
      errorCode: null,
      refusal: `failed to create capture-stream temp dir (code ${errorCodeOf(error)})`,
      parsed: null,
      timing: config.emptyTiming,
      pictures: emptyPictures,
    }
  }
  let helperClosed = false
  let cleanedUp = false
  const cleanupTempDir = (): string | null => {
    if (cleanedUp) return null
    cleanedUp = true
    try {
      removeTempDir(tempDir)
      return null
    } catch (error) {
      return `failed to remove capture-stream temp dir (code ${errorCodeOf(error)})`
    }
  }
  try {
    let resolveReady!: (event: DarwinCaptureProbeReadyEvent) => void
    let readyResolved = false
    const readyPromise = new Promise<DarwinCaptureProbeReadyEvent>((resolve) => {
      resolveReady = (event) => {
        if (!readyResolved) {
          readyResolved = true
          resolve(event)
        }
      }
    })
    let probeMarkerWaiter: ((tMs: number | null) => void) | undefined
    const args = [
      "capture-stream",
      String(options.appPid),
      String(options.windowId),
      "--out-dir",
      tempDir,
      "--fps",
      String(fps),
      "--max-duration-ms",
      String(maxDurationMs),
      ...(config.markerRgb ? ["--marker-rgb", config.markerRgb.join(",")] : []),
    ]
    const handle = runHelper(options.helperPath, args, maxDurationMs + readyTimeoutMs + 10_000, resolveReady, (tMs) => {
      const waiter = probeMarkerWaiter
      probeMarkerWaiter = undefined
      waiter?.(tMs)
    })

    let readyTimer: ReturnType<typeof setTimeout> | undefined
    const readyOutcome = await Promise.race([
      readyPromise.then((event) => ({ kind: "ready" as const, event })),
      handle.result.then((result) => ({ kind: "exited" as const, result })),
      new Promise<{ readonly kind: "timeout" }>((resolve) => {
        readyTimer = setTimeout(() => resolve({ kind: "timeout" }), readyTimeoutMs)
      }),
    ])
    if (readyTimer !== undefined) clearTimeout(readyTimer)

    if (readyOutcome.kind === "timeout") {
      const closed = await cancelAndConfirmClose(handle, closeTimeoutMs)
      const cleanupError = cleanupTempDir()
      return {
        permission: false,
        promptDetected: null,
        streamStopped: true,
        errorCode: null,
        refusal: withCleanupError(
          closed
            ? `capture-stream emitted no ready line within ${readyTimeoutMs}ms; helper cancelled and closed`
            : `capture-stream emitted no ready line within ${readyTimeoutMs}ms; helper close unconfirmed`,
          cleanupError,
        ),
        parsed: null,
        timing: config.emptyTiming,
        pictures: emptyPictures,
      }
    }

    let timing: T = config.emptyTiming
    let startedAtEpochMs = 0
    if (readyOutcome.kind === "ready") {
      startedAtEpochMs = readyOutcome.event.startedAtEpochMs
      const queryMarkerTMs = (): Promise<number | null> => {
        let timer: ReturnType<typeof setTimeout> | undefined
        const probePromise = new Promise<number | null>((resolve, reject) => {
          timer = setTimeout(() => {
            probeMarkerWaiter = undefined
            reject(new Error("capture-stream probe-query timed out"))
          }, 2_000)
          probeMarkerWaiter = (tMs) => {
            if (timer !== undefined) clearTimeout(timer)
            resolve(tMs)
          }
          handle.writeLine("probe-query")
        })
        return Promise.race([
          probePromise,
          handle.result.then(() => {
            if (timer !== undefined) clearTimeout(timer)
            probeMarkerWaiter = undefined
            return null
          }),
        ])
      }
      try {
        timing = await execute({
          startedAtEpochMs,
          mark: (phase) => handle.writeLine(`mark ${phase}`),
          queryMarkerTMs,
        })
      } catch (error) {
        handle.writeLine("stop")
        helperClosed = await cancelAndConfirmClose(handle, closeTimeoutMs)
        throw error
      }
      handle.writeLine("stop")
    }

    const helperResult = readyOutcome.kind === "exited" ? readyOutcome.result : await handle.result
    helperClosed = true
    let parsed: DarwinCaptureStreamHelperOutput
    try {
      parsed = parseDarwinCaptureStreamOutput(helperResult.stdout)
    } catch (error) {
      const cleanupError = cleanupTempDir()
      return {
        permission: false,
        promptDetected: null,
        streamStopped: true,
        errorCode: null,
        refusal: withCleanupError(
          `capture-stream helper failed (status=${String(helperResult.status)}): ${
            error instanceof Error ? error.message : "invalid output"
          }`,
          cleanupError,
        ),
        parsed: null,
        timing,
        pictures: emptyPictures,
      }
    }

    const pictures: Record<string, MacOsc555RetainedPicture | null> = {}
    let loadError: string | null = null
    for (const slot of config.retainedSlots) {
      const entry = parsed.retained[slot]
      if (!entry) {
        pictures[slot] = null
        continue
      }
      let bytes: Buffer
      try {
        bytes = readFileSync(entry.path)
      } catch (error) {
        pictures[slot] = null
        loadError ??= `could not read retained ${slot} PNG (code ${errorCodeOf(error)})`
        continue
      }
      if (bytes.length === 0) {
        pictures[slot] = null
        loadError ??= `retained ${slot} PNG was empty`
        continue
      }
      const hex = createHash("sha256").update(bytes).digest("hex")
      const ref = `sha256:${hex}`
      config.pendingPngs.set(ref, bytes)
      pictures[slot] = {
        ref,
        pixelsSha256: entry.pixelsSha256,
        tMs: entry.tMs,
        capturedAt: Math.round(startedAtEpochMs + entry.tMs),
      }
    }

    const cleanupError = cleanupTempDir()
    const refusal = withCleanupError(
      parsed.refusal ??
        loadError ??
        (helperResult.status !== 0
          ? `capture-stream exited with status ${String(helperResult.status)}`
          : !readyResolved
            ? "capture-stream exited without emitting a ready line"
            : null),
      cleanupError,
    )

    return {
      permission: parsed.permission,
      promptDetected: parsed.promptDetected,
      streamStopped: parsed.streamStopped || helperResult.status !== 0 || !readyResolved,
      errorCode: parsed.errorCode,
      refusal,
      startedAtEpochMs,
      parsed,
      timing,
      pictures,
    }
  } catch (error) {
    // Every way out above has removed the folder already; only an error thrown on the way gets here.
    const leftBehind = [helperClosed ? null : "helper close unconfirmed", cleanupTempDir()].filter((s) => s !== null)
    throw captureStreamError(error, leftBehind.length > 0 ? leftBehind.join("; ") : null)
  }
}

export interface DarwinOsc555StreamDriverOptions extends DarwinCaptureStreamBaseOptions {
  readonly ownFlashMs?: number
  readonly targetWindowMs?: number
  readonly unknownWindowMs?: number
  readonly settleMs?: number
  readonly stillSettleMs?: number
}

/**
 * Create the hosted-macOS ScreenCaptureKit fast-picture driver for `extensions.osc555-flash` (#34529 Piece 64 Commit 1).
 */
export function createDarwinOsc555StreamDriver(
  options: DarwinOsc555StreamDriverOptions,
): NonNullable<TermProbeSource["macOsc555Stream"]> {
  const pendingPngs = new Map<string, Buffer>()
  const commitFrames = createStreamFrameCommitter(
    "macOsc555Stream",
    options.captureDirectory,
    options.onRetained,
    pendingPngs,
  )
  return {
    waitMs: options.waitMs ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms))),
    epochNow: options.epochNow ?? (() => Date.now()),
    ...(options.ownFlashMs !== undefined && { ownFlashMs: options.ownFlashMs }),
    ...(options.targetWindowMs !== undefined && { targetWindowMs: options.targetWindowMs }),
    ...(options.unknownWindowMs !== undefined && { unknownWindowMs: options.unknownWindowMs }),
    ...(options.settleMs !== undefined && { settleMs: options.settleMs }),
    ...(options.stillSettleMs !== undefined && { stillSettleMs: options.stillSettleMs }),
    run: async (execute) => {
      const res = await runDarwinCaptureStreamSession(
        // Seven pauses at rest and three seconds of looking: about 15 s.
        { ...options, maxDurationMs: options.maxDurationMs ?? 30_000 },
        {
          retainedSlots: ["still", "own-flash", "osc555"],
          emptyTiming: { stillStartMs: 0, stillEndMs: 0, rounds: [] },
          pendingPngs,
        },
        (session) =>
          execute({
            startedAtEpochMs: session.startedAtEpochMs,
            mark: (phase) => session.mark(phase),
          }),
      )
      return {
        permission: res.permission,
        promptDetected: res.promptDetected,
        streamStopped: res.streamStopped,
        errorCode: res.errorCode,
        refusal: res.refusal,
        ...(res.startedAtEpochMs !== undefined && { startedAtEpochMs: res.startedAtEpochMs }),
        stillSha256: res.parsed?.stillSha256 ?? null,
        stillStartMs: res.timing.stillStartMs,
        stillEndMs: res.timing.stillEndMs,
        frames: res.parsed?.frames ?? [],
        rounds: res.timing.rounds,
        stillPicture: res.pictures.still ?? null,
        ownFlashPicture: res.pictures["own-flash"] ?? null,
        effectPicture: res.pictures.osc555 ?? null,
        ...(res.pictures.still &&
          res.pictures.osc555 && {
            changedArea: changedArea(pendingPngs.get(res.pictures.still.ref), pendingPngs.get(res.pictures.osc555.ref)),
          }),
      }
    },
    commitFrames,
  }
}

export interface DarwinSmoothScrollStreamDriverOptions extends DarwinCaptureStreamBaseOptions {
  readonly readGrid: () => Promise<{ readonly rows: number; readonly cols: number } | null>
  readonly settleMs?: number
  readonly trialWindowMs?: number
}

/**
 * Create the hosted-macOS ScreenCaptureKit fast-picture driver for `modes.decsclm` (#34529 Piece 64 Commit 2).
 */
export function createDarwinSmoothScrollStreamDriver(
  options: DarwinSmoothScrollStreamDriverOptions,
): NonNullable<TermProbeSource["macSmoothScrollStream"]> {
  const pendingPngs = new Map<string, Buffer>()
  const commitFrames = createStreamFrameCommitter(
    "macSmoothScrollStream",
    options.captureDirectory,
    options.onRetained,
    pendingPngs,
  )
  return {
    readGrid: options.readGrid,
    waitMs: options.waitMs ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms))),
    epochNow: options.epochNow ?? (() => Date.now()),
    ...(options.settleMs !== undefined && { settleMs: options.settleMs }),
    ...(options.trialWindowMs !== undefined && { trialWindowMs: options.trialWindowMs }),
    run: async (execute) => {
      const res = await runDarwinCaptureStreamSession(
        options,
        {
          markerRgb: MAC_SMOOTH_SCROLL_MARKER_RGB,
          retainedSlots: ["before", "after", "mid-on", "mid-off"],
          emptyTiming: {
            blankStartMs: 0,
            blankEndMs: 0,
            beforeStartMs: 0,
            beforeEndMs: 0,
            afterStartMs: 0,
            afterEndMs: 0,
            afterSet: null as 0 | 1 | 2 | 3 | 4 | null,
            afterSetEndAnswered: false,
            trials: [],
          },
          pendingPngs,
        },
        (session) =>
          execute({
            startedAtEpochMs: session.startedAtEpochMs,
            mark: (phase) => session.mark(phase),
          }),
      )
      const scrollFrames: MacSmoothScrollFrameSummary[] = (res.parsed?.frames ?? []).map((frame) => ({
        index: frame.index,
        status: frame.status,
        tMs: frame.tMs,
        displayMs: frame.displayMs,
        receivedMs: frame.receivedMs,
        sha256: frame.sha256,
        markerY: frame.markerY ?? null,
        markerPixels: frame.markerPixels ?? null,
      }))
      return {
        permission: res.permission,
        promptDetected: res.promptDetected,
        streamStopped: res.streamStopped,
        errorCode: res.errorCode,
        refusal: res.refusal,
        ...(res.startedAtEpochMs !== undefined && { startedAtEpochMs: res.startedAtEpochMs }),
        afterSet: res.timing.afterSet,
        afterSetEndAnswered: res.timing.afterSetEndAnswered,
        blankStartMs: res.timing.blankStartMs,
        blankEndMs: res.timing.blankEndMs,
        beforeStartMs: res.timing.beforeStartMs,
        beforeEndMs: res.timing.beforeEndMs,
        afterStartMs: res.timing.afterStartMs,
        afterEndMs: res.timing.afterEndMs,
        beforeY: res.parsed?.beforeY ?? null,
        afterY: res.parsed?.afterY ?? null,
        frames: scrollFrames,
        trials: res.timing.trials,
        beforePicture: res.pictures.before ?? null,
        afterPicture: res.pictures.after ?? null,
        midOnPicture: res.pictures["mid-on"] ?? null,
        midOffPicture: res.pictures["mid-off"] ?? null,
      }
    },
    commitFrames,
  }
}

export interface DarwinSyncOutputStreamDriverOptions extends DarwinCaptureStreamBaseOptions {
  readonly appLabel?: string
  readonly readGrid: () => Promise<{ readonly rows: number; readonly cols: number } | null>
  readonly longHoldMs?: number
  readonly controlWindowMs?: number
  readonly releaseWindowMs?: number
  readonly clearSettleMs?: number
  readonly blankSettleMs?: number
}

/**
 * Create the hosted-macOS ScreenCaptureKit fast-picture driver for `modes.synchronized-output` (#34529 Piece 67).
 */
export function createDarwinSyncOutputStreamDriver(
  options: DarwinSyncOutputStreamDriverOptions,
): NonNullable<TermProbeSource["macSyncOutputStream"]> {
  const pendingPngs = new Map<string, Buffer>()
  const commitFrames = createStreamFrameCommitter(
    "macSyncOutputStream",
    options.captureDirectory,
    options.onRetained,
    pendingPngs,
  )
  return {
    ...(options.appLabel !== undefined && { appLabel: options.appLabel }),
    readGrid: options.readGrid,
    waitMs: options.waitMs ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms))),
    epochNow: options.epochNow ?? (() => Date.now()),
    ...(options.longHoldMs !== undefined && { longHoldMs: options.longHoldMs }),
    ...(options.controlWindowMs !== undefined && { controlWindowMs: options.controlWindowMs }),
    ...(options.releaseWindowMs !== undefined && { releaseWindowMs: options.releaseWindowMs }),
    ...(options.clearSettleMs !== undefined && { clearSettleMs: options.clearSettleMs }),
    ...(options.blankSettleMs !== undefined && { blankSettleMs: options.blankSettleMs }),
    run: async (execute) => {
      const res = await runDarwinCaptureStreamSession(
        options,
        {
          markerRgb: MAC_SYNC_OUTPUT_MARKER_RGB,
          retainedSlots: ["sync-blank", "sync-control", "sync-held", "sync-released"],
          emptyTiming: {
            blankStartMs: 0,
            blankEndMs: 0,
            probeSentMs: 0,
            probePosAnswered: false,
            probeEndMs: 0,
            probeClearSentMs: 0,
            probeClearPosAnswered: false,
            probeClearEndMs: 0,
            rounds: [],
          },
          pendingPngs,
        },
        (session) =>
          execute({
            startedAtEpochMs: session.startedAtEpochMs,
            mark: (phase) => session.mark(phase),
            queryMarkerTMs: session.queryMarkerTMs,
          }),
      )
      const syncFrames: MacSmoothScrollFrameSummary[] = (res.parsed?.frames ?? []).map((frame) => ({
        index: frame.index,
        status: frame.status,
        tMs: frame.tMs,
        displayMs: frame.displayMs,
        receivedMs: frame.receivedMs,
        sha256: frame.sha256,
        markerY: frame.markerY ?? null,
        markerPixels: frame.markerPixels ?? null,
      }))
      return {
        permission: res.permission,
        promptDetected: res.promptDetected,
        streamStopped: res.streamStopped,
        errorCode: res.errorCode,
        refusal: res.refusal,
        ...(res.startedAtEpochMs !== undefined && { startedAtEpochMs: res.startedAtEpochMs }),
        blankStartMs: res.timing.blankStartMs,
        blankEndMs: res.timing.blankEndMs,
        probeSentMs: res.timing.probeSentMs,
        probePosAnswered: res.timing.probePosAnswered,
        probeEndMs: res.timing.probeEndMs,
        probeClearSentMs: res.timing.probeClearSentMs,
        probeClearPosAnswered: res.timing.probeClearPosAnswered,
        probeClearEndMs: res.timing.probeClearEndMs,
        frames: syncFrames,
        rounds: res.timing.rounds,
        blankPicture: res.pictures["sync-blank"] ?? null,
        controlPicture: res.pictures["sync-control"] ?? null,
        heldPicture: res.pictures["sync-held"] ?? null,
        releasedPicture: res.pictures["sync-released"] ?? null,
      }
    },
    commitFrames,
  }
}
