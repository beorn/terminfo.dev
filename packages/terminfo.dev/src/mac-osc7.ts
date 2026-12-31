/**
 * Hosted macOS OSC 7 working-directory verification for Terminal.app (`AXDocument`) and iTerm2
 * (authenticated protobuf session `path` variable) (#34529 Piece 21 c).
 *
 * Design invariants (@cpo/term 3cf78ab6):
 * - The test process NEVER enters (`chdir`) the created folders; its own folder is recorded only as
 *   `programFolderUnchanged: "yes" | "no"`, never as a path.
 * - Order: before -> OSC 7654 with folder A (must change nothing) -> OSC 7 with folder A -> OSC 7 with folder B.
 *   Each of the four phases is read TWICE, 1 second apart, so an app that overwrites OSC 7 from the running
 *   process's cwd between reads stays open instead of misgrading.
 * - The wire address carries the exact machine hostname (`os.hostname()`); every recorded string replaces it
 *   with `"<host>"`, replaces run-owned folders with `"/run-owned/<basename>"`, and hashes any other path.
 * - Restore sends the old value back through the private writer; if there was none (`null`), it leaves the
 *   window alone and deletes only the two run-owned folders created for this run.
 */
import { createHash, randomUUID } from "node:crypto"
import { mkdirSync, realpathSync, rmdirSync } from "node:fs"
import { hostname as osHostname } from "node:os"
import { basename, join } from "node:path"
import { pathToFileURL } from "node:url"
import type { AppSemanticReading } from "@terminfo/probe-defs"
import type { ITermOsc7Session } from "./iterm2-protocol.ts"
import { untilAppSemanticRead } from "./app-semantic-state.ts"

const DEFAULT_READ_DELAY_MS = 1_000
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

export type MacOsc7Surface = "terminal-app-axdocument" | "iterm2-session-path"

export interface MacOsc7RouteControl {
  readonly kind: string
  readonly verified: boolean
  readonly detail?: string
}

export interface MacOsc7Sample {
  /** Decoded POSIX path, or null when the surface holds no document/directory yet. */
  readonly path: string | null
  /** Raw `file://...` URI if the surface returns a URI (Terminal.app AXDocument), kept private for restore. */
  readonly rawUri?: string | null
  /** Same-run route control observed on the exact same read route. */
  readonly routeControl: MacOsc7RouteControl
}

export interface MacOsc7Options {
  readonly surface: MacOsc7Surface
  readonly runId: string
  /** Parent directory where the two fresh empty run-owned folders are created and later removed. */
  readonly folderParent: string
  /** Private TTY writer: real hostname and runner temp paths bypass rawReplies.writes. */
  readonly privateWrite: (text: string) => void | Promise<void>
  /** Reads the owned window's/session's current folder once. */
  readonly readOnce: (phase: string) => Promise<MacOsc7Sample>
  readonly hostname?: () => string
  readonly processCwd?: () => string
  readonly readDelayMs?: number
  readonly sleepMs?: (ms: number) => Promise<void>
}

export function normalizeMacOsc7Path(value: string | null, stripTrailingSlash: boolean): string | null {
  if (value === null || value === "") return null
  const decoded = value.startsWith("file:") ? decodeURIComponent(new URL(value).pathname) : value
  if (stripTrailingSlash && decoded.length > 1 && decoded.endsWith("/")) return decoded.slice(0, -1)
  return decoded
}

function hashPrivatePath(value: string): string {
  return `private-sha256:${createHash("sha256").update(value).digest("hex").slice(0, 16)}`
}

