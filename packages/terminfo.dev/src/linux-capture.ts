import { createHash } from "node:crypto"
import { mkdirSync, readFileSync, realpathSync, statSync } from "node:fs"
import { mkdtemp, readFile, rm } from "node:fs/promises"
import { join } from "node:path"
import type { ProbeCapture } from "./probes/unified.ts"
import { writeTTY } from "./tty.ts"

export interface LiveExecutable {
  path: string
  sha256: string
}

/**
 * Successful byte measurements of live executables (34549, @cto 1c9a7980). Hashing a 12-29 MB terminal
 * binary twice per capture pushed sgr.blink's samples past their gap bound, so a success is reused,
 * but only for the same expected path and digest, the same process lifetime (pid AND its start time,
 * so pid reuse is a new key), and the same image file (device, inode, size, mtime, ctime of
 * /proc/<pid>/exe, so an exec into another image or a replaced file is a new key). A file a running
 * process executes cannot be written (ETXTBSY) and any write moves ctime, so a key seen before names
 * the bytes that were hashed. Insertion-ordered and bounded; the oldest entry goes first.
 */
const verifiedExecutables = new Set<string>()
const VERIFIED_EXECUTABLE_LIMIT = 64

/**
 * The reuse key of one live process image. A /proc entry that cannot be read throws here, as the hash
 * read below would; a start time that cannot be parsed is a broken /proc contract and throws too.
 */
function liveExecutableKey(pid: number, expected: LiveExecutable): string {
  const stat = readFileSync(`/proc/${pid}/stat`, "utf8")
  const file = statSync(`/proc/${pid}/exe`, { bigint: true })
  // Field 22 (starttime) is the 20th after the parenthesised command name, which may itself hold spaces.
  const startTime = stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19]
  if (startTime === undefined || !/^\d+$/.test(startTime)) {
    throw new Error(`Live executable start time unreadable for PID ${pid}`)
  }
  return [expected.path, expected.sha256, pid, startTime, file.dev, file.ino, file.size, file.mtimeNs, file.ctimeNs]
    .map(String)
    .join(":")
}

/** Bind a launched process to the same actual ELF bytes recorded by the launcher. */
export function assertLiveExecutable(pid: number, expected: LiveExecutable): void {
  if (
    !Number.isSafeInteger(pid) ||
    pid < 2 ||
    !expected.path.startsWith("/") ||
    !/^[0-9a-f]{64}$/.test(expected.sha256)
  ) {
    throw new Error("Invalid measured executable identity")
  }
  const path = realpathSync(`/proc/${pid}/exe`)
  if (path !== expected.path) throw new Error(`Live executable path mismatch for PID ${pid}: ${path}`)
  const key = liveExecutableKey(pid, expected)
  if (verifiedExecutables.has(key)) return
  if (digest(readFileSync(`/proc/${pid}/exe`)) !== expected.sha256) {
    throw new Error(`Live executable digest mismatch for PID ${pid}`)
  }
  verifiedExecutables.add(key)
  if (verifiedExecutables.size > VERIFIED_EXECUTABLE_LIMIT) {
    const oldest = verifiedExecutables.values().next().value
    if (oldest !== undefined) verifiedExecutables.delete(oldest)
  }
}

import {
  command,
  convertCapture,
  converterIdentity,
  finishCapture,
  type NamedTextOrigin,
  type OriginResolver,
} from "./capture-core.ts"

function digest(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex")
}

/** The window's own pixel size, parsed from xdotool getwindowgeometry --shell. */
export function windowPixels(geometry: string): { width: number; height: number } {
  const width = /^WIDTH=(\d+)$/m.exec(geometry)?.[1]
  const height = /^HEIGHT=(\d+)$/m.exec(geometry)?.[1]
  const parsed = { width: Number(width), height: Number(height) }
  if (
    !Number.isSafeInteger(parsed.width) ||
    !Number.isSafeInteger(parsed.height) ||
    parsed.width < 1 ||
    parsed.height < 1
  ) {
    throw new Error(`Cannot read the captured window's pixel size out of ${JSON.stringify(geometry)}`)
  }
  return parsed
}

export interface WindowRect {
  x: number
  y: number
  width: number
  height: number
}

