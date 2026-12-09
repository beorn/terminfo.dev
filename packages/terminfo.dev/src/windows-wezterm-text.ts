/** The owned WezTerm pane's physical rows, through its own CLI. */
import { spawnSync } from "node:child_process"
import { mapSnapshotToCells, type TerminalTextRead } from "./darwin-terminal-text.ts"

interface WezTermTextOptions {
  readonly executable: string
  /** Read by the verified collector child, after its live owner/console check. */
  readonly pane: string | undefined
  readonly socket: string | undefined
  readonly cols: number
  readonly rows: number
  /** Negative start includes retained history; omitted reads only the visible grid. */
  readonly startLine?: number
  /** Retain attributes such as OSC8 for semantic reads; plain text remains the default. */
  readonly escapes?: boolean
}

export function readWindowsWezTermRows(
  options: Omit<WezTermTextOptions, "cols"> & { readonly cols?: number },
):
  | { readonly status: "read"; readonly rows: readonly string[]; readonly receipt: string }
  | { readonly status: "refused"; readonly reason: string } {
  if (!options.socket || !options.pane || !/^\d+$/.test(options.pane)) {
    return {
      status: "refused",
      reason: "WezTerm owned child has no explicit WEZTERM_UNIX_SOCKET and numeric WEZTERM_PANE",
    }
  }
  const args = [
    "cli",
    "--no-auto-start",
    "get-text",
    "--pane-id",
    options.pane,
    ...(options.startLine === undefined ? [] : ["--start-line", String(options.startLine)]),
    "--end-line",
    String(options.rows - 1),
    ...(options.escapes ? ["--escapes"] : []),
  ]
  const result = spawnSync(options.executable, args, {
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
    timeout: 5000,
    env: { ...process.env, WEZTERM_UNIX_SOCKET: options.socket, WEZTERM_PANE: options.pane },
  })
  const retained = JSON.stringify({
    executable: options.executable,
    args,
    pane: options.pane,
    socket: options.socket,
    ...(options.escapes && { escapes: true }),
    status: result.status,
    signal: result.signal,
    error: result.error?.message,
    stdoutBase64: result.stdout == null ? null : result.stdout.toString("base64"),
    stderrBase64: result.stderr == null ? null : result.stderr.toString("base64"),
  })
  if (result.error || result.signal || result.status !== 0 || result.stdout == null || result.stderr == null) {
    return { status: "refused", reason: `WezTerm owned get-text unavailable: ${retained}` }
  }
  let text: string
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(result.stdout)
  } catch {
    return { status: "refused", reason: `WezTerm owned get-text did not return UTF-8: ${retained}` }
  }
  // With --escapes, termwiz ends each physical row with CRLF and the CLI println adds one LF.
  // Remove only that distinct outer LF, then the final row terminator; never trim physical blanks.
  if (options.escapes && text.endsWith("\r\n\n")) text = text.slice(0, -1)
  if (!text.endsWith("\n")) {
    return { status: "refused", reason: `WezTerm get-text returned no complete row terminator: ${retained}` }
  }
  const rows = text.slice(0, text.endsWith("\r\n") ? -2 : -1).split(/\r?\n/u)
  if ((options.startLine ?? 0) < 0 ? rows.length < options.rows : rows.length !== options.rows) {
    return {
      status: "refused",
      reason: `WezTerm get-text returned ${rows.length} rows for ${options.rows}: ${retained}`,
    }
  }
  return { status: "read", rows, receipt: retained }
}

export function readWindowsWezTermText(options: Omit<WezTermTextOptions, "startLine" | "escapes">): TerminalTextRead {
  const read = readWindowsWezTermRows({ ...options, startLine: 0 })
  if (read.status === "refused") return read
  const cells = mapSnapshotToCells(read.rows, options.cols, options.rows, 0)
  if (typeof cells === "string") {
    return { status: "refused", reason: `WezTerm owned text mapping unavailable: ${cells}; ${read.receipt}` }
  }
  return { status: "read", app: "wezterm", cells }
}

type FenceRefusal = { readonly status: "refused"; readonly reason: string }
type PaneTitleRead = { readonly status: "listed"; readonly title: string } | FenceRefusal

/**
 * The fence's readback from the one pane-list parse (readOwnedWezTermPane): exactly one row for the owned
 * pane, carrying a string title, or a refusal by name (#41648).
 */