export async function readMacOsc7(options: MacOsc7Options): Promise<AppSemanticReading> {
  const {
    surface,
    runId,
    folderParent,
    privateWrite,
    readOnce,
    hostname = osHostname,
    processCwd = () => process.cwd(),
    readDelayMs = DEFAULT_READ_DELAY_MS,
    sleepMs = sleep,
  } = options

  const machineHost = hostname().trim()
  if (!machineHost || /[\x00-\x20\x7f/\\@:?#]/.test(machineHost)) {
    return {
      status: "invalid",
      reader: "mac-osc7",
      reason: "Machine hostname cannot be encoded cleanly in an OSC 7 file URI",
    }
  }

  const nonce = randomUUID().slice(0, 8)
  const cwdBefore = processCwd()
  const made: string[] = []
  const makeFolder = (tag: "A" | "B"): string => {
    const dir = join(folderParent, `osc7-${tag}-${nonce}`)
    mkdirSync(dir)
    made.push(dir)
    const real = realpathSync(dir)
    if (!/^\/[A-Za-z0-9._/-]*$/.test(real)) {
      throw new Error(`Run-owned OSC 7 folder cannot be encoded literally in a file URI: ${basename(real)}`)
    }
    return real
  }

  const stripTrailingSlash = surface === "terminal-app-axdocument"
  const sanitizePrivate = (text: string): string =>
    text.split(machineHost).join("<host>").split(folderParent).join("<run-temp>")

  let folderA = ""
  let folderB = ""
  let labelA = ""
  let labelB = ""
  let initialRawPath: string | null = null
  let initialRawUri: string | null = null
  let attemptedMutation = false
  const phases: Record<string, unknown>[] = []
  const restoration: { attempted: boolean; equal: boolean | null; note?: string } = {
    attempted: false,
    equal: null,
  }

  const publicValue = (rawPath: string | null): string | null => {
    if (rawPath === null) return null
    if (rawPath === folderA) return labelA
    if (rawPath === folderB) return labelB
    return hashPrivatePath(rawPath)
  }

  const detail: Record<string, unknown> = {
    reader: "mac-osc7",
    surface,
    runId,
    nonce,
    hostPlaceholder: "<host>",
    phases,
    restoration,
  }

  let reading: AppSemanticReading
  try {
    folderA = makeFolder("A")
    folderB = makeFolder("B")
    labelA = `/run-owned/${basename(folderA)}`
    labelB = `/run-owned/${basename(folderB)}`
    if (folderA === folderB || folderA === cwdBefore || folderB === cwdBefore) {
      throw new Error("Run-owned OSC 7 folders must differ from each other and from the test program's folder")
    }

    const uriA = `file://${machineHost}${pathToFileURL(folderA).pathname}`
    const uriB = `file://${machineHost}${pathToFileURL(folderB).pathname}`
    let routeControl: MacOsc7RouteControl = { kind: surface, verified: true }

    const observeTwice = async (phase: string, sentLabel?: string): Promise<{
      readonly raw: readonly [string | null, string | null]
      readonly shown: readonly [string | null, string | null]
      readonly firstSample: MacOsc7Sample
    }> => {
      const first = await readOnce(`${phase}-1`)
      if (readDelayMs > 0) await sleepMs(readDelayMs)
      const second = await readOnce(`${phase}-2`)
      const firstPath = normalizeMacOsc7Path(first.path, stripTrailingSlash)
      const secondPath = normalizeMacOsc7Path(second.path, stripTrailingSlash)
      const verified = routeControl.verified && first.routeControl.verified && second.routeControl.verified
      routeControl = {
        kind: second.routeControl.kind || first.routeControl.kind,
        verified,
        ...(second.routeControl.detail
          ? { detail: sanitizePrivate(second.routeControl.detail) }
          : first.routeControl.detail
            ? { detail: sanitizePrivate(first.routeControl.detail) }
            : {}),
      }
      const shown: readonly [string | null, string | null] = [publicValue(firstPath), publicValue(secondPath)]
      phases.push({
        phase,
        ...(sentLabel ? { sent: sentLabel } : {}),
        reads: shown,
        delayMs: readDelayMs,
        routeControlVerified: first.routeControl.verified && second.routeControl.verified,
      })
      return { raw: [firstPath, secondPath], shown, firstSample: first }
    }

    // 1. Before
    const before = await observeTwice("before")
    initialRawPath = before.raw[0]
    initialRawUri = before.firstSample.rawUri ?? null

    // 2. Made-up OSC 7654 with folder A (must change nothing)
    await privateWrite(`\x1b]7654;${uriA}\x07`)
    const unknown = await observeTwice("unknown-osc7654", `OSC 7654;file://<host>${labelA}`)

    // 3. OSC 7 with folder A
    attemptedMutation = true
    await privateWrite(`\x1b]7;${uriA}\x07`)
    const targetA = await observeTwice("osc7-A", `OSC 7;file://<host>${labelA}`)

    // 4. OSC 7 with folder B
    await privateWrite(`\x1b]7;${uriB}\x07`)
    const targetB = await observeTwice("osc7-B", `OSC 7;file://<host>${labelB}`)

    const programFolderUnchanged: "yes" | "no" = processCwd() === cwdBefore ? "yes" : "no"
    detail.programFolderUnchanged = programFolderUnchanged

    reading = {
      status: "measured",
      reader: "mac-osc7",
      runId,
      surface,
      programFolderUnchanged,
      expectedA: labelA,
      expectedB: labelB,
      before: before.shown,
      unknown: unknown.shown,
      targetA: targetA.shown,
      targetB: targetB.shown,
      routeControl,
      detail,
    }
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error)
    reading = {
      status: "invalid",
      reader: "mac-osc7",
      reason: `OSC 7 ${surface} read failed: ${sanitizePrivate(msg)}`,
      detail,
    }
  }

  // Restore: send the old value back if there was one; if there was none, leave it alone.
  let restoreFailure: string | undefined
  if (attemptedMutation) {
    if (initialRawPath !== null || initialRawUri !== null) {
      restoration.attempted = true
      try {
        // eslint-disable-next-line no-control-regex -- raw OSC restoration data must contain no terminal controls
        const unsafe = (s: string) => /[\x00-\x1f\x7f]/u.test(s)
        const restoreUri =
          initialRawUri !== null
            ? initialRawUri
            : `file://${machineHost}${pathToFileURL(initialRawPath as string).pathname}`
        if (unsafe(restoreUri)) {
          throw new Error("initial working directory cannot be safely encoded for restoration")
        }
        await privateWrite(`\x1b]7;${restoreUri}\x07`)
        const afterRestore = await readOnce("restore")
        const restoredPath = normalizeMacOsc7Path(afterRestore.path, stripTrailingSlash)
        restoration.equal = restoredPath === initialRawPath
        if (!restoration.equal) {
          restoreFailure = "the initial working directory did not read back after restoration"
        }
      } catch (error) {
        restoration.equal = false
        restoreFailure = `restoring the initial working directory failed: ${sanitizePrivate(error instanceof Error ? error.message : String(error))}`
      }
    } else {
      restoration.attempted = false
      restoration.equal = null
      restoration.note = "no initial working directory; left unset and removed run-owned folders only"
    }
  }

  // Always delete ONLY the folders created for this run, after restoration has completed.
  const cleanupErrors: string[] = []
  for (const dir of [...made].reverse()) {
    try {
      rmdirSync(dir)
    } catch (error) {
      cleanupErrors.push(`could not remove run-owned folder ${basename(dir)}: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  const tailIssues = [restoreFailure, ...cleanupErrors].filter((s): s is string => Boolean(s))
  if (tailIssues.length > 0) {
    const tail = tailIssues.join("; ")
    const primary = reading.status === "measured" ? undefined : reading.reason
    return {
      status: "invalid",
      reader: "mac-osc7",
      reason: primary === undefined ? `OSC 7 was read, but ${tail}` : `${primary}; then ${tail}`,
      detail,
    }
  }
  return reading
}

/**
 * Hosted iTerm2 3.7.10 OSC 7 reader backed by `variable(session, "path")` over the authenticated
 * protobuf API, fenced by `user.terminfo_fence` and controlled by `user.terminfo_osc7_ctrl` (#34529 21 c).
 */
export async function readITermOsc7(input: {
  readonly runId: string
  readonly folderParent: string
  readonly privateWrite: (text: string) => void | Promise<void>
  readonly withSession: (work: (session: ITermOsc7Session) => Promise<AppSemanticReading>) => Promise<AppSemanticReading>
  readonly hostname?: () => string
  readonly processCwd?: () => string
  readonly readDelayMs?: number
  readonly sleepMs?: (ms: number) => Promise<void>
}): Promise<AppSemanticReading> {
  return input.withSession(async (session) => {
    const nonce = randomUUID().slice(0, 8)
    const ctrlValue = `osc7-ctrl-${nonce}`
    let serial = 0
    let ctrlVerified = false

    const setAndWaitFence = async (phase: string): Promise<void> => {
      const fence = `osc7-${nonce}-${serial++}`
      const b64 = Buffer.from(fence).toString("base64")
      await input.privateWrite(`\x1b]1337;SetUserVar=terminfo_fence=${b64}\x07`)
      await untilAppSemanticRead(
        async () => String(await session.readUserVariable("terminfo_fence")),
        (val) => val === fence,
        `iTerm2 OSC 7 ${phase} fence`,
        [],
      )
    }

    // Prove the same protobuf variable-read route works in this run using our own user variable.
    // Waiting on the fence written immediately after it guarantees FIFO ordering without a 5 s stall if ignored.
    const ctrlB64 = Buffer.from(ctrlValue).toString("base64")
    await input.privateWrite(`\x1b]1337;SetUserVar=terminfo_osc7_ctrl=${ctrlB64}\x07`)
    await setAndWaitFence("control")
    try {
      ctrlVerified = String(await session.readUserVariable("terminfo_osc7_ctrl")) === ctrlValue
    } catch {
      ctrlVerified = false
    }

    return readMacOsc7({
      surface: "iterm2-session-path",
      runId: input.runId,
      folderParent: input.folderParent,
      privateWrite: input.privateWrite,
      hostname: input.hostname,
      processCwd: input.processCwd,
      readDelayMs: input.readDelayMs,
      sleepMs: input.sleepMs,
      readOnce: async (phase) => {
        await setAndWaitFence(phase)
        const currentPath = await session.readPath()
        return {
          path: currentPath,
          routeControl: {
            kind: "iterm2-user-variable",
            verified: ctrlVerified,
            detail: ctrlVerified
              ? "user.terminfo_osc7_ctrl echoed via GetVariable on this session"
              : "user.terminfo_osc7_ctrl did not echo via GetVariable",
          },
        }
      },
    })
  })
}