/** A window's placed rectangle, parsed from xdotool getwindowgeometry --shell. */
export function windowRectangle(geometry: string, windowId?: string): WindowRect {
  const window = windowId === undefined || windowId === "" ? "" : ` for window ${windowId}`
  const field = (name: string): number => {
    const match = new RegExp(`^${name}=(-?\\d+)$`, "m").exec(geometry)
    if (match?.[1] === undefined) throw new Error(`getwindowgeometry${window} has no ${name}: ${geometry.trim()}`)
    return Number(match[1])
  }
  return { x: field("X"), y: field("Y"), ...windowPixels(geometry) }
}

/**
 * The owned focus helper a run records (#33305), or null when the run has none. The helper is a second
 * visible top-level window, so the capture census must know it by exact id: an unrecorded second window
 * stays a refusal, and a helper named without the PID its receipt records cannot be told from one.
 */
export function recordedFocusHelper(env: NodeJS.ProcessEnv = process.env): { windowId: string; pid: string } | null {
  const windowId = env.TERMINFO_FOCUS_HELPER_WINDOW?.trim()
  if (windowId === undefined || windowId === "") return null
  if (!/^\d+$/.test(windowId)) throw new Error(`TERMINFO_FOCUS_HELPER_WINDOW is not an X window id: ${windowId}`)
  const pid = env.TERMINFO_FOCUS_HELPER_PID?.trim()
  if (pid === undefined || !/^\d+$/.test(pid)) {
    throw new Error(
      `The recorded focus helper window ${windowId} names no owning PID: TERMINFO_FOCUS_HELPER_PID must ` +
        "carry the PID its receipt records, so an unrelated window with the same id cannot be excluded",
    )
  }
  return { windowId, pid }
}

function withWindowPixels(geometry: string, width: number, height: number): string {
  windowPixels(geometry)
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1) {
    throw new Error(`Declared window resize requires positive integer pixels; got ${width}x${height}`)
  }
  return geometry.replace(/^WIDTH=\d+$/m, `WIDTH=${width}`).replace(/^HEIGHT=\d+$/m, `HEIGHT=${height}`)
}

function describeWindowGeometry(geometry: string): string {
  const width = /^WIDTH=(\d+)$/m.exec(geometry)?.[1]
  const height = /^HEIGHT=(\d+)$/m.exec(geometry)?.[1]
  const x = /^X=(-?\d+)$/m.exec(geometry)?.[1]
  const y = /^Y=(-?\d+)$/m.exec(geometry)?.[1]
  if (width !== undefined && height !== undefined && x !== undefined && y !== undefined) {
    return `${width}x${height} at ${x},${y}`
  }
  return JSON.stringify(geometry)
}

function geometryChangedError(windowId: string, featureId: string, declared: string, observed: string): Error {
  const declaredSummary = describeWindowGeometry(declared)
  const observedSummary = describeWindowGeometry(observed)
  const detail =
    declaredSummary === observedSummary
      ? `declared ${JSON.stringify(declared)}, observed ${JSON.stringify(observed)}`
      : `declared ${declaredSummary}, observed ${observedSummary}`
  return new Error(`Capture window ${windowId} geometry changed during ${featureId}: ${detail}`)
}

/** The DISPLAY screen's pixel size, parsed from xdpyinfo. */
export function screenPixels(display: string): { width: number; height: number } {
  const match = /dimensions:\s+(\d+)x(\d+)\s+pixels/.exec(display)
  const parsed = { width: Number(match?.[1]), height: Number(match?.[2]) }
  if (
    !Number.isSafeInteger(parsed.width) ||
    !Number.isSafeInteger(parsed.height) ||
    parsed.width < 1 ||
    parsed.height < 1
  ) {
    throw new Error(`Cannot read the DISPLAY screen's pixel size out of ${JSON.stringify(display)}`)
  }
  return parsed
}

/** Resolve the actual terminal ancestor, never a class label or newest window. */
export function kittyAncestor(executable: LiveExecutable): number {
  let pid = process.pid
  for (let depth = 0; depth < 64 && pid > 1; depth++) {
    const path = realpathSync(`/proc/${pid}/exe`)
    if (path === executable.path) {
      assertLiveExecutable(pid, executable)
      return pid
    }
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8")
    const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ")
    const parent = Number(fields[1])
    if (!Number.isSafeInteger(parent) || parent < 1 || parent === pid) {
      throw new Error(`Cannot resolve terminal parent of collector PID ${pid}`)
    }
    pid = parent
  }
  throw new Error(`Collector PID ${process.pid} has no ancestor running ${executable.path}`)
}