export function paneTitleForFence(
  binding: { readonly pane: string; readonly socket: string },
  listed:
    | { readonly status: "listed"; readonly matchingPanes: number; readonly title: string | undefined }
    | FenceRefusal,
): PaneTitleRead {
  const pane = binding.pane
  if (listed.status === "refused") {
    return {
      status: "refused",
      reason: `WezTerm text fence on pane ${pane} via socket ${binding.socket}: ${listed.reason}`,
    }
  }
  if (listed.matchingPanes !== 1 || listed.title === undefined) {
    return {
      status: "refused",
      reason: `WezTerm pane list has ${String(listed.matchingPanes)} rows for pane ${pane}${listed.title === undefined ? " and no string title" : ""}; the text fence needs exactly one titled row`,
    }
  }
  return { status: "listed", title: listed.title }
}

/**
 * How long the whole fence may take before the read is refused (@cto 4e1f4dad): one deadline across both
 * fence titles and the restored title, checked before each pane-list spawn, whose own timeout is capped at
 * what is left.
 */
export const WEZTERM_TEXT_FENCE_TIMEOUT_MS = 5000

export interface WezTermTextFence {
  readonly pane: string
  /** The console host's title, before the fence borrows it. */
  readonly readConsoleTitle: () => string
  readonly writeConsoleTitle: (title: string) => void
  /** Read the pane title, its spawn capped at `timeoutMs`: what is left of the fence's deadline. */
  readonly readPaneTitle: (timeoutMs: number) => PaneTitleRead
  /** A fresh value per call, so a title left by an earlier read never matches this one. */
  readonly nonce: () => string
  readonly now: () => number
  readonly pause: (ms: number) => Promise<void>
}

/**
 * Prove WezTerm's own model has drawn every write before `get-text` reads it (#41648, @cto 4e1f4dad).
 * The Windows text barrier is a CSI 6n round trip, which ConPTY's console host answers by itself, so it
 * proves only that the host has the write. WezTerm parses the ConPTY stream in order, so a title it shows
 * was preceded by every cell ConPTY sent before it. ConPTY can send a frame's title ahead of that frame's
 * cells, so the fence takes two titles: the second can arrive only after the first title's whole frame.
 * The console title the probe left is written back on every exit, and waited for in WezTerm when it is
 * not empty. Any title that does not arrive in time refuses the read by name; it never falls through to
 * `get-text`.
 */
export async function fenceWezTermText(
  fence: WezTermTextFence,
  timeoutMs = WEZTERM_TEXT_FENCE_TIMEOUT_MS,
): Promise<{ readonly status: "fenced" } | FenceRefusal> {
  const prior = fence.readConsoleTitle()
  const deadline = fence.now() + timeoutMs
  const reach = async (wanted: string, role: string): Promise<FenceRefusal | undefined> => {
    let shown = "no read yet"
    for (;;) {
      // Checked before each spawn, and the spawn gets only what is left (@cto b7532a53).
      const left = deadline - fence.now()
      if (left <= 0) {
        return {
          status: "refused",
          reason: `WEZTERM_TEXT_FENCE_TIMEOUT: WezTerm pane ${fence.pane} did not show the ${role} title ${JSON.stringify(wanted)} within the fence's ${String(timeoutMs)} ms; it last showed ${shown}`,
        }
      }
      const listed = fence.readPaneTitle(left)
      if (listed.status === "refused") return listed
      if (listed.title === wanted) return undefined
      shown = JSON.stringify(listed.title)
      await fence.pause(Math.min(20, Math.max(0, deadline - fence.now())))
    }
  }
  try {
    for (const role of ["first fence", "second fence"]) {
      const nonce = `terminfo-text-fence-${fence.nonce()}`
      fence.writeConsoleTitle(nonce)
      const refused = await reach(nonce, role)
      if (refused) return refused
    }
  } finally {
    fence.writeConsoleTitle(prior)
  }
  // No title feature reads WezTerm's pane title on this route (osc2-title is not attempted there), so an
  // empty restore is left to the console host: WezTerm may keep showing the last fence title, and what it
  // shows for an empty title is its own fallback, nothing to match.
  if (prior !== "") {
    const restored = await reach(prior, "restored")
    if (restored) return restored
  }
  return { status: "fenced" }
}
