/**
 * Hosted macOS cmux control-socket driver for `extensions.osc9-progress` (#34529 Piece 59).
 *
 * Uses cmux's own `cmuxOnly` CLI (`sidebar-state`, `set-progress`, `clear-progress`) scoped to this
 * workspace (`--workspace <id>` when published). Strictly strips every title, label, cwd, branch,
 * status, log, and other-workspace field: only `{ readable, present, value }` ever leaves this file.
 */
import { spawnSync } from "node:child_process"
import type { CmuxOsc9ProgressDriver, CmuxSidebarProgressState } from "@terminfo/probe-defs"
import { cmuxConfigGuard, type CmuxConfigObservation } from "./cmux-owned-history.ts"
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
 * `progress=0.50 ...` or JSON `{ progress: null | number | { value: number } }`). Never retains
 * titles, progress labels, paths, branches, or other workspaces.
 */
export function parseCmuxSidebarProgress(stdout: string): CmuxSidebarProgressState {
  const trimmed = stdout.trim()
  if (trimmed.length === 0) {
    return { readable: false, present: false, value: null, error: "empty sidebar-state output" }
  }
  if (trimmed.startsWith("{")) {
    try {
      const parsed: unknown = JSON.parse(trimmed)
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        const record = parsed as Record<string, unknown>
        if ("progress" in record) {
          const p = record.progress
          if (p === null || p === undefined || p === "none") {
            return { readable: true, present: false, value: null }
          }
          if (typeof p === "number" && Number.isFinite(p)) {
            return { readable: true, present: true, value: p }
          }
          if (typeof p === "object" && !Array.isArray(p)) {
            const obj = p as Record<string, unknown>
            const val = typeof obj.value === "number" && Number.isFinite(obj.value) ? obj.value : null
            return { readable: true, present: val !== null, value: val }
          }
        }
      }
    } catch {
      return { readable: false, present: false, value: null, error: "malformed JSON sidebar-state output" }
    }
  }
  for (const rawLine of trimmed.split(/\r?\n/u)) {
    const line = rawLine.trim()
    const match = /^progress=(.*)$/iu.exec(line)
    if (!match) continue
    const rhs = (match[1] ?? "").trim()
    if (rhs === "" || /^none$/iu.test(rhs) || /^null$/iu.test(rhs)) {
      return { readable: true, present: false, value: null }
    }
    const numMatch = /^(-?\d+(?:\.\d+)?)(?:\s|$)/u.exec(rhs)
    if (numMatch) {
      const value = Number(numMatch[1])
      if (Number.isFinite(value)) return { readable: true, present: true, value }
    }
    return { readable: true, present: true, value: null }
  }
  return { readable: false, present: false, value: null, error: "sidebar-state output had no progress field" }
}

export interface CreateCmuxOsc9ProgressDriverOptions {
  readonly executable: string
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
  const workspaceArgs =
    options.workspaceId && options.workspaceId.trim().length > 0 ? ["--workspace", options.workspaceId.trim()] : []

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
      return {
        configOk: true,
        focused: win.frontmostPid === options.appPid,
        promptOwner: win.promptOwner,
      }
    },
    async readSidebarProgress() {
      const res = runCli(["sidebar-state", ...workspaceArgs])
      if (!res.ok) return { readable: false, present: false, value: null, error: res.error }
      return parseCmuxSidebarProgress(res.stdout)
    },
    async setProgressControl(fraction: number) {
      const clamped = Math.max(0, Math.min(1, fraction))
      const res = runCli(["set-progress", String(clamped), ...workspaceArgs])
      return res.ok ? { ok: true } : { ok: false, error: res.error }
    },
    async clearProgressControl() {
      const res = runCli(["clear-progress", ...workspaceArgs])
      return res.ok ? { ok: true } : { ok: false, error: res.error }
    },
    ...(options.waitMs && { waitMs: options.waitMs }),
  }
}