/** Optional Linux adapter. Once configured, every ownership/capture failure is loud. */
/**
 * The fixed wait before every Linux capture reads the screen (static-frame settling). Exported so a
 * probe can state what this collector cannot see: an update held for less than this is never read
 * (#33032, @cto e9641d54).
 */
export const LINUX_CAPTURE_SETTLE_MS = 150

export async function createLinuxCapture(
  directory: string,
  executable: LiveExecutable,
  onRetained: Parameters<typeof finishCapture>[0]["onRetained"],
) {
  if (process.platform !== "linux" || !process.env.DISPLAY) {
    throw new Error("Linux capture requires Linux and the owned DISPLAY")
  }
  // The run's own focus witness is a second visible top-level window (#33305). Only the exact id it
  // recorded is excluded, and only while that id still belongs to the PID its receipt names: any
  // other extra window stays today's refusal, byte for byte.
  const focusHelper = recordedFocusHelper()
  const kittyPid = kittyAncestor(executable)
  const windows = (await command("xdotool", ["search", "--onlyvisible", "--pid", String(kittyPid)]))
    .toString()
    .trim()
    .split(/\s+/)
    .filter(Boolean)
  const windowId = windows[0]
  if (windows.length !== 1 || !windowId || !/^\d+$/.test(windowId)) {
    throw new Error(`Collector's Kitty PID ${kittyPid} owns ${windows.length} visible windows; expected one`)
  }
  const ownedWindowId = windowId
  const display = (await command("xdpyinfo", [])).toString()
  const rootLines = display.split("\n").filter((line) => /root window id:/.test(line))
  const roots = rootLines.map((line) => {
    const match = /^\s*root window id:\s*0x([0-9a-fA-F]+)\s*$/.exec(line)
    const rootId = match?.[1]
    return rootId === undefined ? NaN : Number.parseInt(rootId, 16)
  })
  if (roots.length === 0 || roots.some((root) => !Number.isSafeInteger(root))) {
    throw new Error("Cannot identify DISPLAY root windows for capture")
  }
  async function assertFocusHelperIdentity(deadline?: number) {
    if (focusHelper === null) return
    const owner = (await command("xdotool", ["getwindowpid", focusHelper.windowId], undefined, deadline))
      .toString()
      .trim()
    if (owner !== focusHelper.pid) {
      throw new Error(
        `Recorded focus helper window ${focusHelper.windowId} belongs to PID ${owner}, not the recorded PID ${focusHelper.pid}`,
      )
    }
  }
  /** Refuse a capture whose owned window and recorded helper overlap: same pixels, no witness. */
  async function assertFocusHelperClear(ownedGeometry: string, deadline?: number) {
    if (focusHelper === null) return
    const helperGeometry = (
      await command("xdotool", ["getwindowgeometry", "--shell", focusHelper.windowId], undefined, deadline)
    ).toString()
    const owned = windowRectangle(ownedGeometry, ownedWindowId)
    const helper = windowRectangle(helperGeometry, focusHelper.windowId)
    const intersects =
      helper.x < owned.x + owned.width &&
      owned.x < helper.x + helper.width &&
      helper.y < owned.y + owned.height &&
      owned.y < helper.y + helper.height
    if (intersects) {
      const place = (rect: WindowRect) => `${rect.width}x${rect.height} at ${rect.x},${rect.y}`
      throw new Error(
        `Capture refused: the recorded focus helper window ${focusHelper.windowId} (${place(helper)}) intersects ` +
          `the owned capture window ${ownedWindowId} (${place(owned)})`,
      )
    }
  }
  async function assertOwned(deadline?: number) {
    if (kittyAncestor(executable) !== kittyPid) throw new Error("Collector terminal process changed during capture")
    const owner = (await command("xdotool", ["getwindowpid", ownedWindowId], undefined, deadline)).toString().trim()
    if (owner !== String(kittyPid)) throw new Error(`Capture window ${windowId} no longer belongs to Kitty ${kittyPid}`)
    const visible = (
      await command("xdotool", ["search", "--onlyvisible", "--maxdepth", "1", "--name", ".*"], undefined, deadline)
    )
      .toString()
      .trim()
      .split(/\s+/)
    if (visible.some((id) => !/^\d+$/.test(id) || !Number.isSafeInteger(Number(id)))) {
      throw new Error("Invalid visible top-level window census for capture")
    }
    const topLevel = visible.filter((id) => !roots.includes(Number(id)))
    if (focusHelper === null) {
      if (topLevel.length !== 1 || topLevel[0] !== ownedWindowId) {
        throw new Error(`Capture requires only its owned visible top-level window; found ${topLevel.join(", ")}`)
      }
      return
    }
    if (!topLevel.includes(focusHelper.windowId)) {
      throw new Error(
        `Recorded focus helper window ${focusHelper.windowId} is not a visible top-level window during capture; ` +
          `found ${topLevel.join(", ") || "none"}`,
      )
    }
    if (!topLevel.includes(ownedWindowId)) {
      throw new Error(`Capture requires only its owned visible top-level window; found ${topLevel.join(", ")}`)
    }
    const unexpected = topLevel.filter((id) => id !== ownedWindowId && id !== focusHelper.windowId)
    if (unexpected.length > 0) {
      throw new Error(`Capture requires only its owned visible top-level window; found ${topLevel.join(", ")}`)
    }
  }
  await assertOwned()
  await assertFocusHelperIdentity()
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  const converter = await converterIdentity()
  const startupGeometry = (await command("xdotool", ["getwindowgeometry", "--shell", windowId])).toString()
  const startupWindow = windowPixels(startupGeometry)
  const screen = screenPixels(display)
  if (startupWindow.width > screen.width || startupWindow.height > screen.height) {
    throw new Error(
      `window ${startupWindow.width}x${startupWindow.height} exceeds the ${screen.width}x${screen.height} screen`,
    )
  }
  let declaredGeometry = startupGeometry
  let declaredByFeatureId: string | undefined
  const declareWindowSize = (width: number, height: number, featureId: string): void => {
    if (typeof featureId !== "string" || featureId.trim().length === 0) {
      throw new Error("Declared window resize requires the owning featureId")
    }
    if (declaredByFeatureId !== undefined && declaredByFeatureId !== featureId) {
      throw new Error(
        `Capture window ${windowId} left resized by ${declaredByFeatureId} (${describeWindowGeometry(declaredGeometry)}, startup ${describeWindowGeometry(startupGeometry)}) during ${featureId}`,
      )
    }
    const nextGeometry = withWindowPixels(startupGeometry, width, height)
    if (width > screen.width || height > screen.height) {
      throw new Error(`window ${width}x${height} exceeds the ${screen.width}x${screen.height} screen`)
    }
    declaredGeometry = nextGeometry
    declaredByFeatureId = nextGeometry === startupGeometry ? undefined : featureId
  }
  /** How many times one labelled acquisition has been asked for, so a retry is visible as one. */
  const attempts = new Map<string, number>()
  const acquire = async (
    featureId: string,
    deadline?: number,
    identity?: { role: string; label: string; duringSettle?: string; settleMs?: number },
  ) => {
    const phaseStart = performance.now()
    let phase = phaseStart
    const mark = () => {
      const now = performance.now()
      const elapsed = Math.round(now - phase)
      phase = now
      return elapsed
    }
    const attemptKey = `${featureId}\u0000${identity?.label ?? ""}`
    const attempt = (attempts.get(attemptKey) ?? 0) + 1
    attempts.set(attemptKey, attempt)
    const expectedGeometry = declaredGeometry
    const expectedFeatureId = declaredByFeatureId
    if (expectedGeometry !== startupGeometry && featureId !== expectedFeatureId) {
      throw new Error(
        `Capture window ${windowId} left resized by ${String(expectedFeatureId)} (${describeWindowGeometry(expectedGeometry)}, startup ${describeWindowGeometry(startupGeometry)}) during ${featureId}`,
      )
    }
    // #33204 (@cto 14ecc7a0 item B): bytes the CAPTURE REQUEST carries are written here, once, from this
    // adapter's own terminal writer, at the start of the settle. A probe-side timer write lands while a
    // capture is in flight, the call log then records an interleaved call, and replay drops the whole
    // scope as Incomplete; this write never enters that log. It is recorded on the acquisition trace
    // instead, on the same monotonic basis, so the ordered fact (write, then settle, then read) is
    // re-readable from the capture result. Empty bytes are refused like restoreAfterPaint's empty
    // restoration: a write that writes nothing is not a reading.
    const duringSettle = identity?.duringSettle
    if (duringSettle !== undefined && duringSettle.length === 0) {
      throw new Error(`${identity?.label ?? featureId}: duringSettle must be nonempty`)
    }
    // #39364 (@cto 08997476): a request may name its own wait before the frame instead of this adapter's
    // constant. Only a route whose adapter writes `duringSettle` inside the same wait is allowed to ask
    // (serve.ts refuses the field by name elsewhere), and the number is refused by name here when it is
    // not a wait at all: a negative or unreadable value would otherwise fall through to setTimeout's
    // clamp and read as "no settle asked" while the frame was taken early.
    const askedSettleMs = identity?.settleMs
    if (
      askedSettleMs !== undefined &&
      (!Number.isFinite(askedSettleMs) || askedSettleMs < 0 || Math.round(askedSettleMs) !== askedSettleMs)
    ) {
      throw new Error(
        `${identity?.label ?? featureId}: settleMs must be a non-negative whole number of milliseconds, got ${String(askedSettleMs)}`,
      )
    }
    // Static-frame settling is recorded; callbacks own any temporal schedule. The configured delay is
    // reported beside the ELAPSED one: a reader deciding whether this wait is redundant needs what the
    // clock actually did, not what the constant asked for (@cto 34261).
    const settleMs = askedSettleMs ?? LINUX_CAPTURE_SETTLE_MS
    let duringSettleWrite: { bytes: string; atMs: number } | undefined
    await new Promise<void>((resolve) => {
      if (duringSettle !== undefined) {
        writeTTY(duringSettle)
        duringSettleWrite = { bytes: duringSettle, atMs: Math.round(performance.now() - phaseStart) }
      }
      setTimeout(resolve, settleMs)
    })
    const settleElapsedMs = mark()
    await assertOwned(deadline)
    const ownedMs = mark()
    await assertFocusHelperIdentity(deadline)
    const focusIdentityMs = mark()
    const before = (
      await command("xdotool", ["getwindowgeometry", "--shell", windowId], undefined, deadline)
    ).toString()
    const geometryMs = mark()
    if (before !== expectedGeometry) throw geometryChangedError(windowId, featureId, expectedGeometry, before)
    await assertFocusHelperClear(before, deadline)
    const focusClearMs = mark()
    // #39364: when the frame begins, on the same basis as every other bucket, so a reader can place the
    // pixels in time without reconstructing the sum. Taken BEFORE the capture command, never after it:
    // convert and retention happen after these pixels exist and never delay them.
    const frameStartMs = Math.round(performance.now() - phaseStart)
    const observedWindow = windowPixels(before)
    if (observedWindow.width > screen.width || observedWindow.height > screen.height) {
      throw new Error(
        `window ${observedWindow.width}x${observedWindow.height} exceeds the ${screen.width}x${screen.height} screen`,
      )
    }
    const pointerImage = featureId === "extensions.osc22-pointer"
    let original: Buffer
    if (pointerImage) {
      // scrot's "-" output reopens /dev/stdout, which cannot reopen the spawn pipe.
      const temporary = await mkdtemp(join(directory, ".osc22-"))
      try {
        const output = join(temporary, "pointer.png")
        await command(
          "scrot",
          ["--pointer", "--window", windowId, "--silent", "--format", "png", "--file", output],
          undefined,
          deadline,
        )
        original = await readFile(output)
      } finally {
        await rm(temporary, { recursive: true, force: true })
      }
    } else {
      original = await command("xwd", ["-id", windowId, "-nobdrs", "-silent"], undefined, deadline)
    }
    const captureMs = mark()
    const capturedAt = Date.now()
    const source = {
      bytes: original,
      format: pointerImage ? ("png" as const) : ("xwd" as const),
      width: observedWindow.width,
      height: observedWindow.height,
      capturedAt,
    }
    // Decode the acquired image once for both required outputs, through the one converter owner. Both
    // Linux routes (XWD and the pointer PNG) retain the normalized PNG (#30764), chosen here (#34549).
    const { png, frame: decoded } = await convertCapture({
      bytes: original,
      format: source.format,
      extent: observedWindow,
      retain: "normalized",
      scratchDirectory: directory,
      featureId,
      deadline,
    })
    const convertMs = mark()
    await assertOwned(deadline)
    const after = (await command("xdotool", ["getwindowgeometry", "--shell", windowId], undefined, deadline)).toString()
    if (after !== expectedGeometry) throw geometryChangedError(windowId, featureId, expectedGeometry, after)
    if (declaredGeometry !== expectedGeometry) {
      throw geometryChangedError(windowId, featureId, expectedGeometry, declaredGeometry)
    }
    return {
      source,
      png,
      decoded,
      trace: {
        featureId,
        collectorPid: process.pid,
        kittyPid,
        executable,
        windowId,
        geometry: before,
        converter,
        // The delay this read asked for, and what it actually took, kept apart. Read from the request
        // when it named one (#39364, @cto 08997476) and otherwise from the constant, never spelled
        // again: a second literal would keep saying 150 while an experiment asked for less, and the
        // trace is the only place a reader can see which delay a run was bound to (34129 settle study).
        settleMs,
        // #39364: where the frame sits relative to the request's own duringSettle write, in ms. This is
        // the number that decides whether the pixels prove anything about a window that closes at the
        // terminal's flush timeout; absent when the request carried no write to measure from.
        ...(duringSettleWrite !== undefined ? { frameAtMs: frameStartMs - duringSettleWrite.atMs } : {}),
        // #33204 (@cto 14ecc7a0): the request's duringSettle bytes were written once, at atMs on this
        // trace's own basis, BEFORE the frame was captured. Absent when the request carried none.
        ...(duringSettleWrite !== undefined ? { duringSettle: duringSettleWrite } : {}),
        // One monotonic basis (performance.now) for every duration; capturedAt keeps its wall-clock
        // meaning. The identity names which leg this acquisition was (its own role and label) and
        // which attempt at that leg, so a retry is distinguishable from a first shot (@cto 34261).
        acquisition: {
          role: identity?.role ?? "unknown",
          label: identity?.label ?? featureId,
          attempt,
          settleElapsedMs,
          frameStartMs,
          ownedMs,
          focusIdentityMs,
          geometryMs,
          focusClearMs,
          captureMs,
          convertMs,
          finalizeMs: mark(),
          totalMs: Math.round(performance.now() - phaseStart),
        },
      },
    }
  }
  const capture = async (checkpoint: Parameters<ProbeCapture>[0], origin: NamedTextOrigin | OriginResolver) => {
    const acquired = await acquire(checkpoint.featureId, undefined, checkpoint)
    return finishCapture({ directory, onRetained, checkpoint, ...acquired, origin })
  }
  const captureRaw = async (checkpoint: Parameters<ProbeCapture>[0], deadline?: number) => {
    // #33204 (@cto 14ecc7a0 item B): a locate-only read (no cells, no pixelGeometry) is served by this route,
    // and the write is the adapter's here too - both entry points share acquire(), so `duringSettle` is
    // written once at the start of the settle that precedes this frame and recorded on the same acquisition
    // trace. Refusing it here blocked the very arm the field exists for: the 2026-11-29T00:06Z AC3 run
    // graded probe-invalid because its held read carries a locate and no calibration.
    const acquired = await acquire(checkpoint.featureId, deadline, checkpoint)
    const decoded = acquired.decoded
    const result = await finishCapture({
      directory,
      onRetained,
      checkpoint: { ...checkpoint, cells: undefined, controlCells: undefined, pixelGeometry: undefined },
      ...acquired,
      origin: () => {
        throw new Error("Linux calibration raw capture cannot map cells before a named origin")
      },
    })
    return { decoded, result }
  }
  /**
   * Timed series capture on Linux Xvfb (Piece 43 Step 2, matching Piece 35 Step A): one full ownership/geometry/helper
   * check before the series, N rapid `xwd` shots with `beforeShot` writes and zero 150 ms settle or inline conversion,
   * one full check after the series (any change throws and discards the whole series), then convert and finishCapture.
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
    if (requests.length === 0) return []
    const featureId = requests[0]!.checkpoint.featureId
    for (const { checkpoint } of requests) {
      if (checkpoint.duringSettle !== undefined) {
        throw new Error(`${checkpoint.label}: duringSettle is not allowed on a timed Linux series capture`)
      }
      if (checkpoint.settleMs !== undefined) {
        throw new Error(`${checkpoint.label}: settleMs is not allowed on a timed Linux series capture`)
      }
    }
    const expectedGeometry = declaredGeometry
    const expectedFeatureId = declaredByFeatureId
    if (expectedGeometry !== startupGeometry && featureId !== expectedFeatureId) {
      throw new Error(
        `Capture window ${windowId} left resized by ${String(expectedFeatureId)} (${describeWindowGeometry(expectedGeometry)}, startup ${describeWindowGeometry(startupGeometry)}) during ${featureId}`,
      )
    }
    const preStart = performance.now()
    await assertOwned()
    await assertFocusHelperIdentity()
    const before = (await command("xdotool", ["getwindowgeometry", "--shell", windowId])).toString()
    if (before !== expectedGeometry) throw geometryChangedError(windowId, featureId, expectedGeometry, before)
    await assertFocusHelperClear(before)
    const observedWindow = windowPixels(before)
    if (observedWindow.width > screen.width || observedWindow.height > screen.height) {
      throw new Error(
        `window ${observedWindow.width}x${observedWindow.height} exceeds the ${screen.width}x${screen.height} screen`,
      )
    }
    const preCheckMs = Math.round(performance.now() - preStart)
    const shots: Array<{
      checkpoint: Parameters<ProbeCapture>[0]
      bytes: Buffer
      captureStartedAt: number
      capturedAt: number
      imageMs: number
    }> = []
    const seriesStart = performance.now()
    for (const { offsetMs, checkpoint, beforeShot } of requests) {
      const waitMs = Math.round(seriesStart + offsetMs - performance.now())
      if (waitMs > 0) await new Promise<void>((resolve) => setTimeout(resolve, waitMs))
      beforeShot?.()
      const captureStartedAt = Date.now()
      const imageStart = performance.now()
      const bytes = await command("xwd", ["-id", windowId, "-nobdrs", "-silent"])
      const imageMs = Math.round(performance.now() - imageStart)
      const capturedAt = Date.now()
      shots.push({ checkpoint, bytes, captureStartedAt, capturedAt, imageMs })
    }
    const postStart = performance.now()
    await assertOwned()
    await assertFocusHelperIdentity()
    const after = (await command("xdotool", ["getwindowgeometry", "--shell", windowId])).toString()
    if (after !== before) throw geometryChangedError(windowId, featureId, before, after)
    await assertFocusHelperClear(after)
    if (declaredGeometry !== expectedGeometry) {
      throw geometryChangedError(windowId, featureId, expectedGeometry, declaredGeometry)
    }
    const postCheckMs = Math.round(performance.now() - postStart)
    if (verifyEndOrigin) await verifyEndOrigin()
    const results: Awaited<ReturnType<ProbeCapture>>[] = []
    for (const shot of shots) {
      const convertStart = performance.now()
      const { png, frame: decoded } = await convertCapture({
        bytes: shot.bytes,
        format: "xwd",
        extent: observedWindow,
        retain: "normalized",
        scratchDirectory: directory,
        featureId: shot.checkpoint.featureId,
      })
      const convertMs = Math.round(performance.now() - convertStart)
      const source = {
        bytes: shot.bytes,
        format: "xwd" as const,
        width: observedWindow.width,
        height: observedWindow.height,
        captureStartedAt: shot.captureStartedAt,
        capturedAt: shot.capturedAt,
      }
      const trace = {
        featureId: shot.checkpoint.featureId,
        collectorPid: process.pid,
        kittyPid,
        executable,
        windowId,
        geometry: before,
        converter,
        series: true,
        preCheckMs,
        imageMs: shot.imageMs,
        postCheckMs,
        convertMs,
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
  // #34632: the owned X window, so the held-view reader crops the same window the pixel route captures. A
  // private field: the capture's callers on this arm already resolve the same id through linux-input.
  return {
    capture,
    captureRaw,
    captureSeries,
    declareWindowSize,
    windowId: ownedWindowId,
    settleMs: LINUX_CAPTURE_SETTLE_MS,
    /** #33204: this adapter is the one writer of a request's duringSettle bytes, inside its own settle. */
    writesDuringSettle: true,
  }
}
