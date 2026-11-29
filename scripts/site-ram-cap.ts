/**
 * The site build's own memory scope cap (#39537).
 *
 * `bun run build` declares `BUN_JSC_forceRAMSize` in package.json's single build entry (#37734), but a hand-run
 * `bun scripts/site-build.ts --with-analysis` starts uncapped, and that process holds the verified corpus projection,
 * the rollup bundle and the SSR render at once (the 8-13 GB band, 28662/28679). One of those uncapped runs is one of
 * the two 10.7 GB processes the 40 GB command cap killed (#39537). So the script caps ITSELF: when the variable is
 * unset it re-execs once with the declared default, and the marker stops a second re-exec. An explicit value — set by
 * `bun run build`, check-merge.ts, or a person — is never overridden, and an unset value is never silently accepted.
 */
export const RAM_CAP_ENV = "BUN_JSC_forceRAMSize"
export const RAM_CAP_DEFAULT = "8589934592"
export const RAM_CAP_MARKER = "TERMINFO_SITE_RAM_CAP_REEXEC"

export interface RamCapPlan {
  /** The child's argv, without the runtime itself: the script and its own arguments. */
  argv: string[]
  /** The child's environment: this process's own, with the cap and the marker added. */
  env: Record<string, string>
}

/**
 * The re-exec this process must perform to run capped, or null when it is already capped (a declared value, or the
 * marker from the re-exec that put one there). A blank declaration means unset, exactly as the peak guard reads it.
 */
export function ramCapReExec(env: NodeJS.ProcessEnv, argv: readonly string[]): RamCapPlan | null {
  const declared = env[RAM_CAP_ENV]?.trim()
  if (declared !== undefined && declared !== "") return null
  if (env[RAM_CAP_MARKER] === "1") return null
  const child: Record<string, string> = {}
  for (const [key, value] of Object.entries(env)) {
    if (value !== undefined) child[key] = value
  }
  child[RAM_CAP_ENV] = RAM_CAP_DEFAULT
  child[RAM_CAP_MARKER] = "1"
  return { argv: [...argv], env: child }
}
