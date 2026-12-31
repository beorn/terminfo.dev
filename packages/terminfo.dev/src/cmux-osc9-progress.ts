/**
 * Hosted macOS cmux control-socket driver for `extensions.osc9-progress` (#34529 Piece 59 & @dev/43 repair).
 *
 * Uses cmux's own `cmuxOnly` CLI (`rpc surface.list`, `rpc workspace.current`, `sidebar-state`,
 * `set-progress`, `clear-progress`).
 * - Binds `workspaceId` (`CMUX_WORKSPACE_ID`) strictly to our owned `surface` using the same
 *   `parseOwnedCmuxSurfaceList` + `parseOwnedCmuxWorkspaceCurrent` checks as `cmux-owned-history.ts`.
 * - Missing or mismatched `CMUX_WORKSPACE_ID` refuses BEFORE any command; never runs `sidebar-state`,
 *   `set-progress`, or `clear-progress` (including cleanup) without a verified bound `--workspace`.
 * - Strictly strips every title, label, cwd, branch, status, log, and other-workspace field: only
 *   `{ readable, present, value }` ever leaves this file, and any unknown `progress` shape is
 *   `readable: false` (never `present: false`).
 */
import { spawnSync } from "node:child_process"
import type { CmuxOsc9ProgressDriver, CmuxSidebarProgressState } from "@terminfo/probe-defs"
import {
  cmuxConfigGuard,
  parseOwnedCmuxSurfaceList,
  parseOwnedCmuxWorkspaceCurrent,
  type CmuxConfigObservation,
} from "./cmux-owned-history.ts"
import { readMacOsNotificationWindowState, type MacOsWindowCheck } from "./cmux-notifications.ts"

interface CommandOutcome {
  status?: number | null
  signal?: NodeJS.Signals | null
  error?: Error
  stdout?: Buffer | string | null
  stderr?: Buffer | string | null
}

const textOf = (value: Buffer | string | null | undefined): string =>
  value == null ? "" : Buffer.isBuffer(value) ? value.toString("utf8") : value

/**
 * Parse ONLY the `progress` field from `cmux sidebar-state` output (plain text `progress=none` /
 * `progress=0.50 ...` or JSON `{ progress: null | "none" | number | { value: number } }`).
 * Never retains titles, progress labels, paths, branches, or other workspaces.
 * Any unknown shape of `progress` returns `readable: false`, NEVER `present: false`.
 */
export function parseCmuxSidebarProgress(stdout: string): CmuxSidebarProgressState {
  const trimmed = stdout.trim()
  if (trimmed.length === 0) {
    return { readable: false, present: false, value: null, error: "empty sidebar-state output" }
  }
  if (trimmed.startsWith("{")) {
    let parsed: unknown
    try {
      parsed = JSON.parse(trimmed)
    } catch {
      return { readable: false, present: false, value: null, error: "malformed JSON sidebar-state output" }
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { readable: false, present: false, value: null, error: "JSON sidebar-state payload is not an object" }
    }
    const record = parsed as Record<string, unknown>
    if (!("progress" in record)) {
      return { readable: false, present: false, value: null, error: "JSON sidebar-state lacked progress field" }
    }
    const p = record.progress
    if (p === null || p === "none") {
      return { readable: true, present: false, value: null }
    }
    if (typeof p === "number" && Number.isFinite(p)) {
      return { readable: true, present: true, value: p }
    }
    if (typeof p === "object" && !Array.isArray(p)) {
      const obj = p as Record<string, unknown>
      if (typeof obj.value === "number" && Number.isFinite(obj.value)) {
        return { readable: true, present: true, value: obj.value }
      }
      return { readable: false, present: false, value: null, error: "unrecognized JSON progress object shape" }
    }
    return { readable: false, present: false, value: null, error: "unrecognized JSON progress value" }
  }
  for (const rawLine of trimmed.split(/\r?\n/u)) {
    const line = rawLine.trim()
    const match = /^progress=(.*)$/iu.exec(line)
    if (!match) continue
    const rhs = (match[1] ?? "").trim()
    if (/^none$/iu.test(rhs) || /^null$/iu.test(rhs)) {
      return { readable: true, present: false, value: null }
    }
    const numMatch = /^(-?\d+(?:\.\d+)?)(?:\s|$)/u.exec(rhs)
    if (numMatch) {
      const value = Number(numMatch[1])
      if (Number.isFinite(value)) return { readable: true, present: true, value }
    }
    return { readable: false, present: false, value: null, error: "unrecognized sidebar-state progress value" }
  }
  return { readable: false, present: false, value: null, error: "sidebar-state output had no progress field" }
}

export interface CreateCmuxOsc9ProgressDriverOptions {
  readonly executable: string
  readonly surface: string
  readonly workspaceId?: string
  readonly appPid: number
  readonly configAtLaunch: CmuxConfigObservation | undefined
  readonly observeConfig: () => CmuxConfigObservation
  readonly verifyOwner: () => Promise<void>
  readonly spawn?: (args: readonly string[]) => CommandOutcome
  readonly checkWindow?: () => MacOsWindowCheck
  readonly waitMs?: (ms: number) => Promise<void>
}

