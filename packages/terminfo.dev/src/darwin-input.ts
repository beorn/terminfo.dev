import { execFile, execFileSync, spawn } from "node:child_process"
import { createHash, randomUUID } from "node:crypto"
import {
  chmodSync,
  closeSync,
  constants,
  copyFileSync,
  existsSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  unlinkSync,
} from "node:fs"
import { basename, dirname, isAbsolute, join, resolve } from "node:path"
import { homedir, tmpdir } from "node:os"

import type { InputFixture, ViewportScroll, ViewportStep } from "@terminfo/probe-defs"
import { isRestoreRefused, POINTER_NOT_QUALIFIED, restoreRefused } from "@terminfo/probe-defs"
import { command } from "./capture-core.ts"
import type { MacLinkAppId, MacLinkClickDriver, MacLinkDialogCheck } from "./mac-links.ts"
import type { CmuxSelectionDriver } from "./ghostty-shell-marks.ts"
import {
  createInjectedInput,
  DEFAULT_AIM,
  type InputButton,
  type InputMechanism,
  type OwnedFrame,
  type PointerAim,
  type PointerGrid,
  type PointerTerminal,
  proveAltScreenShift,
  proveDrag,
  proveMove,
  provePointer,
  queryGridSize,
} from "./input-fixture.ts"
import { currentTTYTraceMark } from "./tty.ts"

/** The compiled helper the macOS job builds from native/darwin-input/main.swift; never a committed binary. */
export const DARWIN_INPUT_HELPER_ENV = "TERMINFO_DARWIN_INPUT_HELPER"
export const DARWIN_INPUT_SIGNING_IDENTITY_ENV = "TERMINFO_DARWIN_INPUT_SIGNING_IDENTITY"
const DARWIN_INPUT_IDENTIFIER = "dev.terminfo.owned-input-helper"
const DARWIN_INPUT_SIGNING_KEYCHAIN = join(homedir(), "Library", "Keychains", "terminfo-helper.keychain-db")

interface OwnedHelperPublication {
  directory: string
  /** Approved certificate SHA-1 fingerprint, not an ambiguous keychain display name. Never a private key. */
  identity: string | undefined
  report?: (evidence: Record<string, unknown>) => void
}

/** Point-in-time prerequisite only: signing still has to prove access to the private key. */
function requireSigningKeychain(helper: string): { keychain: string; rawStatus: number; unlocked: boolean } {
  const keychain = DARWIN_INPUT_SIGNING_KEYCHAIN
  let observed: { keychain: string; rawStatus: number; unlocked: boolean }
  try {
    const stat = lstatSync(keychain)
    if (
      !isAbsolute(keychain) ||
      resolve(keychain) !== keychain ||
      realpathSync(keychain) !== keychain ||
      !stat.isFile() ||
      stat.isSymbolicLink() ||
      stat.uid !== process.getuid?.() ||
      (stat.mode & 0o022) !== 0
    ) {
      throw new Error("required dedicated keychain is not this user's canonical controlled regular file")
    }
    const payload = JSON.parse(
      String(
        execFileSync(helper, ["signing-keychain-status", keychain], {
          timeout: 10_000,
          maxBuffer: 65_536,
          stdio: ["ignore", "pipe", "pipe"],
        }),
      ),
    ) as Record<string, unknown> | null
    const rawStatus = payload?.rawStatus
    if (
      !payload ||
      Array.isArray(payload) ||
      payload.operation !== "signing-keychain-status" ||
      payload.keychain !== keychain ||
      payload.openStatus !== 0 ||
      payload.statusResult !== 0 ||
      typeof rawStatus !== "number" ||
      !Number.isInteger(rawStatus) ||
      rawStatus < 0 ||
      rawStatus > 0xffff_ffff ||
      typeof payload.unlocked !== "boolean" ||
      payload.unlocked !== ((rawStatus & 1) !== 0)
    ) {
      throw new Error("status command returned unavailable, malformed, or inconsistent Security status")
    }
    observed = { keychain, rawStatus, unlocked: payload.unlocked }
  } catch (error) {
    throw new Error(
      `${keychain}: signing prerequisite UNKNOWN: ${String(error)}; the credential custodian must restore readable keychain status before another build`,
    )
  }
  if (!observed.unlocked) {
    throw new Error(
      `${keychain}: signing prerequisite LOCKED (rawStatus=${observed.rawStatus}); the credential custodian must unlock it before another build`,
    )
  }
  return observed
}

function helperHash(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex")
}

function requireHelperDestination(directory: string): number {
  const uid = process.getuid?.()
  if (uid === undefined || !isAbsolute(directory) || resolve(directory) !== directory) {
    throw new Error("macOS input helper publication requires this user's absolute directory")
  }
  let ancestor = directory
  while (!existsSync(ancestor)) ancestor = dirname(ancestor)
  if (realpathSync(ancestor) !== ancestor) throw new Error("macOS input helper publication directory follows a symlink")
  const parent = lstatSync(ancestor)
  if (parent.uid !== uid || (parent.mode & 0o022) !== 0) {
    throw new Error("macOS input helper publication parent is not controlled by this user")
  }
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  const controlled = (path: string, directoryExpected: boolean) => {
    const stat = lstatSync(path, { throwIfNoEntry: false })
    if (
      stat &&
      (stat.isSymbolicLink() ||
        (directoryExpected ? !stat.isDirectory() : !stat.isFile()) ||
        stat.uid !== uid ||
        (stat.mode & 0o022) !== 0)
    ) {
      throw new Error(
        `macOS input helper publication requires a user-controlled ${directoryExpected ? "directory" : "regular file"}: ${path}`,
      )
    }
  }
  controlled(directory, true)
  controlled(join(directory, "darwin-input-helper"), false)
  return uid
}

/** Parent retains the inherited open-file-description lock after lockf exits; close releases it, even on process death. */
function helperPublicationLease(directory: string): () => void {
  const uid = requireHelperDestination(directory)
  const fd = openSync(
    join(directory, ".publication.lock"),
    constants.O_RDWR | constants.O_CREAT | constants.O_NOFOLLOW,
    0o600,
  )
  try {
    const stat = fstatSync(fd)
    if (!stat.isFile() || stat.uid !== uid || (stat.mode & 0o022) !== 0) {
      throw new Error("macOS input helper publication lock is not this user's controlled regular file")
    }
    try {
      execFileSync("/usr/bin/lockf", ["-t", "0", "3"], { stdio: ["ignore", "pipe", "pipe", fd], timeout: 5_000 })
    } catch (error) {
      if ((error as { status?: number }).status === 75) {
        throw new Error("macOS input helper publication is in use by another collector")
      }
      throw error
    }
  } catch (error) {
    closeSync(fd)
    throw error
  }
  let held = true
  return () => {
    if (held) {
      held = false
      closeSync(fd)
    }
  }
}

/**
 * Extract the compiler's first diagnostic error line from build output so fatal hosted-Mac helper
 * build failures report the exact failure reason (#34529 Piece 17c).
 */
export function firstCompilerErrorLine(detail: string): string {
  const lines = detail
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
  return (
    lines.find((line) => /(?:^|:\s*)error:\s/i.test(line)) ??
    lines.find((line) => /\berror:/i.test(line)) ??
    lines[0] ??
    "unknown error"
  )
}

/**
 * Thrown when `buildDarwinInputHelper` fails to compile, sign, or stage the macOS input helper.
 * On a GitHub-hosted Mac (`isHostedGitHubDarwin`), this ends the run immediately with non-zero
 * exit status and `firstErrorLine`; on a kept Mac it remains a per-row input refusal (#34529 Piece 17c).
 */
export class DarwinInputHelperBuildError extends Error {
  readonly firstErrorLine: string
  constructor(message: string, firstErrorLine: string, options?: { cause?: unknown }) {
    super(message, options)
    this.name = "DarwinInputHelperBuildError"
    this.firstErrorLine = firstErrorLine
  }
}

/**
 * Compile the helper with the host's own swiftc, for an owned Mac that has no job step to build it
 * (33587), retaining a fresh run artifact. The owned route publishes a verified signed copy at its
 * fixed path under a collector-lifetime lease (35130); hosted input keeps the run path.
 */