export function createCmuxOsc9ProgressDriver(options: CreateCmuxOsc9ProgressDriverOptions): CmuxOsc9ProgressDriver {
  const checkWindow = options.checkWindow ?? readMacOsNotificationWindowState
  const declaredWorkspaceId = options.workspaceId?.trim() ?? ""
  const ownedSurface = options.surface.trim()

  let boundWorkspaceId: string | undefined
  let boundInitialCommand: string | null | undefined

  const runCli = (args: readonly string[]): { ok: true; stdout: string } | { ok: false; error: string } => {
    const result =
      options.spawn === undefined
        ? spawnSync(options.executable, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 10_000 })
        : options.spawn(args)
    if (result.error || result.signal != null || result.status !== 0) {
      const reason = result.error?.message ?? result.signal ?? `exit ${String(result.status)}`
      return { ok: false, error: `cmux ${args[0] ?? "cli"} failed (${reason})` }
    }
    return { ok: true, stdout: textOf(result.stdout) }
  }

  const verifyBoundWorkspace = (): { ok: true; workspaceId: string } | { ok: false; reason: string } => {
    if (!declaredWorkspaceId) {
      return { ok: false, reason: "CMUX_WORKSPACE_ID is missing; refusing to run without a bound workspace" }
    }
    if (!ownedSurface) {
      return { ok: false, reason: "owned cmux surface ID is missing; refusing to bind workspace" }
    }
    const surfaceRes = runCli(["rpc", "surface.list"])
    if (!surfaceRes.ok) return { ok: false, reason: `workspace binding failed (${surfaceRes.error})` }
    const workspaceRes = runCli(["rpc", "workspace.current"])
    if (!workspaceRes.ok) return { ok: false, reason: `workspace binding failed (${workspaceRes.error})` }
    try {
      const { listedWorkspaceId, initialCommand } = parseOwnedCmuxSurfaceList(surfaceRes.stdout, ownedSurface)
      const { currentWorkspaceId } = parseOwnedCmuxWorkspaceCurrent(workspaceRes.stdout, listedWorkspaceId)
      if (currentWorkspaceId !== declaredWorkspaceId) {
        return { ok: false, reason: "cmux workspace.current workspace_id differs from CMUX_WORKSPACE_ID" }
      }
      if (boundWorkspaceId === undefined) {
        boundWorkspaceId = currentWorkspaceId
        boundInitialCommand = initialCommand
      } else if (currentWorkspaceId !== boundWorkspaceId) {
        return { ok: false, reason: "cmux bound workspace_id changed during progress check" }
      } else if (initialCommand !== boundInitialCommand) {
        return { ok: false, reason: "cmux owned surface initial_command changed during progress check" }
      }
      return { ok: true, workspaceId: boundWorkspaceId }
    } catch (error) {
      return {
        ok: false,
        reason: `workspace binding refused: ${error instanceof Error ? error.message : String(error)}`,
      }
    }
  }

  return {
    async checkOwnershipAndFocus() {
      try {
        await options.verifyOwner()
      } catch (error) {
        return {
          configOk: false,
          configReason: `cmux ownership check failed: ${error instanceof Error ? error.message : String(error)}`,
          focused: false,
          promptOwner: null,
        }
      }
      const guard = cmuxConfigGuard({ atLaunch: options.configAtLaunch, afterRun: options.observeConfig() })
      if (guard.status === "refused") {
        return { configOk: false, configReason: guard.reason, focused: false, promptOwner: null }
      }
      const win = checkWindow()
      if (win.promptOwner !== null || win.frontmostPid !== options.appPid) {
        return {
          configOk: true,
          focused: win.frontmostPid === options.appPid,
          promptOwner: win.promptOwner,
        }
      }
      const bound = verifyBoundWorkspace()
      if (!bound.ok) {
        return {
          configOk: false,
          configReason: bound.reason,
          focused: true,
          promptOwner: null,
        }
      }
      return {
        configOk: true,
        focused: true,
        promptOwner: null,
      }
    },
    async readSidebarProgress() {
      if (!boundWorkspaceId) {
        return { readable: false, present: false, value: null, error: "no verified bound cmux workspace" }
      }
      const res = runCli(["sidebar-state", "--workspace", boundWorkspaceId])
      if (!res.ok) return { readable: false, present: false, value: null, error: res.error }
      return parseCmuxSidebarProgress(res.stdout)
    },
    async setProgressControl(fraction: number) {
      if (!boundWorkspaceId) {
        return { ok: false, error: "no verified bound cmux workspace for set-progress" }
      }
      const clamped = Math.max(0, Math.min(1, fraction))
      const res = runCli(["set-progress", String(clamped), "--workspace", boundWorkspaceId])
      return res.ok ? { ok: true } : { ok: false, error: res.error }
    },
    async clearProgressControl() {
      if (!boundWorkspaceId) {
        return { ok: false, error: "no verified bound cmux workspace for clear-progress" }
      }
      const res = runCli(["clear-progress", "--workspace", boundWorkspaceId])
      return res.ok ? { ok: true } : { ok: false, error: res.error }
    },
    ...(options.waitMs && { waitMs: options.waitMs }),
  }
}