export function buildDarwinInputHelper(
  source: string,
  outputDirectory: string,
  owned?: OwnedHelperPublication,
): { path: string; dispose(): void } {
  const helper = join(outputDirectory, "darwin-input-helper")
  let release = () => {}
  let replacement: string | undefined
  let step = "configuration"
  try {
    const identity = owned?.identity?.trim().toLowerCase()
    if (owned) {
      if (!identity || !/^[a-f0-9]{40}$/.test(identity)) {
        throw new Error(
          `owned macOS input requires ${DARWIN_INPUT_SIGNING_IDENTITY_ENV} to name the approved certificate fingerprint`,
        )
      }
      step = "publication ownership"
      release = helperPublicationLease(owned.directory)
    }
    mkdirSync(outputDirectory)
    const sourceHash = owned ? helperHash(source) : undefined
    const argv = ["-O", "-o", helper, source]
    step = "compilation"
    execFileSync("/usr/bin/swiftc", argv, {
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 300_000,
    })
    if (!owned || !identity) return { path: helper, dispose: release }
    step = "compiler identity"
    const compilerVersion = String(
      execFileSync("/usr/bin/swiftc", ["--version"], { timeout: 10_000, stdio: ["ignore", "pipe", "pipe"] }),
    ).trim()
    if (!compilerVersion) throw new Error("macOS input helper compiler returned no version")
    const expectedRequirement = `identifier "${DARWIN_INPUT_IDENTIFIER}" and certificate leaf = H"${identity}"`
    step = "signing keychain prerequisite"
    const signingKeychain = requireSigningKeychain(helper)
    step = "signing"
    execFileSync(
      "/usr/bin/codesign",
      [
        "--sign",
        identity,
        "--identifier",
        DARWIN_INPUT_IDENTIFIER,
        "--timestamp=none",
        "--requirements",
        `=designated => ${expectedRequirement}`,
        helper,
      ],
      { timeout: 30_000, stdio: ["ignore", "pipe", "pipe"] },
    )
    step = "signature verification"
    execFileSync(
      "/usr/bin/codesign",
      ["--verify", "--strict", "--test-requirement", `=${expectedRequirement}`, helper],
      { timeout: 10_000, stdio: ["ignore", "pipe", "pipe"] },
    )
    step = "designated requirement inspection"
    const requirementOutput = String(
      execFileSync("/usr/bin/codesign", ["--display", "--requirements", "-", helper], {
        timeout: 10_000,
        stdio: ["ignore", "pipe", "pipe"],
      }),
    )
    const actualRequirement = requirementOutput.match(/(?:#\s*)?designated\s*=>\s*(.+)/)?.[1]?.trim()
    if (!actualRequirement) throw new Error("macOS input helper has no readable designated requirement")
    if (sourceHash !== helperHash(source)) {
      throw new Error("macOS input helper staged source changed during compilation")
    }
    step = "publication"
    const binaryHash = helperHash(helper)
    const executedPath = join(owned.directory, "darwin-input-helper")
    replacement = join(owned.directory, `.darwin-input-helper-${randomUUID()}`)
    copyFileSync(helper, replacement, constants.COPYFILE_EXCL)
    chmodSync(replacement, 0o700)
    if (helperHash(replacement) !== binaryHash) {
      throw new Error("macOS input helper publication copy differs from the signed run artifact")
    }
    renameSync(replacement, executedPath)
    replacement = undefined
    if (helperHash(executedPath) !== binaryHash) {
      throw new Error("macOS input helper installed bytes differ from the signed run artifact")
    }
    owned.report?.({
      sourceHash,
      compiler: "/usr/bin/swiftc",
      compilerArgv: argv,
      compilerVersion,
      binaryHash,
      identity,
      expectedRequirement,
      actualRequirement,
      signingKeychain,
      executedPath,
      installedBytesEqual: true,
    })
    return { path: executedPath, dispose: release }
  } catch (error) {
    release()
    const stderr = (error as { stderr?: Buffer | string }).stderr
    const detail = stderr && String(stderr).trim() ? String(stderr).trim() : String(error)
    const portableSource =
      source.match(/(?:vendor\/terminfo\.dev\/|native\/darwin-input\/).+$/)?.[0] ?? basename(source)
    const portableDetail = detail.replace(
      /(?<![\w.~-])\/(?:hh(?=[/"'\s\\]|$)|(?:Users|home)\/(?!runner(?=[/"'\s\\]|$))[^/"'\s\\]+(?=[/"'\s\\]|$))/g,
      "~",
    )
    const firstError = firstCompilerErrorLine(portableDetail)
    throw new DarwinInputHelperBuildError(
      `macOS input helper build failed during ${step} for ${portableSource}: ${portableDetail}`,
      firstError,
      { cause: error },
    )
  } finally {
    if (replacement !== undefined && existsSync(replacement)) unlinkSync(replacement)
  }
}

/**
 * The helper an owned host runs: always the one built here from the staged source, because the
 * Swift helper's pid and key-window proof is the safety guarantee and a preset binary would skip it
 * unseen (33587 review P2-1). A set but empty variable names a run with no helper.
 */
export function ownedHostHelperPath(preset: string | undefined, build: () => string): string | undefined {
  if (preset === undefined) return build()
  if (preset === "") return undefined
  throw new Error(
    `macOS input on an owned host builds its helper from the staged source; ${DARWIN_INPUT_HELPER_ENV}=` +
      `${JSON.stringify(preset)} is refused, because a preset binary would skip the helper's pid and key-window proof`,
  )
}

/** The keysym the install self-test posts before any probe may use the adapter (#33574 C3). */
export const DARWIN_INPUT_SELF_TEST_KEYSYM = "z"

/**
 * The second route, for the diagnostic run: a virtual keycode with NO unicode payload. The plain
 * keysym sends the character's own keycode WITH a unicode payload, so a null first probe and an
 * echoing second one name the defect as the unicode payload rather than delivery.
 *
 * It posts a DIFFERENT key on purpose. The reader arms before each injection and a late echo of the
 * first probe can arrive inside the second probe's window; with the same key that echo would be read
 * as proof the keycode route delivers. kVK_ANSI_X is code 7, so the second probe waits for "x" and a
 * "z" arriving late can never be counted as its echo.
 */
export const DARWIN_INPUT_SELF_TEST_KEYCODE_KEYSYM = "code:7"

/** What the second probe's key echoes; distinct from the first probe's, so the routes stay separable. */
export const DARWIN_INPUT_SELF_TEST_KEYCODE_ECHO = "x"

export interface DarwinWindowFrame extends OwnedFrame {
  readonly id: number
}

/** The window a run launched, from its own launch receipt: the window to target and the tty inside it. */
export interface DarwinLaunchTarget {
  readonly windowId: number
  readonly windowTty?: string
}

export interface DarwinInputOptions {
  /** The measured app PID: every event is posted to this process. */
  readonly appPid: number
  /** The app's name, for a refusal a reader can act on. */
  readonly appName: string
  /** The helper the job compiled; absent names the missing binary rather than guessing a path. */
  readonly helperPath: string | undefined
  /**
   * The window the run's own launch receipt recorded, and the tty inside it. When present the
   * adapter targets THAT window and refuses when it is not the app's front window, instead of
   * guessing the app's largest window (#33574; run 43106790420 named window 33 on /dev/ttys001
   * while another Terminal window was open).
   */
  readonly windowId?: number
  readonly windowTty?: string | undefined
  /**
   * Post one key through the fresh adapter and return what the app's own TTY echoed, or null when
   * nothing came back. The install refuses BY NAME when this is null, so no probe reads a row that
   * the runner never delivered (#33574 C3).
   */
  readonly selfTest: (inject: () => Promise<void>, read?: "raw" | "cooked") => Promise<string | null>
  /** Records the route and self-test outcome on the run; never silent. */
  readonly report?: (fact: string) => void
  /**
   * Each line the helper prints (the key-window proof and route of every key post), for the
   * collector's log: the measured terminal's stdout never reaches the artifact, so "target window
   * key" was only inferred on the hosted runner (@cto 4b973fcf, 60e39dfc f).
   */
  readonly log?: (line: string) => void
  /**
   * An owned host (codimac, 33587): someone else's apps share its console, so only keys are posted,
   * to the app's pid; mouse and wheel refuse by name, and until the self-test proves delivery to the
   * run's own TTY only the two fixed self-test keys may be posted (@cto 60e39dfc a, c, d).
   */
  readonly ownedHost?: boolean
  /**
   * A hosted app whose window its own capture install selected (34313, @cto cf1ffd6d): keys only,
   * posted to that window id under the helper's per-post key-window proof, with NO tab tty, because the
   * helper's selected-tab query is Terminal.app's. Every pointer verb refuses by name, and, as on an
   * owned host, only the fixed self-test keys may be posted until one echoes on the run's own TTY.
   */
  readonly keysOnly?: boolean
  /**
   * Only for a GitHub-hosted run on the keys-only route: receives the one way to open the pointer verbs, which runs
   * `provePointer` once the run has measured its text grid. Until it succeeds, and without this option at all, every
   * pointer verb refuses by name.
   */
  readonly pointer?: (prove: (terminal: PointerTerminal, grid: PointerGrid) => Promise<string>) => void
  /** Told the size the window really has after each resize of the run's own, so its pictures expect that one. */
  readonly resized?: (size: { width: number; height: number }) => void
  /** Test seam: the platform operations, in place of the built helper. */
  readonly mechanism?: DarwinInputMechanism
  /**
   * The helper's `access` line (Accessibility, event posting and event listening, read separately);
   * production runs the built helper. Recorded on install and named in a delivery refusal, so a
   * missing posting or listening capability is never read as the terminal's behaviour (#30723).
   */
  readonly readAccess?: () => Promise<string>
}

/**
 * The helper's `access` line, checked: exactly the three readings, each true or false, so a reading the
 * helper did not print is refused by name instead of being recorded as absent (#30723).
 */
export function parseHelperAccess(line: string): string {
  const trimmed = line.trim()
  if (!/^accessibility=(?:true|false) post=(?:true|false) listen=(?:true|false)$/.test(trimmed)) {
    throw new Error(
      `the macOS input helper's access line is not "accessibility=<bool> post=<bool> listen=<bool>": ${JSON.stringify(trimmed)}`,
    )
  }
  return trimmed
}

function requireAppPid(appPid: number): void {
  if (!Number.isSafeInteger(appPid) || appPid < 2) {
    throw new Error(`macOS input requires the measured app PID; got ${String(appPid)}`)
  }
}

/**
 * The window the events must land in: the run's own launched window when the receipt named one,
 * otherwise the largest layer-0 on-screen window the app owns.
 */
export function selectDarwinInputWindow(rows: unknown, appPid: number, expectedWindowId?: number): DarwinWindowFrame {
  if (!Array.isArray(rows)) throw new Error("macOS input window census is not an array")
  const owned = rows
    .map((row: unknown) => {
      if (!row || typeof row !== "object" || Array.isArray(row)) {
        throw new Error("macOS input window census contains a non-object row")
      }
      const value = row as Record<string, unknown>
      const { id, x, y, width, height } = value
      for (const [name, field] of Object.entries({ id, x, y, width, height })) {
        if (typeof field !== "number" || !Number.isFinite(field)) {
          throw new Error(`macOS input window census row has no finite ${name}`)
        }
      }
      return { id: id as number, x: x as number, y: y as number, width: width as number, height: height as number }
    })
    .filter((frame) => frame.width >= 1 && frame.height >= 1)
    .sort((left, right) => right.width * right.height - left.width * left.height)
  if (expectedWindowId !== undefined) {
    const expected = owned.find((frame) => frame.id === expectedWindowId)
    if (!expected) {
      throw new Error(
        `macOS input targets the run's own window ${expectedWindowId}, which is not among the ` +
          `${owned.length} usable window(s) the app owns of the ${rows.length} listed for pid ${appPid}`,
      )
    }
    return expected
  }
  const selected = owned[0]
  if (!selected) {
    throw new Error(
      `macOS input has no on-screen window to target for pid ${appPid}; ` +
        `the app owns ${owned.length} usable window(s) of the ${rows.length} listed`,
    )
  }
  return selected
}

/**
 * On GitHub's Mac, macOS sometimes asks "Allow iTerm to find devices on local networks?" (3 of 11 runs), always at
 * 382,118 to 642,352 of the screen. The window's corner stands at 250,143, so the question covers 132 to 392 across
 * and down to 209 in the window. Nothing presses it, so in iTerm2 every point, the proof's second one too, lies below.
 */
const HOSTED_AIM: Readonly<Record<string, PointerAim>> = {
  iterm2: { click: { x: 400, y: 400 }, release: { x: 450, y: 400 }, far: { x: 141, y: 247 } },
}

/** The only keys an owned host may post before the self-test has proven delivery to the run's TTY. */
const SELF_TEST_KEYS: readonly string[] = [DARWIN_INPUT_SELF_TEST_KEYSYM, DARWIN_INPUT_SELF_TEST_KEYCODE_KEYSYM]

/**
 * The owned-host limit over any mechanism (@cto 60e39dfc c): a key is posted before delivery is proven
 * only when it is one of the fixed self-test keys, so nothing that could act elsewhere is typed first.
 *
 * Pointer verbs are NOT refused here any more. They were, for the right reason — a pointer event lands
 * by screen position, not by pid — and that reason is now answered where it belongs: the helper names
 * the pid and window, re-reads that window's frame in the same call as the post, refuses a point outside
 * it, and holds one lock across proof and post (@cto cbc34e67). A refusal here would have kept the
 * proven path and the unproven one in the same shape.
 */
export function ownedHostMechanism(mechanism: InputMechanism, delivered: () => boolean): InputMechanism {
  return {
    focus: () => mechanism.focus(),
    geometry: () => mechanism.geometry(),
    moveTo: (x, y, options) => mechanism.moveTo(x, y, options),
    click: (button) => mechanism.click(button),
    press: (button) => mechanism.press(button),
    release: (button) => mechanism.release(button),
    async key(keys: string) {
      if (!delivered() && !SELF_TEST_KEYS.includes(keys)) {
        throw new Error(
          `macOS key ${JSON.stringify(keys)} refused on an owned host: only the fixed self-test keys may be ` +
            "posted until one comes back through the run's own TTY (@cto 60e39dfc c)",
        )
      }
      await mechanism.key(keys)
    },
  }
}

const KEYS_ONLY = "this hosted install posts keys only (34313)"

/** A pointer post found another window on top. Nothing was posted, and the run stops there (@cto 3acd596a). */
export const POINTER_OVER_OTHER_WINDOW = "another window lies over the run's own window at the pointer"

/** The run's window could not be given its old size back, so what follows would be measured in another one. */
export const WINDOW_SIZE_LOST = "the run's own window did not get its old size back"

interface WindowSize {
  readonly width: number
  readonly height: number
}

/** cmux's own key for its side bar (its README, "Toggle sidebar"). GitHub's Mac screen is too narrow for both. */
const SIDE_BAR_KEY: Readonly<Record<string, string>> = { cmux: "cmd+b" }

/** What the built helper can do beyond a key, a click and a move, each in one call (@cto 1fefd874). */
export interface DarwinInputMechanism extends InputMechanism {
  /** Sets the run's own window's size; a terminal snaps to whole cells, so `after` is what it settled on. */
  resize?(width: number, height: number): Promise<{ before: WindowSize; after: WindowSize }>
  /** Brings a window of the helper's own to the front until `back`; `front` reads who is really in front. */
  away?(): Promise<{ readonly helper: string; front(): Promise<string>; back(): Promise<void> }>
}

/**
 * The keys-only limit over any mechanism (34313): a hosted app's window is proved only for keys, so a
 * pointer verb never reaches the mechanism, and keys keep the owned-host pre-delivery restriction.
 * `pointerRefusal` returns undefined once this run has proved a click (`provePointer`); clicks and the wheel
 * then pass; a move and a drag each wait for their own proof (`proveMove`, `proveDrag`). A press and a release in
 * two posts stay refused, because nothing holds them together: a drag is the mechanism's one post or none.
 */
export function keysOnlyMechanism(
  mechanism: InputMechanism,
  delivered: () => boolean,
  pointerRefusal: () => string | undefined = () => KEYS_ONLY,
): InputMechanism {
  const owned = ownedHostMechanism(mechanism, delivered)
  const refused = (verb: string, reason: string): Promise<never> =>
    Promise.reject(new Error(`macOS ${verb} refused: ${POINTER_NOT_QUALIFIED}; ${reason}`))
  const pointer = async <T>(verb: string, post: () => Promise<T>): Promise<T> => {
    const refusal = pointerRefusal()
    if (refusal !== undefined) return refused(verb, refusal)
    try {
      return await post()
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      if (!/hit-tests to window|names window/u.test(reason)) throw error
      throw new Error(`${POINTER_OVER_OTHER_WINDOW}: ${reason}`)
    }
  }
  const drag = (verb: string) => refused(verb, pointerRefusal() ?? "a drag needs its press and release in one post")
  const whole = mechanism.drag?.bind(mechanism)
  return {
    focus: () => mechanism.focus(),
    // Only pointer placement reads the frame, so the refusal lands before any window read.
    geometry: () => pointer("pointer placement", () => mechanism.geometry()),
    moveTo: (x, y, options) =>
      options.dragged ? drag("a drag") : pointer("pointer movement", () => mechanism.moveTo(x, y, options)),
    click: (button) => pointer("a click", () => mechanism.click(button)),
    press: () => drag("a button press"),
    release: () => drag("a button release"),
    key: (keys) => owned.key(keys),
    ...(whole && { drag: (from, to) => pointer("a drag", () => whole(from, to)) }),
  }
}

/**
 * One mechanism over the built Swift helper. Keys are posted to the app's pid only, after the helper
 * proves in the same call that the target window is the app's front and key window; mouse and wheel
 * use the HID event tap. The helper refuses when the Accessibility grant is missing, and this module
 * never writes TCC (@cto 2026-11-11, 33574 C1; 60e39dfc).
 */
function helperMechanism(
  helperPath: string,
  appPid: number,
  target: { windowId?: number; windowTty?: string; tabTty?: string; observe: () => boolean },
  log?: (line: string) => void,
  observed?: (fact: string) => void,
): DarwinInputMechanism {
  const run = async (...args: string[]): Promise<string> => {
    const printed = (await command(helperPath, args)).toString().trim()
    if (printed && args[0] !== "windows") log?.(printed)
    return printed
  }
  // Read, never memoized: a frame cached at install is a frame that can be stale by the time an event
  // is posted, and "re-read before every event" is the condition that makes the pointer route provable
  // (@cto cbc34e67 condition 2). The helper re-reads for itself in the posting call; this one exists for
  // the caller's own bounds check.
  const ownedFrame = async (): Promise<DarwinWindowFrame> =>
    selectDarwinInputWindow(JSON.parse(await run("windows", String(appPid))), appPid, target.windowId)
  // No derived substitute: a mouse verb names the run's own window, and a mechanism built without one
  // refuses by name rather than falling back to "the largest window of that pid" — the fallback is how a
  // posting lands in a window nobody proved (@cto cbc34e67 condition 3, no compatibility arm). In the
  // shipped path this cannot fire: createDarwinInput refuses an owned host without the window id below.
  const targetWindow = (verb: string): number => {
    const windowId = target.windowId
    if (windowId === undefined || !Number.isSafeInteger(windowId) || windowId <= 0) {
      throw new Error(`macOS ${verb} needs the run's own window id; got ${String(windowId)}`)
    }
    return windowId
  }
  return {
    async focus() {
      // The helper refuses by name when the target window is not the app's front window, because a
      // posting then lands in another window and its silence would be read as terminal behaviour.
      await run("front", String(appPid), ...(target.windowId === undefined ? [] : [String(target.windowId)]))
    },
    async geometry() {
      return ownedFrame()
    },
    /**
     * Window-relative coordinates go to the helper, which re-reads that window's frame and does the
     * transform itself: the point and the proof then come from ONE read, so a window that moved
     * between them cannot produce a click at the old place.
     */
    async moveTo(x: number, y: number, options: { verifyPointer: boolean; dragged: boolean }) {
      const windowId = targetWindow("pointer movement")
      await run(
        "mouse",
        "move",
        String(appPid),
        String(windowId),
        options.dragged ? "dragged" : "plain",
        String(x),
        String(y),
      )
    },
    /** The shared body has already placed the pointer; clip/wheel act where it landed, and the helper
     * proves that place is still inside the run's own window before it posts. */
    async click(button: InputButton) {
      await run("mouse", "click", String(appPid), String(targetWindow("a click")), String(button))
    },
    async press(button: InputButton) {
      await run("mouse", "press", String(appPid), String(targetWindow("a button press")), String(button))
    },
    async release(button: InputButton) {
      await run("mouse", "release", String(appPid), String(targetWindow("a button release")), String(button))
    },
    async key(keys: string) {
      // The helper re-proves the frontmost app, the key window and (with a tab tty) the selected tab
      // in the same call as the post.
      const windowId = target.windowId ?? (await ownedFrame()).id
      const observe = target.observe()
      const printed = await run(
        "key",
        String(appPid),
        String(windowId),
        keys,
        ...(target.tabTty === undefined ? [] : [target.tabTty]),
        ...(observe ? ["--observe"] : []),
      )
      if (observe) observed?.(helperObservation(printed, appPid, keys))
    },
    async drag(from, to) {
      const points = [from.x, from.y, to.x, to.y].map(String)
      await run("mouse", "drag", String(appPid), String(targetWindow("a drag")), ...points)
    },
    async resize(width, height) {
      const windowId = targetWindow("a new window size")
      return JSON.parse(await run("resize", String(appPid), String(windowId), String(width), String(height)))
    },
    away: () => holdFocusAway(helperPath, [String(appPid), String(targetWindow("a focus change"))], log),
  }
}

/** The helper's `away` call: it answers each line with the window in front, and gives the front back when stdin ends. */
async function holdFocusAway(
  helperPath: string,
  target: readonly string[],
  log?: (line: string) => void,
): ReturnType<NonNullable<DarwinInputMechanism["away"]>> {
  const child = spawn(helperPath, ["away", ...target], { stdio: ["pipe", "pipe", "pipe"], timeout: 30_000 })
  const lines: string[] = []
  const waiting: ((line: string | undefined) => void)[] = []
  let partial = ""
  let refused = ""
  let ended = false
  child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
    const parts = (partial + chunk).split("\n")
    partial = parts.pop() ?? ""
    for (const line of parts) {
      log?.(line)
      const next = waiting.shift()
      if (next) next(line)
      else lines.push(line)
    }
  })
  child.stderr.setEncoding("utf8").on("data", (chunk: string) => (refused += chunk))
  // A write after the helper ended says less than the helper's own refusal, which the next read throws.
  child.stdin.on("error", () => {})
  const closed = new Promise<void>((resolve) => {
    const end = () => {
      ended = true
      for (const next of waiting.splice(0)) next(undefined)
      resolve()
    }
    child.on("error", (error) => {
      refused += error.message
      end()
    })
    child.on("close", end)
  })
  const line = () =>
    lines.length > 0 || ended
      ? Promise.resolve(lines.shift())
      : new Promise<string | undefined>((resolve) => waiting.push(resolve))
  const read = async () => {
    const said = await line()
    const match = /^front=(\d+) helper=([1-9]\d*)$/.exec(said ?? "")
    if (!match) {
      child.stdin.end()
      throw new Error(`the focus helper said ${JSON.stringify(said ?? refused.trim())} instead of who is in front`)
    }
    return { front: match[1]!, helper: match[2]! }
  }
  const { helper } = await read()
  return {
    helper,
    async front() {
      child.stdin.write("\n")
      return (await read()).front
    },
    async back() {
      child.stdin.end()
      await closed
      const said = lines.pop() ?? ""
      if (!said.startsWith("back frontmost=true")) {
        throw new Error(`the run's own window did not get the front back: ${refused.trim() || JSON.stringify(said)}`)
      }
    },
  }
}

/** The receiver's tap is a different PID: its control can never qualify target silence. */
function helperObservation(printed: string, pid: number, key: string): string {
  const lines = printed.split("\n").filter((line) => line.startsWith("input-observer="))
  try {
    const line = lines[0]
    if (lines.length !== 1 || line === undefined) {
      throw new Error(`expected one input-observer line, got ${lines.length}`)
    }
    const parsed: unknown = JSON.parse(line.slice("input-observer=".length))
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("receipt is not an object")
    const value = parsed as Record<string, unknown>
    if (!value.control || typeof value.control !== "object" || Array.isArray(value.control)) {
      throw new Error("receipt has no receiver control")
    }
    const control = value.control as Record<string, unknown>
    const states = ["observed", "unqualified", "unavailable", "disabled"]
    if (
      value.pid !== pid ||
      value.key !== key ||
      typeof value.target !== "string" ||
      !states.includes(value.target) ||
      typeof control.tap !== "string" ||
      !states.includes(control.tap) ||
      typeof control.received !== "boolean"
    ) {
      throw new Error(`receipt does not describe pid ${pid} key ${JSON.stringify(key)}`)
    }
    return (
      `observer target=${value.target} key=${JSON.stringify(key)}; ` +
      `receiver tap=${control.tap} received=${control.received}; ` +
      "receiver control does not qualify target silence"
    )
  } catch (error) {
    throw new Error(`invalid macOS input observer receipt: ${String(error)}`)
  }
}

/**
 * Bind OS-level key/click/wheel/drag injection to the owned macOS app window. The adapter refuses by
 * name when the helper is absent or when one injected key does not come back through the app's TTY,
 * because a posting the app ignores would otherwise be read as a terminal behaviour.
 */
export async function createDarwinInput(options: DarwinInputOptions): Promise<InputFixture> {
  requireAppPid(options.appPid)
  if (options.keysOnly && options.ownedHost) {
    throw new Error("keys-only and owned-host input are separate routes; a run installs one of them")
  }
  if (options.pointer && !options.keysOnly) {
    throw new Error("only the keys-only route opens the pointer by a proof")
  }
  if (options.keysOnly && options.windowId === undefined) {
    throw new Error(
      "keys-only macOS input needs the window its capture install selected, so every key targets the window " +
        "the run reads (34313)",
    )
  }
  if (options.ownedHost && (options.windowId === undefined || options.windowTty === undefined)) {
    throw new Error(
      "macOS input on an owned host needs the run's own window id and tab tty, so every key can prove the " +
        "selected tab is the run's (@cto 75732b9d)",
    )
  }
  let proven = false
  const observations: string[] = []
  const observation = () => observations.map((fact) => `; ${fact}`).join("")
  let mechanism: DarwinInputMechanism | undefined = options.mechanism
  if (!mechanism) {
    if (!options.helperPath) {
      throw new Error(
        `macOS input requires the built helper: ${DARWIN_INPUT_HELPER_ENV} is unset and no helper path was given`,
      )
    }
    if (!existsSync(options.helperPath)) {
      throw new Error(
        `macOS input requires the built helper: ${options.helperPath} is absent; ` +
          `the job compiles native/darwin-input/main.swift and a build failure refuses by name`,
      )
    }
    mechanism = helperMechanism(
      options.helperPath,
      options.appPid,
      {
        ...(options.windowId === undefined ? {} : { windowId: options.windowId }),
        windowTty: options.windowTty,
        ...(options.ownedHost && options.windowTty !== undefined && { tabTty: options.windowTty }),
        observe: () => !options.ownedHost && !proven,
      },
      options.log,
      (fact) => observations.push(fact),
    )
  }
  if (options.ownedHost) mechanism = ownedHostMechanism(mechanism, () => proven)
  let pointerRefusal: string | undefined = options.pointer ? "this run has not proved a click yet" : KEYS_ONLY
  const unlimited = mechanism
  if (options.keysOnly)
    mechanism = keysOnlyMechanism(
      unlimited,
      () => proven,
      () => pointerRefusal,
    )
  const aim = (options.pointer && HOSTED_AIM[options.appName]) ?? DEFAULT_AIM
  const dragged = {}
  const input = createInjectedInput(mechanism, "CGEvent", aim, dragged)
  const delivered = (echoed: string | null): boolean =>
    echoed !== null && echoed.includes(DARWIN_INPUT_SELF_TEST_KEYSYM)
  const echoOf = (echoed: string | null): string => (echoed === null ? "nothing" : JSON.stringify(echoed))
  const helperPath = options.helperPath
  const readAccess =
    options.readAccess ??
    (options.mechanism === undefined && helperPath !== undefined
      ? async () => (await command(helperPath, ["access"])).toString()
      : undefined)
  const access = readAccess ? `; helper reads ${parseHelperAccess(await readAccess())}` : ""
  // The run's own window starts on a canonical tty, so a posted bare key sits in the line buffer and a
  // cooked read returns nothing until a newline that no posting sends. Read the self-test in raw mode,
  // as the Windows install already does (#30723).
  const unicodeEcho = await options.selfTest(() => input.injectKey(DARWIN_INPUT_SELF_TEST_KEYSYM), "raw")
  if (!delivered(unicodeEcho)) {
    // Second, independent probe: same key by virtual keycode with no unicode payload. Its echo moves
    // the refusal from "the runner delivers nothing" to "this app drops unicode-only postings" - a
    // different defect with a different cure - and it is stated either way, never silently dropped.
    const keycodeEcho = await options.selfTest(() => input.injectKey(DARWIN_INPUT_SELF_TEST_KEYCODE_KEYSYM), "raw")
    const keycodeDelivered = keycodeEcho !== null && keycodeEcho.includes(DARWIN_INPUT_SELF_TEST_KEYCODE_ECHO)
    const keycodeRoute = keycodeDelivered
      ? `the virtual-keycode route ("${DARWIN_INPUT_SELF_TEST_KEYCODE_KEYSYM}", which delivered ${echoOf(keycodeEcho)})`
      : `the virtual-keycode route ("${DARWIN_INPUT_SELF_TEST_KEYCODE_KEYSYM}", which echoed ${echoOf(keycodeEcho)}) also delivered nothing`
    throw new Error(
      `input not delivered to ${options.appName}: the CGEvent helper posted keysym ` +
        `"${DARWIN_INPUT_SELF_TEST_KEYSYM}" (virtual keycode 6 with a unicode payload) to pid ${options.appPid} ` +
        `and the app's TTY echoed ${echoOf(unicodeEcho)}; ${keycodeRoute}; ` +
        `refusing to measure input rows through it${access}${observation()}`,
    )
  }
  proven = true
  options.report?.(
    `darwin input installed${
      options.ownedHost
        ? " (owned host: keys and pointer addressed to the run's own window, one posting at a time)"
        : options.keysOnly
          ? ` (keys only: the capture's window ${options.windowId}, a key-window proof per post, ${
              options.pointer ? "clicks only after their own proof" : "no pointer"
            })`
          : ""
    }: ` +
      `pid ${options.appPid}, window ${options.windowId ?? "largest"}, ` +
      `tty ${options.windowTty ?? "unrecorded"}, self-test echoed ${JSON.stringify(unicodeEcho)}${access}${observation()}` +
      // The permission is not ours on an owned host: it belongs to the ssh session's parent, so a
      // rebuilt machine loses it and every input row fails for a reason nothing in the app explains
      // (@cto cbc34e67). Recorded here because this string already reaches the run record.
      (options.ownedHost
        ? ", permission: inherited from the ssh session's /usr/libexec/sshd-keygen-wrapper Accessibility grant" +
          " (a rebuilt host must re-create it)"
        : ""),
  )
  // A click has its own control in every test, a move and a drag have none, so each needs a proof of its own.
  const unproved: { move?: string; drag?: string } = {
    move: "this run has not proved a move yet",
    drag: "this run has not proved a drag yet",
  }
  const open = async (verb: "move" | "drag", prove: Promise<string>): Promise<string> => {
    try {
      const seen = await prove
      delete unproved[verb]
      return `${verb}s proved: ${seen}`
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      if (reason.includes(POINTER_OVER_OTHER_WINDOW) || isRestoreRefused(error)) throw error
      unproved[verb] = `this run could not prove a ${verb}: ${reason}`
      return `${verb}s refused: ${reason}`
    }
  }
  options.pointer?.(async (terminal, measured) => {
    const grid = { ...measured, aim }
    const proving = createInjectedInput(
      keysOnlyMechanism(
        unlimited,
        () => proven,
        () => undefined,
      ),
      "CGEvent",
      aim,
      dragged,
    )
    try {
      const seen = await provePointer(proving, terminal, grid)
      pointerRefusal = undefined
      // #34529 Piece 97 / Piece 98: Warp reports 1002/1003 moves only on its alternate screen (AltScreenElement),
      // where its text origin can shift uniformly relative to the normal screen. Measure both screens' CSI 18 t
      // sizes and the uniform cell shift on the second screen via two 1000+1006 clicks (<= 3 cells per axis,
      // exact match between both clicks), then prove move/drag against the shifted origin with the strict 1-cell
      // limit. Other apps change by 0 bytes.
      const proveOnAltScreen = options.appName === "warp"
      const formatSize = (size: { cols: number; rows: number } | null) =>
        size ? `${size.cols}x${size.rows}` : "unanswered"
      const normalSize = proveOnAltScreen ? await queryGridSize(terminal) : null
      try {
        let proveGrid: PointerGrid = grid
        let altFact = ""
        if (proveOnAltScreen) {
          terminal.write("\x1b[?1049h")
          if ((await terminal.queryCursorPosition()) === null) throw new Error("the position question got no answer")
          const altSize = await queryGridSize(terminal)
          const sizeFact = `second-screen CSI 18 t ${formatSize(altSize)} (normal ${formatSize(normalSize)})`
          try {
            const shifted = await proveAltScreenShift(proving, terminal, grid, altSize)
            proveGrid = shifted.grid
            altFact = `; ${sizeFact}; second-screen ${shifted.summary}`
          } catch (error) {
            const reason = error instanceof Error ? error.message : String(error)
            if (reason.includes(POINTER_OVER_OTHER_WINDOW) || isRestoreRefused(error)) throw error
            unproved.move = `this run could not prove a move: ${reason}`
            unproved.drag = `this run could not prove a drag: ${reason}`
            return `clicks proved: ${seen}; ${sizeFact}; moves refused: ${reason}; drags refused: ${reason}`
          }
        }
        const moves = await open("move", proveMove(proving, terminal, proveGrid))
        const drags = unlimited.drag
          ? await open("drag", proveDrag(proving, terminal, proveGrid))
          : "drags refused: this mechanism has no drag in one post"
        return `clicks proved: ${seen}${altFact}; ${moves}; ${drags}`
      } finally {
        if (proveOnAltScreen) {
          // A failed write or a missing answer: nobody knows which screen the next tests would draw on, so the run ends.
          let failure: unknown
          const back = await (async () => {
            terminal.write("\x1b[?1049l")
            return terminal.queryCursorPosition()
          })().catch((error: unknown) => ((failure = error), null))
          if (back === null) {
            throw restoreRefused("the way back from the second screen wasn't confirmed, so the run stops", failure)
          }
        }
      }
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      pointerRefusal = `this run could not prove a click: ${reason}`
      if (reason.includes(POINTER_OVER_OTHER_WINDOW) || isRestoreRefused(error)) throw error
      return `clicks refused: ${reason}`
    }
  })
  const { injectMove, injectDrag } = input
  if (!options.pointer || !injectMove || !injectDrag) return input
  const proved = (verb: "move" | "drag", post: () => Promise<void>): Promise<void> =>
    unproved[verb] === undefined
      ? post()
      : Promise.reject(new Error(`macOS ${verb} refused: ${POINTER_NOT_QUALIFIED}; ${unproved[verb]}`))
  const sideBarKey = SIDE_BAR_KEY[options.appName]
  return {
    ...input,
    injectMove: (x, y) => proved("move", () => injectMove(x, y)),
    injectDrag: (button) => proved("drag", () => injectDrag(button)),
    ...windowSteps(unlimited, String(options.windowId), options.resized),
    ...(sideBarKey && { toggleSideBar: () => input.injectKey(sideBarKey) }),
  }
}

/** The window size and the focus round trip on a hosted Mac or Windows, each checked by what the system says. */
export function windowSteps(
  mechanism: Pick<DarwinInputMechanism, "geometry" | "focus" | "resize" | "away">,
  ownedWindowId: string,
  resized?: DarwinInputOptions["resized"],
): Pick<InputFixture, "focusRoundTrip" | "resizeWindow"> {
  const resize = mechanism.resize?.bind(mechanism)
  const away = mechanism.away?.bind(mechanism)
  let original: WindowSize | undefined
  const same = (left: WindowSize, right: WindowSize) =>
    Math.abs(left.width - right.width) <= 1 && Math.abs(left.height - right.height) <= 1
  return {
    ...(resize && {
      async resizeWindow(width, height) {
        const start = original ?? (await mechanism.geometry())
        const goingBack = original !== undefined && width === original.width && height === original.height
        try {
          const { before, after } = await resize(width, height)
          resized?.(after)
          if (goingBack && !same(after, start)) throw new Error(`it is ${after.width}x${after.height}`)
          original = goingBack ? undefined : (original ?? before)
          return { ...before }
        } catch (error) {
          const reason = error instanceof Error ? error.message : String(error)
          if (!goingBack && same(await mechanism.geometry(), start)) throw error
          throw new Error(`${WINDOW_SIZE_LOST} (${start.width}x${start.height}): ${reason}`)
        }
      },
    }),
    ...(away && {
      async focusRoundTrip(work) {
        await mechanism.focus()
        const trip = await away()
        let front: string
        try {
          front = await trip.front()
          if (front !== trip.helper) throw new Error(`window ${front} is in front, not the helper's ${trip.helper}`)
          await work?.(() => trip.front())
        } finally {
          await trip.back()
        }
        return { ownedWindowId, helperWindowId: trip.helper, focusedWindowIds: [ownedWindowId, front, ownedWindowId] }
      },
    }),
  }
}

/**
 * A subject owner's viewport route over its keys-only install (34313, @cto cf1ffd6d). The owner holds the step-to-key
 * map; a refused install keeps the route with its refusal in the label, and every press fails by name, so a row
 * reports an apparatus TODO instead of losing the route and falling back to the app's declaration.
 */
export function viewportScrollRoute(
  viewport: {
    readonly route: string
    readonly keys: Readonly<Record<ViewportStep, string>>
    readonly clearHistory?: string
  },
  installed: { readonly input: Pick<InputFixture, "injectKey"> } | { readonly refusal: string },
): ViewportScroll {
  if ("refusal" in installed) {
    const reason = installed.refusal
    return {
      route: `${viewport.route}; input not installed: ${reason}`,
      press: () => Promise.reject(new Error(`viewport input not installed (34313): ${reason}`)),
    }
  }
  const input = installed.input
  const clearKey = viewport.clearHistory
  // 34645 (@cto e1cfff79 items 2-3): the route owns every step it dispatched. Steps run one after another, a
  // hold is recorded as held BEFORE it is dispatched (a post can land and its helper still fail), and the bottom
  // clears it only when it settles with no hold dispatched after it.
  let last: Promise<unknown> = Promise.resolve()
  let order = 0
  let lastHold = 0
  let held = false
  const abandonedRow = (what: string) =>
    currentTTYTraceMark()?.abandoned === true
      ? new Error(`viewport ${what} refused: the row that asked was abandoned at its wall (34645)`)
      : undefined
  const dispatch = (step: ViewportStep): Promise<void> => {
    const position = ++order
    if (step === "bottom") {
      const previous = last
      const run = (async () => {
        await previous
        await input.injectKey(viewport.keys[step])
        if (lastHold < position) held = false
      })()
      last = run.catch(() => {})
      return run
    }
    held = true
    lastHold = position
    const run = last.then(() => input.injectKey(viewport.keys[step]))
    last = run.catch(() => {})
    return run
  }
  return {
    route: viewport.route,
    press(step) {
      const refused = abandonedRow(step)
      return refused ? Promise.reject(refused) : dispatch(step)
    },
    adoptHold() {
      const refused = abandonedRow("adopt an already-held view")
      if (refused) throw refused
      // Ordered like a dispatched hold: a bottom still settling from before it does not clear it.
      held = true
      lastHold = ++order
    },
    async returnToBottom() {
      const refused = abandonedRow("return to the bottom")
      if (refused) throw refused
      await last
      // The wall may have fired while the earlier steps settled: it owns the bottom from then on, so a
      // return that started before it posts nothing (@dev/18 5c1280e5 note a).
      const lateRefusal = abandonedRow("return to the bottom")
      if (lateRefusal) throw lateRefusal
      if (!held) return "not-held"
      await dispatch("bottom")
      return "bottom-pressed"
    },
    ...(clearKey !== undefined && {
      clearHistory() {
        const refused = abandonedRow("clear the history")
        if (refused) return Promise.reject(refused)
        const run = last.then(() => input.injectKey(clearKey))
        last = run.catch(() => {})
        return run
      },
    }),
  }
}

/**
 * Hosted macOS Cmd-click / Cmd-double-click driver backed by the run's compiled `darwin-input-helper`
 * and `/usr/bin/open` against a collector-owned loopback HTTP server (#34529 Piece 13).
 */
export function createDarwinLinkClickDriver(options: {
  readonly appId: MacLinkAppId
  readonly helperPath: string
  readonly appPid: number
  readonly windowId: number
  readonly captureDialog?: (label: string) => Promise<string | undefined>
  readonly log?: (line: string) => void
}): MacLinkClickDriver {
  const { appId, helperPath, appPid, windowId, captureDialog, log } = options
  const run = async (...args: string[]): Promise<string> => {
    const output = (await command(helperPath, args)).toString("utf8").trim()
    if (output) log?.(output)
    return output
  }
  return {
    appId,
    async refront() {
      await run("front", String(appPid), String(windowId))
    },
    async cmdClick(clickCount, point, beforePress) {
      const args = [
        "mouse",
        "cmd-click",
        String(appPid),
        String(windowId),
        clickCount === 2 ? "double" : "single",
        String(point.x),
        String(point.y),
        "--hold-for-shot",
      ]
      await new Promise<void>((resolvePromise, rejectPromise) => {
        const child = spawn(helperPath, args, { stdio: ["pipe", "pipe", "pipe"] })
        let stdoutBuffer = ""
        let stderrText = ""
        let hoverHandled = false
        let callbackError: unknown
        let settled = false
        const finishError = (error: unknown) => {
          if (settled) return
          settled = true
          rejectPromise(error instanceof Error ? error : new Error(String(error)))
        }
        const finishOk = () => {
          if (settled) return
          settled = true
          resolvePromise()
        }
        const sendControl = (verb: "press" | "cancel") => {
          if (child.stdin && !child.stdin.destroyed && !child.stdin.writableEnded) {
            child.stdin.end(`${verb}\n`)
          }
        }
        child.stderr?.on("data", (chunk: Buffer | string) => {
          stderrText += typeof chunk === "string" ? chunk : chunk.toString("utf8")
        })
        child.stdout?.on("data", (chunk: Buffer | string) => {
          stdoutBuffer += typeof chunk === "string" ? chunk : chunk.toString("utf8")
          let newline = stdoutBuffer.indexOf("\n")
          while (newline !== -1) {
            const line = stdoutBuffer.slice(0, newline).trim()
            stdoutBuffer = stdoutBuffer.slice(newline + 1)
            if (line) log?.(line)
            if (!hoverHandled && line.startsWith("hover-ready ")) {
              hoverHandled = true
              void Promise.resolve()
                .then(() => beforePress())
                .then(
                  (shouldPress) => sendControl(shouldPress ? "press" : "cancel"),
                  (error) => {
                    callbackError = error
                    sendControl("cancel")
                  },
                )
            }
            newline = stdoutBuffer.indexOf("\n")
          }
        })
        child.once("error", (error) => {
          finishError(error)
        })
        child.once("close", (code, signal) => {
          const rest = stdoutBuffer.trim()
          if (rest) log?.(rest)
          if (callbackError !== undefined) {
            finishError(callbackError)
            return
          }
          if (code === 0) {
            if (!hoverHandled) {
              finishError(new Error("darwin-input-helper cmd-click exited before hover-ready"))
              return
            }
            finishOk()
            return
          }
          const detail = stderrText.trim() || `exit ${code ?? signal ?? "unknown"}`
          finishError(new Error(`darwin-input-helper ${args.join(" ")} failed: ${detail}`))
        })
      })
    },
    async inspectDialogs() {
      const raw = await run("dialogs", String(appPid), String(windowId))
      return JSON.parse(raw) as MacLinkDialogCheck
    },
    async openUrl(url) {
      await command("/usr/bin/open", [url])
    },
    ...(captureDialog && { captureDialog }),
  }
}

/**
 * Hosted macOS plain triple-click + front-and-focus-proved Cmd+C driver for cmux shell marks (#34529 Piece 18).
 * Both helper calls target the run's own pid and window; `triple-click` is refused off a GitHub-hosted Mac, and
 * `key cmd+c` proves frontmost app, front layer-0 window, and AXFocusedWindow in the same atomic call as the post.
 */
export function createDarwinCmuxShellMarksDriver(options: {
  readonly helperPath: string
  readonly appPid: number
  readonly windowId: number
  readonly log?: (line: string) => void
}): CmuxSelectionDriver {
  const { helperPath, appPid, windowId, log } = options
  const run = async (...args: string[]): Promise<string> => {
    const output = (await command(helperPath, args)).toString("utf8").trim()
    if (output) log?.(output)
    return output
  }
  return {
    async tripleClick() {
      await run("mouse", "triple-click", String(appPid), String(windowId), "1")
    },
    async copy() {
      await run("key", String(appPid), String(windowId), "cmd+c")
    },
  }
}

export type DarwinColorScheme = "light" | "dark"

export interface DarwinColorSchemeSwitcher {
  read(): Promise<DarwinColorScheme>
  switchTo(scheme: DarwinColorScheme): Promise<DarwinColorScheme>
}

export type DarwinColorSchemeSwitcherResult =
  | { readonly status: "ready"; readonly switcher: DarwinColorSchemeSwitcher }
  | { readonly status: "refused"; readonly reason: string }

/** Hosted disposable GitHub macOS runner check (#34529): color-scheme switching is refused anywhere else. */
export function isHostedGitHubDarwin(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): boolean {
  return platform === "darwin" && env.GITHUB_ACTIONS === "true" && env.RUNNER_ENVIRONMENT === "github-hosted"
}

function parseColorSchemeOutput(stdout: string, verb: string): DarwinColorScheme {
  const match = /^scheme=(light|dark)$/m.exec(stdout)
  if (!match) {
    throw new Error(`darwin-input-helper color-scheme ${verb} returned unexpected output: ${JSON.stringify(stdout)}`)
  }
  return match[1] as DarwinColorScheme
}

/**
 * Create the macOS Light/Dark appearance switcher backed by `darwin-input-helper color-scheme` (#34529).
 * Refuses by name everywhere except a disposable GitHub-hosted macOS runner (never runs on codimac or a kept Mac).
 */
export function createDarwinColorSchemeSwitcher(options: {
  readonly helperPath?: string
  readonly env?: NodeJS.ProcessEnv
  readonly platform?: NodeJS.Platform
  readonly run?: (helperPath: string, args: readonly string[]) => Promise<{ stdout: string; stderr: string }>
}): DarwinColorSchemeSwitcherResult {
  const env = options.env ?? process.env
  const platform = options.platform ?? process.platform
  if (!isHostedGitHubDarwin(env, platform)) {
    return {
      status: "refused",
      reason:
        "macOS color-scheme switching runs only on a disposable GitHub-hosted macOS runner, never on a kept machine",
    }
  }
  const helperPath = options.helperPath?.trim()
  if (!helperPath) {
    return {
      status: "refused",
      reason: "macOS color-scheme switching requires the compiled darwin-input-helper",
    }
  }
  const runHelper =
    options.run ??
    ((file: string, args: readonly string[]) =>
      new Promise<{ stdout: string; stderr: string }>((resolve, reject) => {
        execFile(file, [...args], { timeout: 10_000, encoding: "utf8" }, (error, stdout, stderr) => {
          if (error) {
            const detail = stderr?.trim() || error.message
            reject(new Error(`darwin-input-helper ${args.join(" ")} failed: ${detail}`))
            return
          }
          resolve({ stdout: String(stdout ?? ""), stderr: String(stderr ?? "") })
        })
      }))
  return {
    status: "ready",
    switcher: {
      async read(): Promise<DarwinColorScheme> {
        const { stdout } = await runHelper(helperPath, ["color-scheme", "get"])
        return parseColorSchemeOutput(stdout, "get")
      },
      async switchTo(scheme: DarwinColorScheme): Promise<DarwinColorScheme> {
        const { stdout } = await runHelper(helperPath, ["color-scheme", "set", scheme])
        const actual = parseColorSchemeOutput(stdout, `set ${scheme}`)
        if (actual !== scheme) {
          throw new Error(`macOS appearance read back ${actual} after requesting ${scheme}`)
        }
        return actual
      },
    },
  }
}

export interface DarwinWindowTabEntry {
  readonly role: string
  readonly subrole: string
  readonly title?: string
  readonly value?: string
  readonly description?: string
}

export interface DarwinWindowStateSnapshot {
  readonly windowCount: number
  readonly windowReadable?: boolean
  readonly windowUnreadableReason?: string
  readonly axTitle: string | null
  readonly minimized: boolean | null
  readonly tabGroupCount: number
  /** `null` when any Accessibility child in the window's tab walk was unreadable (unknown for the whole list). */
  readonly tabs: readonly DarwinWindowTabEntry[] | null
  readonly dockReadable?: boolean
}

export interface DarwinMinimizeResult {
  readonly minimized: boolean
  readonly dockReadable: boolean
  /** Whether minimizing our own window added exactly one Dock minimized item (provably ours). */
  readonly ours: "yes" | "no"
  /** How our expected text matched that single owned Dock item: whole, part, or none. */
  readonly ourText: "whole" | "part" | "none"
  readonly newDockItemCount?: number
}

export interface DarwinUnminimizeResult {
  readonly restored: boolean
  readonly keyProof: string
}

export interface DarwinOsc1WindowControl {
  readonly inspectWindowState: () => Promise<DarwinWindowStateSnapshot>
  readonly minimize: (expectedText: string) => Promise<DarwinMinimizeResult>
  readonly unminimize: () => Promise<DarwinUnminimizeResult>
}

/**
 * Create the hosted macOS window-state / minimize / unminimize controller backed by `darwin-input-helper`
 * (#34529 Piece 14, Piece 53b). Minimizing and restoring go strictly through our own window's
 * kAXMinimizedAttribute (never pressing anything in the Dock), and are refused outside a disposable
 * GitHub-hosted macOS runner. Never logs raw helper output and never retains raw titles of other
 * minimized windows — keeps only `ours: "yes" | "no"` and `ourText: "whole" | "part" | "none"`.
 */
export function createDarwinOsc1WindowControl(options: {
  readonly helperPath: string
  readonly appPid: number
  readonly windowId: number
  readonly env?: NodeJS.ProcessEnv
  readonly platform?: NodeJS.Platform
  readonly log?: (line: string) => void
  readonly run?: (helperPath: string, args: readonly string[]) => Promise<string>
}): DarwinOsc1WindowControl {
  const { helperPath, appPid, windowId, log } = options
  const env = options.env ?? process.env
  const platform = options.platform ?? process.platform
  const runHelper =
    options.run ??
    (async (file: string, args: readonly string[]) => {
      return (await command(file, [...args])).toString("utf8").trim()
    })
  const requireHosted = (verb: string) => {
    if (!isHostedGitHubDarwin(env, platform)) {
      throw new Error(
        `macOS window ${verb} runs only on a disposable GitHub-hosted macOS runner, never on a kept machine`,
      )
    }
  }
  return {
    async inspectWindowState(): Promise<DarwinWindowStateSnapshot> {
      const raw = await runHelper(helperPath, ["window-state", String(appPid), String(windowId), "--own-only"])
      const parsed = JSON.parse(raw) as DarwinWindowStateSnapshot
      // Strip any unexpected Dock title arrays and log only safe counts (never raw titles).
      const sanitized: DarwinWindowStateSnapshot = {
        windowCount: parsed.windowCount,
        ...(parsed.windowReadable !== undefined ? { windowReadable: parsed.windowReadable } : {}),
        ...(parsed.windowUnreadableReason !== undefined
          ? { windowUnreadableReason: parsed.windowUnreadableReason }
          : {}),
        axTitle: parsed.axTitle,
        minimized: parsed.minimized,
        tabGroupCount: parsed.tabGroupCount,
        tabs: parsed.tabs,
        ...(parsed.dockReadable !== undefined ? { dockReadable: parsed.dockReadable } : {}),
      }
      log?.(`window-state windowCount=${sanitized.windowCount} tabGroupCount=${sanitized.tabGroupCount}`)
      return sanitized
    },
    async minimize(expectedText: string): Promise<DarwinMinimizeResult> {
      requireHosted("minimize")
      const raw = await runHelper(helperPath, ["minimize", String(appPid), String(windowId), "--expect", expectedText])
      const parsed = JSON.parse(raw) as Record<string, unknown>
      const ours: "yes" | "no" = parsed.ours === "yes" ? "yes" : "no"
      const ourText: "whole" | "part" | "none" =
        ours === "yes" && (parsed.ourText === "whole" || parsed.ourText === "part" || parsed.ourText === "none")
          ? parsed.ourText
          : "none"
      const newDockItemCount =
        typeof parsed.newDockItemCount === "number" && Number.isSafeInteger(parsed.newDockItemCount)
          ? parsed.newDockItemCount
          : undefined
      const sanitized: DarwinMinimizeResult = {
        minimized: parsed.minimized === true,
        dockReadable: parsed.dockReadable === true,
        ours,
        ourText,
        ...(newDockItemCount !== undefined ? { newDockItemCount } : {}),
      }
      log?.(
        `minimize minimized=${sanitized.minimized} dockReadable=${sanitized.dockReadable} ours=${sanitized.ours} ourText=${sanitized.ourText}`,
      )
      return sanitized
    },
    async unminimize(): Promise<DarwinUnminimizeResult> {
      requireHosted("unminimize")
      const raw = await runHelper(helperPath, ["unminimize", String(appPid), String(windowId)])
      const parsed = JSON.parse(raw) as DarwinUnminimizeResult
      log?.(`unminimize restored=${parsed.restored === true}`)
      return {
        restored: parsed.restored === true,
        keyProof: typeof parsed.keyProof === "string" ? parsed.keyProof : "",
      }
    },
  }
}

export interface DarwinDockIconSnapshot {
  readonly readable: boolean
  readonly found: boolean
  readonly statusLabelPresent?: boolean
  readonly statusLabelSha256?: string | null
  readonly frame?: { readonly x: number; readonly y: number; readonly width: number; readonly height: number } | null
  readonly progressValues?: readonly string[]
  readonly occlusionChecked?: boolean
  readonly occluded?: boolean
  readonly occludingWindows?: readonly { readonly number: number; readonly layer: number }[]
  readonly occlusionReason?: string | null
  readonly reason?: string
}

/**
 * Read-only four-surface OSC 9;4 auxiliary reader for Terminal.app and Warp (#34529 Piece 45 point 6 & @dev/43 repair 2):
 * - reads ONLY our own window's title/tabs (`window-state --own-only`, never collecting other windows' minimized titles),
 * - reads ONLY our app's Dock icon facts (`dock-icon`: found, frame, status label present & equal-to-start bool,
 *   progressValues, and number/layer-only occlusion),
 * - captures the Dock icon screen rectangle into a private temp file, keeps ONLY its depth-8 RGBA pixel digest,
 *   and ALWAYS deletes the temp PNG (never writing any Dock PNG into `$OUT` and never logging raw helper output).
 */
export function createDarwinProgressSurfaceReader(options: {
  readonly helperPath: string
  readonly appPid: number
  readonly windowId: number
  readonly log?: (line: string) => void
  readonly run?: (helperPath: string, args: readonly string[]) => Promise<string>
  readonly captureDockRect?: (
    rect: { readonly x: number; readonly y: number; readonly width: number; readonly height: number },
    label: string,
  ) => Promise<{ readonly digest?: string; readonly missingReason?: string }>
}) {
  const { helperPath, appPid, windowId, log } = options
  const runHelper =
    options.run ??
    (async (file: string, args: readonly string[]) => {
      // Never log raw helper output: keep logs strictly to structured counts/booleans below.
      return (await command(file, [...args])).toString("utf8").trim()
    })
  const captureDockRect =
    options.captureDockRect ??
    (async (
      rect: { readonly x: number; readonly y: number; readonly width: number; readonly height: number },
      label: string,
    ) => {
      // Always capture into a private temp file outside $OUT and always delete it before returning.
      const file = join(
        tmpdir(),
        `terminfo-dock-icon-${label.replace(/[^a-zA-Z0-9_-]/g, "_")}-${randomUUID()}.png`,
      )
      try {
        await command("/usr/sbin/screencapture", [
          "-x",
          "-t",
          "png",
          "-R",
          `${rect.x},${rect.y},${rect.width},${rect.height}`,
          file,
        ])
        const png = readFileSync(file)
        // Hash decoded depth-8 RGBA pixels (same as capture-core.ts), never raw PNG file bytes.
        const rgba = await command("magick", ["png:-", "-depth", "8", "rgba:-"], png)
        if (rgba.length === 0) {
          return { digest: undefined, missingReason: "Dock icon RGBA decode produced 0 bytes" }
        }
        return { digest: `sha256:${createHash("sha256").update(rgba).digest("hex")}` }
      } catch (error) {
        return {
          digest: undefined,
          missingReason: `Dock icon capture failed: ${error instanceof Error ? error.message : String(error)}`,
        }
      } finally {
        try {
          unlinkSync(file)
        } catch (error) {
          if ((error as NodeJS.ErrnoException)?.code !== "ENOENT") {
            throw new Error(
              `Failed to delete temporary Dock icon capture ${file}: ${error instanceof Error ? error.message : String(error)}`,
            )
          }
        }
      }
    })

  // Private baseline status-label hash kept only in memory to compute boolean `dockStatusLabelEqualToStart`.
  let baselineStatusCaptured = false
  let baselineStatusSha: string | null = null

  return {
    async readAuxSurfaces(label: string) {
      const winRaw = await runHelper(helperPath, ["window-state", String(appPid), String(windowId), "--own-only"])
      const winState = JSON.parse(winRaw) as DarwinWindowStateSnapshot
      const dockRaw = await runHelper(helperPath, ["dock-icon", String(appPid)])
      const dock = JSON.parse(dockRaw) as DarwinDockIconSnapshot

      const dockFrame =
        dock.frame && dock.frame.width > 0 && dock.frame.height > 0
          ? { x: dock.frame.x, y: dock.frame.y, width: dock.frame.width, height: dock.frame.height }
          : null
      const occludingWindows = Array.isArray(dock.occludingWindows)
        ? dock.occludingWindows.map((w) => ({ number: w.number, layer: w.layer }))
        : []
      const occluded = dock.occlusionChecked === true ? dock.occluded === true : true

      let dockDigest: string | undefined
      let dockMissingReason: string | undefined
      if (!dock.readable) {
        dockMissingReason = dock.reason ?? "Dock Accessibility state unreadable"
      } else if (!dock.found) {
        dockMissingReason = dock.reason ?? "app icon not found in Dock"
      } else if (!dockFrame) {
        dockMissingReason = "Dock icon frame is missing or empty"
      } else if (occluded) {
        dockMissingReason =
          dock.occlusionReason ??
          (occludingWindows.length > 0
            ? `covered by window(s) ${occludingWindows.map((w) => `#${w.number}@layer${w.layer}`).join(", ")}`
            : "Dock icon occlusion check did not prove the icon unobstructed")
      } else {
        const shot = await captureDockRect(dockFrame, label)
        dockDigest = shot.digest
        if (!dockDigest) {
          dockMissingReason = shot.missingReason ?? "Dock icon pixel digest was not produced"
        }
      }

      const statusPresent = dock.statusLabelPresent === true
      const statusSha = statusPresent && typeof dock.statusLabelSha256 === "string" ? dock.statusLabelSha256 : null
      if (!baselineStatusCaptured && dock.readable && dock.found) {
        baselineStatusCaptured = true
        baselineStatusSha = statusSha
      }
      const statusEqualToStart = baselineStatusCaptured ? statusSha === baselineStatusSha : true

      const tabsReadable = Array.isArray(winState.tabs)
      const windowReadable = winState.windowReadable === true && tabsReadable
      const windowMissingReason = windowReadable
        ? undefined
        : (winState.windowUnreadableReason ??
          (!tabsReadable
            ? "window Accessibility tab list unreadable (tabs is null)"
            : "owned window Accessibility state unreadable"))

      log?.(
        `progress-surface label=${label} windowReadable=${String(windowReadable)} dockReadable=${String(dock.readable)} dockFound=${String(dock.found)} ` +
          `occluded=${String(occluded)} occludingCount=${String(occludingWindows.length)} hasDigest=${String(dockDigest !== undefined)}`,
      )

      return {
        windowReadable,
        ...(windowMissingReason !== undefined && { windowMissingReason }),
        titleBar: windowReadable ? (winState.axTitle ?? null) : null,
        tabBar: windowReadable ? JSON.stringify({ tabGroupCount: winState.tabGroupCount, tabs: winState.tabs }) : "",
        dockReadable: dock.readable,
        dockFound: dock.found,
        dockFrame,
        dockDigest,
        dockOccluded: occluded,
        dockOccludingWindows: occludingWindows,
        dockStatusLabelPresent: statusPresent,
        dockStatusLabelEqualToStart: statusEqualToStart,
        dockProgressValues: dock.progressValues ?? [],
        ...(dockMissingReason !== undefined && { dockMissingReason }),
      }
    },
  }
}

/**
 * Read-only macOS CoreAudio output-running reader for OSC 440 (#34529 Piece 45 point 5):
 * inspects output devices (`audio-output-devices`) and polls `kAudioDevicePropertyDeviceIsRunningSomewhere`
 * + `kAudioHardwarePropertyProcessObjectList` (`audio-output-poll`), zero TCC, zero recording.
 */
export function createDarwinAudioOutputReader(options: {
  readonly helperPath: string
  readonly log?: (line: string) => void
  readonly run?: (helperPath: string, args: readonly string[]) => Promise<string>
  readonly fileExists?: (path: string) => boolean
}) {
  const { helperPath, log } = options
  const fileExists = options.fileExists ?? existsSync
  const runHelper =
    options.run ??
    (async (file: string, args: readonly string[]) => {
      const output = (await command(file, [...args])).toString("utf8").trim()
      if (output) log?.(output)
      return output
    })
  return {
    async readOutputDevices() {
      const raw = await runHelper(helperPath, ["audio-output-devices"])
      return JSON.parse(raw)
    },
    async pollOutputRunning(intervalMs: number, durationMs: number) {
      const raw = await runHelper(helperPath, ["audio-output-poll", String(intervalMs), String(durationMs)])
      return JSON.parse(raw)
    },
    async waitOutputSilent(intervalMs: number, maxWaitMs: number) {
      const raw = await runHelper(helperPath, ["audio-output-wait-silent", String(intervalMs), String(maxWaitMs)])
      return JSON.parse(raw)
    },
    async soundFileExists(path: string) {
      return fileExists(path)
    },
  }
}

/**
 * Hosted macOS OSC 5522 write driver for Terminal.app and iTerm2 (#34529 Piece 45 point 7 & @dev/43 repair 3):
 * uses the app's own Select All + Copy (`super+a`, `super+c`) and counts/booleans-only dialog & focus inspection
 * (`dialogs --counts-only`). Never logs raw helper output or question text.
 */
export function createDarwinOsc5522WriteDriver(options: {
  readonly helperPath: string
  readonly appPid: number
  readonly windowId: number
  /** Window IDs already owned by the app when the run took over its own window, before the first test (Piece 57). */
  readonly initialOtherWindowIds?: readonly number[]
  readonly postKey: (keysym: string) => Promise<void>
  readonly log?: (line: string) => void
  readonly run?: (helperPath: string, args: readonly string[]) => Promise<string>
}) {
  const { helperPath, appPid, windowId, postKey, log } = options
  const initialOtherIds = [
    ...new Set(
      (options.initialOtherWindowIds ?? []).filter((id) => Number.isSafeInteger(id) && id > 0 && id !== windowId),
    ),
  ]
  const runHelper =
    options.run ??
    (async (file: string, args: readonly string[]) => {
      // Never log raw helper output so dialog/question text can never reach logs.
      return (await command(file, [...args])).toString("utf8").trim()
    })
  return {
    async copyFromApp() {
      await postKey("super+a")
      await postKey("super+c")
    },
    async inspectDialogs() {
      const args = [
        "dialogs",
        String(appPid),
        String(windowId),
        "--counts-only",
        ...(initialOtherIds.length > 0 ? ["--initial-other-windows", initialOtherIds.join(",")] : []),
      ]
      const raw = await runHelper(helperPath, args)
      const parsed = JSON.parse(raw) as {
        readonly frontmostOwnedApp?: boolean
        readonly focusedOwnedWindow?: boolean
        readonly ownedWindowInFront?: boolean
        readonly sheets?: number | null
        readonly otherWindowsCount?: number | null
        readonly excludedOtherWindowsCount?: number | null
        readonly hasQuestion?: boolean | null
      }
      const nonNegativeIntOrNull = (value: unknown): number | null =>
        typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : null
      const excludedOtherWindowsCount =
        parsed.excludedOtherWindowsCount === undefined ? 0 : nonNegativeIntOrNull(parsed.excludedOtherWindowsCount)
      const check = {
        frontmostOwnedApp: parsed.frontmostOwnedApp === true,
        focusedOwnedWindow: parsed.focusedOwnedWindow === true,
        ownedWindowInFront: parsed.ownedWindowInFront === true,
        sheets: nonNegativeIntOrNull(parsed.sheets),
        otherWindowsCount: nonNegativeIntOrNull(parsed.otherWindowsCount),
        excludedOtherWindowsCount,
        hasQuestion: typeof parsed.hasQuestion === "boolean" ? parsed.hasQuestion : null,
      }
      log?.(
        `osc5522-dialogs frontmostOwnedApp=${String(check.frontmostOwnedApp)} ` +
          `focusedOwnedWindow=${String(check.focusedOwnedWindow)} ownedWindowInFront=${String(check.ownedWindowInFront)} ` +
          `sheets=${String(check.sheets)} otherWindowsCount=${String(check.otherWindowsCount)} ` +
          `excludedOtherWindowsCount=${String(check.excludedOtherWindowsCount)} hasQuestion=${String(check.hasQuestion)}`,
      )
      return check
    },
  }
}

export type DarwinPointerShapeDriverResult =
  | { readonly status: "ready"; readonly driver: import("@terminfo/probe-defs").MacOsc22PointerDriver }
  | { readonly status: "refused"; readonly reason: string }

const POINTER_SHA256_RE = /^sha256:[0-9a-f]{64}$/

function parseFinitePoint(raw: unknown): { readonly x: number; readonly y: number } | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null
  const value = raw as Record<string, unknown>
  if (typeof value.x !== "number" || !Number.isFinite(value.x)) return null
  if (typeof value.y !== "number" || !Number.isFinite(value.y)) return null
  return { x: value.x, y: value.y }
}

function parseFiniteFrame(
  raw: unknown,
): { readonly x: number; readonly y: number; readonly width: number; readonly height: number } | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null
  const value = raw as Record<string, unknown>
  if (
    typeof value.x !== "number" ||
    !Number.isFinite(value.x) ||
    typeof value.y !== "number" ||
    !Number.isFinite(value.y) ||
    typeof value.width !== "number" ||
    !Number.isFinite(value.width) ||
    value.width <= 0 ||
    typeof value.height !== "number" ||
    !Number.isFinite(value.height) ||
    value.height <= 0
  ) {
    return null
  }
  return { x: value.x, y: value.y, width: value.width, height: value.height }
}

/**
 * Hosted macOS pointer-shape driver for `extensions.osc22-pointer` (#34529 Piece 46 Step 4):
 * - refuses by name everywhere except a disposable GitHub-hosted macOS runner (`isHostedGitHubDarwin`),
 * - reads `NSCursor.currentSystem` via `darwin-input-helper pointer-shape <pid> <window-id>` (zero PNGs),
 * - moves ONLY inside our own window via `darwin-input-helper mouse move <pid> <window-id> plain <x> <y>` (no click, no key),
 * - turns any missing/malformed helper field into `readable: false, imageDigest: null` (never `""` or `0`).
 */
export function createDarwinPointerShapeDriver(options: {
  readonly helperPath?: string
  readonly appPid: number
  readonly windowId: number
  readonly env?: NodeJS.ProcessEnv
  readonly platform?: NodeJS.Platform
  readonly log?: (line: string) => void
  readonly run?: (helperPath: string, args: readonly string[]) => Promise<string>
  readonly waitMs?: (ms: number) => Promise<void>
}): DarwinPointerShapeDriverResult {
  const env = options.env ?? process.env
  const platform = options.platform ?? process.platform
  if (!isHostedGitHubDarwin(env, platform)) {
    return {
      status: "refused",
      reason:
        "macOS pointer-shape reading and moving run only on a disposable GitHub-hosted macOS runner, never on a kept machine",
    }
  }
  const helperPath = options.helperPath?.trim()
  if (!helperPath) {
    return {
      status: "refused",
      reason: "macOS pointer-shape reading requires the compiled darwin-input-helper",
    }
  }
  const { appPid, windowId, log, waitMs } = options
  const runHelper =
    options.run ??
    (async (file: string, args: readonly string[]) => {
      return (await command(file, [...args])).toString("utf8").trim()
    })

  return {
    status: "ready",
    driver: {
      async readPointerShape() {
        const raw = await runHelper(helperPath, ["pointer-shape", String(appPid), String(windowId)])
        const parsed = JSON.parse(raw) as Record<string, unknown>
        const imageDigest =
          typeof parsed.imageDigest === "string" && POINTER_SHA256_RE.test(parsed.imageDigest)
            ? parsed.imageDigest
            : null
        const matchedStandard =
          typeof parsed.matchedStandard === "string" && parsed.matchedStandard.length > 0
            ? parsed.matchedStandard
            : null
        const width =
          typeof parsed.width === "number" && Number.isInteger(parsed.width) && parsed.width > 0 ? parsed.width : null
        const height =
          typeof parsed.height === "number" && Number.isInteger(parsed.height) && parsed.height > 0
            ? parsed.height
            : null
        const hotSpot = parseFinitePoint(parsed.hotSpot)
        const windowFrame = parseFiniteFrame(parsed.windowFrame)
        const pointer = parseFinitePoint(parsed.pointer)
        const rawReadable = parsed.readable === true
        const readable = rawReadable && imageDigest !== null
        const reason =
          typeof parsed.reason === "string" && parsed.reason.length > 0
            ? parsed.reason
            : !readable
              ? rawReadable
                ? "pointer-shape returned no valid sha256 imageDigest"
                : "pointer-shape reading unavailable"
              : undefined
        const snap = {
          readable,
          ...(reason !== undefined && { reason }),
          frontmostOwnedApp: parsed.frontmostOwnedApp === true,
          ownedWindowInFront: parsed.ownedWindowInFront === true,
          pointerInsideOwnedWindow: parsed.pointerInsideOwnedWindow === true,
          width,
          height,
          hotSpot,
          imageDigest,
          matchedStandard,
          windowFrame,
          pointer,
        }
        log?.(
          `pointer-shape readable=${String(snap.readable)} frontmost=${String(snap.frontmostOwnedApp)} ` +
            `inFront=${String(snap.ownedWindowInFront)} inside=${String(snap.pointerInsideOwnedWindow)} ` +
            `matchedStandard=${String(snap.matchedStandard)}`,
        )
        return snap
      },
      async movePointer(x: number, y: number) {
        if (!Number.isFinite(x) || !Number.isFinite(y)) {
          throw new Error(`macOS pointer move requires finite coordinates; got (${String(x)}, ${String(y)})`)
        }
        await runHelper(helperPath, [
          "mouse",
          "move",
          String(appPid),
          String(windowId),
          "plain",
          String(Math.round(x)),
          String(Math.round(y)),
        ])
      },
      ...(waitMs !== undefined && { waitMs }),
    },
  }
}
